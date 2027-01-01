/**
 * POST /api/bl-finder/delete/[id]
 * Deletes the broken symlink on disk and the FileCheck row.
 *
 * Safety: only acts when:
 *   1. the row exists,
 *   2. the row's status is `broken` (so a healthy file is never
 *      rm'd from under the user),
 *   3. the path on disk is still a symlink (re-`lstat` to be sure —
 *      a TOCTOU race between listing and clicking delete is unlikely
 *      but cheap to guard against),
 *   4. the symlink target is not playable (re-`probeFileReadable` —
 *      a file whose container header is intact but whose stream
 *      body is corrupt or whose mount returns headers but not bytes
 *      is treated as broken, so the user can clean it up).
 * We rm only the symlink path (never the target).
 */
import { NextRequest, NextResponse } from "next/server";
import { lstat, readlink, rm } from "fs/promises";
import { deleteFileCheckRow, getBlFinderConfig, getFileCheck } from "@/lib/db/queries";
import { probeFileReadable } from "@/lib/broken-link";
import { isAuthorizedBlFinderFile, requireBlFinderRequest, validateCurrentBlFinderPath } from "@/lib/bl-finder-security";
import { getConfig } from "@/lib/config";
import { LeafProbeRefusedError, unlinkBrokenLeaf } from "@/lib/bl-finder-leaf";
import { probeZurgAvailability } from "@/lib/media-dependency-breaker";
import { logBlFinder } from "@/lib/db/queries";

async function logDelete(level: "info" | "warn" | "error", msg: string) {
  try { await logBlFinder(level, msg); } catch { /* best effort */ }
}

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const denied = await requireBlFinderRequest(_request);
  if (denied) return denied;
  const { id: idStr } = await context.params;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0) {
    await logDelete("warn", "Delete: rejected — invalid row ID");
    return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  }

  let row;
  try {
    row = await getFileCheck(id);
  } catch (err) {
    await logDelete("error", `Delete row ${id}: failed — row could not be loaded`);
    return NextResponse.json({ error: `Row not found: ${(err as Error).message}` }, { status: 404 });
  }

  if (row.status !== "broken") {
    await logDelete("warn", `Delete row ${id}: refused — row status is not broken`);
    return NextResponse.json(
      { error: `Refusing to delete: row status is '${row.status}', not 'broken'` },
      { status: 409 },
    );
  }

  let activeScanPath: string;
  try { activeScanPath = await validateCurrentBlFinderPath((await getBlFinderConfig()).scanPath); }
  catch { await logDelete("warn", `Delete row ${id}: refused — active scan path is invalid`); return NextResponse.json({ error: "Invalid active scan path" }, { status: 409 }); }
  const trustedDeleteRoot = getConfig().specialMediaPath;
  if (!(await isAuthorizedBlFinderFile(row.filePath, activeScanPath)) || !(await isAuthorizedBlFinderFile(row.filePath, trustedDeleteRoot))) {
    await logDelete("warn", `Delete row ${id}: refused — file is outside trusted delete authorization`);
    return NextResponse.json({ error: "Path outside trusted delete authorization" }, { status: 409 });
  }

  // Capture link identity. Revalidate it around the probe and unlink.
  let identity: { dev: number; ino: number; target: string };
  try {
    const st = await lstat(row.filePath);
    if (st.isFile() && !st.isSymbolicLink()) {
      const requestBody = await _request.json().catch(() => null) as Record<string, unknown> | null;
      const deleteAnyway = requestBody?.deleteAnyway === true;
      const hasSavedTimeout = typeof row.errorMessage === "string" && /^timeout after \d+s$/.test(row.errorMessage);
      if (deleteAnyway && (!hasSavedTimeout || requestBody?.filePath !== row.filePath || requestBody?.errorMessage !== row.errorMessage)) {
        return NextResponse.json({ error: "Timeout confirmation does not match this saved broken file" }, { status: 409 });
      }
      try {
        await unlinkBrokenLeaf(row.filePath, async () => {
          const fresh = await getFileCheck(id);
          const config = await getBlFinderConfig();
          return fresh.filePath === row.filePath && fresh.status === "broken" && !fresh.isIgnored && fresh.errorMessage === row.errorMessage && config.scanPath === activeScanPath &&
            await isAuthorizedBlFinderFile(row.filePath, activeScanPath) && await isAuthorizedBlFinderFile(row.filePath, trustedDeleteRoot) &&
            await probeZurgAvailability();
        }, async () => {
          const probe = await probeFileReadable(row.filePath, 10);
          return { ok: probe.ok, error: probe.error };
        }, deleteAnyway && hasSavedTimeout);
      } catch (err) {
        if (err instanceof LeafProbeRefusedError && err.probeError === "timeout after 10s" && hasSavedTimeout && !deleteAnyway) {
          await logDelete("warn", `Delete row ${id}: repeat probe timed out; explicit one-time confirmation required`);
          return NextResponse.json({ code: "repeat_timeout_confirmation_required" }, { status: 409 });
        }
        const message = (err as Error).message;
        const reason = message === "File recovered or ffprobe could not confirm it is broken"
          ? "leaf probe was inconclusive or found recovery"
          : message === "Leaf changed or could not be verified" || message === "Leaf changed, recovered, or could not be verified"
            ? "leaf identity or authorization changed"
            : "leaf safety checks failed";
        await logDelete("warn", `Delete row ${id}: refused — ${reason}`);
        return NextResponse.json({ error: `Refusing to remove leaf: ${(err as Error).message}` }, { status: 409 });
      }
      try { await deleteFileCheckRow(id); }
      catch (err) {
        await logDelete("warn", `Delete row ${id}: partial — file removed, database row cleanup failed`);
        return NextResponse.json({ id, deleted: true, deleted_leaf: true, row_remaining: true, error: `Leaf removed but DB row may remain: ${(err as Error).message}` });
      }
      await logDelete("info", `Delete row ${id}: deleted`);
      return NextResponse.json({ id, filePath: row.filePath, deleted: true, deleted_leaf: true });
    }
    if (!st.isSymbolicLink()) {
      await logDelete("warn", `Delete row ${id}: refused — path is not a symlink`);
      return NextResponse.json(
        { error: "Path is not a symlink; refusing to delete" },
        { status: 409 },
      );
    }
    identity = { dev: st.dev, ino: st.ino, target: await readlink(row.filePath) };
    if (!(await sameAuthorizedLink(row.filePath, activeScanPath, trustedDeleteRoot, identity))) {
      await logDelete("warn", `Delete row ${id}: refused — path authorization changed`);
      return NextResponse.json({ error: "Path authorization changed; refusing to delete" }, { status: 409 });
    }
    // Probe the target with ffprobe — if it returns packets, the
    // file is playable and we should NOT delete. If it fails (target
    // missing, corrupt, mount returns headers but not bytes), proceed.
    const probe = await probeFileReadable(row.filePath, 10);
    if (probe.ok) {
      await logDelete("warn", `Delete row ${id}: refused — symlink target is playable`);
      return NextResponse.json(
        { error: `Symlink target is playable (${probe.packets} packets); refusing to delete` },
        { status: 409 },
      );
    }
    if (!(await sameAuthorizedLink(row.filePath, activeScanPath, trustedDeleteRoot, identity))) {
      await logDelete("warn", `Delete row ${id}: refused — path authorization changed`);
      return NextResponse.json({ error: "Path authorization changed; refusing to delete" }, { status: 409 });
    }
  } catch (err) {
    await logDelete("error", `Delete row ${id}: failed — safety check operation failed`);
    return NextResponse.json(
      { error: `Safety check failed: ${(err as Error).message}` },
      { status: 500 },
    );
  }

  try {
    if (!(await sameAuthorizedLink(row.filePath, activeScanPath, trustedDeleteRoot, identity!))) {
      await logDelete("warn", `Delete row ${id}: refused — path authorization changed`);
      return NextResponse.json({ error: "Path authorization changed; refusing to delete" }, { status: 409 });
    }
    await rm(row.filePath, { force: true });
  } catch (err) {
    await logDelete("error", `Delete row ${id}: failed — symlink could not be removed`);
    return NextResponse.json(
      { error: `Failed to remove symlink: ${(err as Error).message}` },
      { status: 500 },
    );
  }

  try {
    await deleteFileCheckRow(id);
  } catch (err) {
    await logDelete("warn", `Delete row ${id}: partial — symlink removed, database row cleanup failed`);
    // Symlink is gone but row remains — log and continue.
    console.error(`Deleted symlink ${row.filePath} but failed to delete row ${id}: ${(err as Error).message}`);
    return NextResponse.json({
      deleted_symlink: row.filePath,
      row_remaining: true,
    });
  }

  await logDelete("info", `Delete row ${id}: deleted`);
  return NextResponse.json({ id, filePath: row.filePath, deleted: true });
}

async function sameAuthorizedLink(path: string, scanPath: string, trustedRoot: string, identity: { dev: number; ino: number; target: string }): Promise<boolean> {
  try {
    if ((await getBlFinderConfig()).scanPath !== scanPath) return false;
    const current = await lstat(path);
    if (!current.isSymbolicLink() || current.dev !== identity.dev || current.ino !== identity.ino || await readlink(path) !== identity.target) return false;
    return await isAuthorizedBlFinderFile(path, scanPath) && await isAuthorizedBlFinderFile(path, trustedRoot);
  } catch { return false; }
}
