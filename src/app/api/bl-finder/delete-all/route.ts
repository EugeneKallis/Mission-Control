/**
 * POST /api/bl-finder/delete-all
 * Bulk-delete ALL broken symlinks.
 *
 * For every non-ignored row with status `broken`, applies the same
 * safety checks as the individual delete endpoint:
 *   1. the path must still be a symlink (lstat),
 *   2. the symlink target must not be playable (probeFileReadable —
 *      a file whose container header is intact but whose stream body
 *      is corrupt is still treated as broken, so the user can clean
 *      it up).
 *
 * Skips ignored rows. Optionally filters by mediaDir.
 *
 * Returns a summary: { deleted, total, results[] } where each result
 * has { id, filePath, deleted, error? }.
 *
 * A single row failure does not abort the whole batch — the response
 * lists every row's outcome so the user can see which ones failed and
 * why.
 */
import { NextRequest, NextResponse } from "next/server";
import { lstat, readlink, rm } from "fs/promises";
import { deleteFileCheckRow, getBlFinderConfig, getFileCheck, listBrokenFileChecks } from "@/lib/db/queries";
import { probeFileReadable } from "@/lib/broken-link";
import { isAuthorizedBlFinderFile, requireBlFinderRequest, validateCurrentBlFinderPath } from "@/lib/bl-finder-security";
import { getConfig } from "@/lib/config";
import { unlinkBrokenLeaf } from "@/lib/bl-finder-leaf";
import { probeZurgAvailability } from "@/lib/media-dependency-breaker";
import { logBlFinder } from "@/lib/db/queries";

async function logDeleteAll(level: "info" | "warn" | "error", msg: string) {
  try { await logBlFinder(level, msg); } catch { /* best effort */ }
}

interface DeleteResult {
  id: number;
  filePath: string;
  deleted: boolean;
  error?: string;
}

export async function POST(request: NextRequest) {
  const denied = await requireBlFinderRequest(request);
  if (denied) return denied;
  let body: unknown;
  try { body = await request.json(); }
  catch { await logDeleteAll("warn", "Delete All: rejected — invalid JSON body"); return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => key !== "mediaDir" && key !== "search")) {
    await logDeleteAll("warn", "Delete All: rejected — invalid filters");
    return NextResponse.json({ error: "Invalid filters" }, { status: 400 });
  }
  const filters = body as Record<string, unknown>;
  if ((filters.mediaDir !== undefined && (typeof filters.mediaDir !== "string" || !filters.mediaDir)) ||
      (filters.search !== undefined && typeof filters.search !== "string")) {
    await logDeleteAll("warn", "Delete All: rejected — filters must be strings");
    return NextResponse.json({ error: "Filters must be strings" }, { status: 400 });
  }
  const mediaDir = filters.mediaDir as string | undefined;
  const search = filters.search as string | undefined;
  let activeScanPath: string;
  try { activeScanPath = await validateCurrentBlFinderPath((await getBlFinderConfig()).scanPath); }
  catch { await logDeleteAll("warn", "Delete All: rejected — active scan path is invalid"); return NextResponse.json({ error: "Invalid active scan path" }, { status: 409 }); }
  const trustedDeleteRoot = getConfig().specialMediaPath;

  let rows;
  try {
    rows = await listBrokenFileChecks({ mediaDir, search, scanPath: activeScanPath, take: 251 });
  } catch (err) {
    await logDeleteAll("error", "Delete All: failed — broken rows could not be loaded");
    return NextResponse.json(
      { error: `Failed to query broken files: ${(err as Error).message}` },
      { status: 500 },
    );
  }

  if (rows.length > 250) {
    await logDeleteAll("warn", `Delete All: rejected — selection exceeds 250 rows (${rows.length} found)`);
    return NextResponse.json({ error: "Selection exceeds the 250 file limit; narrow the filters" }, { status: 409 });
  }

  if (rows.length === 0) {
    await logDeleteAll("info", "Delete All: no matching rows");
    return NextResponse.json({ deleted: 0, total: 0, results: [] as DeleteResult[] });
  }

  const results: DeleteResult[] = [];
  const reasons = new Map<number, { text: string; operational: boolean }>();
  const seenPaths = new Set<string>();
  const deleteIdentities = new Map<number, { dev: number; ino: number; target: string }>();

  for (const row of rows) {
    if (seenPaths.has(row.filePath)) {
      results.push({ id: row.id, filePath: row.filePath, deleted: false, error: "Duplicate path skipped" });
      reasons.set(row.id, { text: "duplicate path", operational: false });
      continue;
    }
    seenPaths.add(row.filePath);
    // ── Safety checks (same as individual delete) ────────────
    try {
      if (!(await isAuthorizedBlFinderFile(row.filePath, activeScanPath)) || !(await isAuthorizedBlFinderFile(row.filePath, trustedDeleteRoot))) {
        results.push({ id: row.id, filePath: row.filePath, deleted: false, error: "Outside trusted delete authorization" });
        reasons.set(row.id, { text: "outside trusted delete authorization", operational: false });
        continue;
      }
      const st = await lstat(row.filePath);
      if (st.isFile() && !st.isSymbolicLink()) {
        await unlinkBrokenLeaf(row.filePath, async () => {
          const fresh = await getFileCheck(row.id);
          const config = await getBlFinderConfig();
          return fresh.filePath === row.filePath && fresh.status === "broken" && !fresh.isIgnored && config.scanPath === activeScanPath &&
            await isAuthorizedBlFinderFile(row.filePath, activeScanPath) && await isAuthorizedBlFinderFile(row.filePath, trustedDeleteRoot) &&
            await probeZurgAvailability();
        }, async () => {
          const probe = await probeFileReadable(row.filePath, 10);
          return { ok: probe.ok, error: probe.error };
        });
        try {
          await deleteFileCheckRow(row.id);
          results.push({ id: row.id, filePath: row.filePath, deleted: true });
        } catch (err) {
          results.push({ id: row.id, filePath: row.filePath, deleted: true, error: `Leaf removed but DB row may remain: ${(err as Error).message}` });
          reasons.set(row.id, { text: "file removed; database row cleanup failed", operational: true });
        }
        continue;
      }
      if (!st.isSymbolicLink()) {
        const msg = "Not a symlink — refusing to delete";
        console.error(`[bl-finder:delete-all] row ${row.id} ${row.filePath}: ${msg}`);
        results.push({ id: row.id, filePath: row.filePath, deleted: false, error: msg });
        reasons.set(row.id, { text: "path is not a symlink", operational: false });
        continue;
      }
      const identity = { dev: st.dev, ino: st.ino, target: await readlink(row.filePath) };
      if (!(await sameAuthorizedLink(row.filePath, activeScanPath, trustedDeleteRoot, identity))) {
        results.push({ id: row.id, filePath: row.filePath, deleted: false, error: "Path authorization changed; refusing to probe" });
        reasons.set(row.id, { text: "path authorization changed", operational: false });
        continue;
      }

      // Probe with ffprobe — if the target returns packets, it's
      // playable and we refuse. If it fails (missing, corrupt,
      // mount returns headers but not bytes), proceed to delete.
      const probe = await probeFileReadable(row.filePath, 10);
      if (probe.ok) {
        const msg = `Symlink target is playable (${probe.packets} packets); refusing to delete`;
        console.error(`[bl-finder:delete-all] row ${row.id} ${row.filePath}: ${msg}`);
        results.push({ id: row.id, filePath: row.filePath, deleted: false, error: msg });
        reasons.set(row.id, { text: "symlink target is playable", operational: false });
        continue;
      }
      if (!(await sameAuthorizedLink(row.filePath, activeScanPath, trustedDeleteRoot, identity))) {
        results.push({ id: row.id, filePath: row.filePath, deleted: false, error: "Path authorization changed; refusing to delete" });
        reasons.set(row.id, { text: "path authorization changed", operational: false });
        continue;
      }
      // Store the identity for one last check directly before unlink.
      deleteIdentities.set(row.id, identity);
    } catch (err) {
      const msg = `Safety check failed: ${(err as Error).message}`;
      console.error(`[bl-finder:delete-all] row ${row.id} ${row.filePath}: ${msg}`);
      results.push({ id: row.id, filePath: row.filePath, deleted: false, error: msg });
      const message = (err as Error).message;
      const leafReason = message === "File recovered or ffprobe could not confirm it is broken"
        ? "leaf probe was inconclusive or found recovery"
        : message === "Leaf changed or could not be verified" || message === "Leaf changed, recovered, or could not be verified"
          ? "leaf identity or authorization changed"
          : message === "Parent is not a canonical directory" || message === "Leaf is not a regular file"
            ? "leaf safety check refused the path"
            : "safety check operation failed";
      reasons.set(row.id, { text: leafReason, operational: leafReason === "safety check operation failed" });
      continue;
    }

    // ── Delete the symlink and the row ───────────────────────
    try {
      const identity = deleteIdentities.get(row.id);
      if (!identity || !(await sameAuthorizedLink(row.filePath, activeScanPath, trustedDeleteRoot, identity))) {
        results.push({ id: row.id, filePath: row.filePath, deleted: false, error: "Path authorization changed; refusing to delete" });
        reasons.set(row.id, { text: "path authorization changed", operational: false });
        continue;
      }
      await rm(row.filePath, { force: true });
    } catch (err) {
      const msg = `Failed to remove symlink: ${(err as Error).message}`;
      console.error(`[bl-finder:delete-all] row ${row.id} ${row.filePath}: ${msg}`);
      results.push({ id: row.id, filePath: row.filePath, deleted: false, error: msg });
      reasons.set(row.id, { text: "symlink removal operation failed", operational: true });
      continue;
    }

    try {
      await deleteFileCheckRow(row.id);
    } catch (err) {
      const msg = `Symlink removed but DB row ${row.id} may remain: ${(err as Error).message}`;
      console.error(`[bl-finder:delete-all] ${msg}`);
      results.push({ id: row.id, filePath: row.filePath, deleted: true, error: msg });
      reasons.set(row.id, { text: "symlink removed; database row cleanup failed", operational: true });
      continue;
    }

    results.push({ id: row.id, filePath: row.filePath, deleted: true });
  }

  const deleted = results.filter((r) => r.deleted).length;
  const failed = results.filter((r) => !r.deleted).length;
  const partial = results.filter((r) => r.deleted && r.error).length;
  const reasonSummaries = results.filter((r) => !r.deleted || r.error).slice(0, 5).map((r) => `row ${r.id}: ${reasons.get(r.id)?.text ?? "operation failed"}`);
  const level = failed === 0 && partial === 0 ? "info" : results.some((r) => reasons.get(r.id)?.operational) ? "error" : "warn";
  await logDeleteAll(level, `Delete All: ${deleted} deleted, ${failed} not deleted, ${partial} row cleanup failures${reasonSummaries.length ? `; ${reasonSummaries.join("; ")}` : ""}`);
  console.error(
    `[bl-finder:delete-all] done: ${deleted}/${rows.length} deleted, ${failed} failed`,
  );

  return NextResponse.json({
    deleted: results.filter((r) => r.deleted).length,
    total: rows.length,
    results,
  });
}

async function sameAuthorizedLink(path: string, scanPath: string, trustedRoot: string, identity: { dev: number; ino: number; target: string }): Promise<boolean> {
  try {
    if ((await getBlFinderConfig()).scanPath !== scanPath) return false;
    const current = await lstat(path);
    if (!current.isSymbolicLink() || current.dev !== identity.dev || current.ino !== identity.ino || await readlink(path) !== identity.target) return false;
    return await isAuthorizedBlFinderFile(path, scanPath) && await isAuthorizedBlFinderFile(path, trustedRoot);
  } catch { return false; }
}
