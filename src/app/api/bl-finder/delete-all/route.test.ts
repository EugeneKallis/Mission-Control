/**
 * Unit tests for POST /api/bl-finder/delete-all
 *
 * Tests the safety checks (same as individual delete) and bulk iteration
 * logic. Symlink-on-disk tests use real temp files.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { lstat, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { makeTestDB, type TestDB } from "@/lib/db/test-helpers";
import { NextRequest } from "next/server";
import { jsonBody, status } from "@/test-utils/route-helpers";
import * as blFinderSecurity from "@/lib/bl-finder-security";
let deniedRequest = false;
mock.module("@/lib/bl-finder-security", () => ({ ...blFinderSecurity, requireBlFinderRequest: async () => deniedRequest ? new Response("denied", { status: 401 }) : null, isAuthorizedBlFinderFile: async () => true, validateCurrentBlFinderPath: async (path: string) => path }));

let testDB: TestDB;
let tmpDir: string;
let previousSpecialPath: string | undefined;
let mockProbeResult: {
  ok: boolean;
  packets: number;
  error?: string;
  elapsedMs: number;
};
let probeResults: typeof mockProbeResult[] = [];
let afterProbe: (() => Promise<void>) | null = null;
let zurgAvailable = true;

beforeAll(async () => {
  testDB = await makeTestDB();
  mock.module("@/lib/db", () => ({ db: testDB.db }));
  mock.module("@/lib/broken-link", () => ({
    probeFileReadable: async () => { const result = probeResults.shift() ?? mockProbeResult; if (afterProbe) await afterProbe(); return result; },
  }));
  mock.module("@/lib/media-dependency-breaker", () => ({ probeZurgAvailability: async () => zurgAvailable }));
});

beforeEach(async () => {
  deniedRequest = false;
  afterProbe = null;
  probeResults = [];
  zurgAvailable = true;
  await testDB.db.fileCheck.deleteMany();
  await testDB.db.setting.deleteMany();
  tmpDir = await mkdtemp(join(tmpdir(), "blf-delete-all-"));
  previousSpecialPath = process.env.SPECIAL_MEDIA_PATH;
  process.env.SPECIAL_MEDIA_PATH = tmpDir;
  await testDB.db.setting.create({ data: { key: "blfinder_config", value: JSON.stringify({ scanPath: tmpDir }) } });
  mockProbeResult = {
    ok: false,
    packets: 0,
    error: "no packets emitted in first 5s",
    elapsedMs: 5,
  };
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
  if (previousSpecialPath === undefined) delete process.env.SPECIAL_MEDIA_PATH;
  else process.env.SPECIAL_MEDIA_PATH = previousSpecialPath;
});

async function loadRoute() {
  return import(`./route?bust=${Date.now()}-${Math.random()}`);
}

/** Create a real broken symlink (link -> target, then remove target). */
async function createBrokenSymlink(name: string): Promise<string> {
  const target = join(tmpDir, `${name}.target`);
  const link = join(tmpDir, name);
  await writeFile(target, "");
  await symlink(target, link);
  await rm(target, { force: true });
  // Sanity
  const st = await lstat(link);
  expect(st.isSymbolicLink()).toBe(true);
  return link;
}

/** Create a healthy symlink (link -> target, target exists). */
async function createHealthySymlink(name: string): Promise<string> {
  const target = join(tmpDir, `${name}.target`);
  const link = join(tmpDir, name);
  await writeFile(target, "");
  await symlink(target, link);
  return link;
}

async function seed(opts: {
  filePath: string;
  status?: string;
  mediaDir?: string;
  isIgnored?: boolean;
}) {
  return testDB.db.fileCheck.create({
    data: {
      filePath: opts.filePath,
      status: opts.status ?? "broken",
      mediaDir: opts.mediaDir ?? "special",
      isIgnored: opts.isIgnored ?? false,
    },
  });
}

function callDeleteAll(body: Record<string, unknown> = {}) {
  return loadRoute().then(({ POST }) =>
    POST(
      new NextRequest("http://localhost/api/bl-finder/delete-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  );
}

describe("POST /api/bl-finder/delete-all", () => {
  test("persists a safe bulk summary with bounded refusal reasons", async () => {
    const good = await createBrokenSymlink("logged-good.mkv");
    const recovered = await createHealthySymlink("logged-recovered.mkv");
    const goodRow = await seed({ filePath: good });
    const refusedRow = await seed({ filePath: recovered });
    probeResults = [
      { ok: false, packets: 0, elapsedMs: 1 },
      { ok: true, packets: 2, elapsedMs: 1 },
    ];
    const res = await callDeleteAll();
    expect(status(res)).toBe(200);
    const { getBlFinderLog } = await import("@/lib/db/queries");
    const entries = await getBlFinderLog();
    expect(entries).toHaveLength(1);
    expect(entries[0].level).toBe("warn");
    expect(entries[0].msg).toContain("Delete All: 1 deleted, 1 not deleted");
    expect(entries[0].msg).toContain(`row ${refusedRow.id}`);
    expect(entries[0].msg).toContain("playable");
    expect(entries[0].msg).not.toContain(good);
    expect(entries[0].msg).not.toContain(recovered);
  });

  test("logs zero matches once and omits unauthorized requests", async () => {
    await callDeleteAll();
    const { getBlFinderLog } = await import("@/lib/db/queries");
    expect((await getBlFinderLog())[0]?.msg).toContain("Delete All: no matching rows");
    expect((await getBlFinderLog())[0]?.level).toBe("info");
    await testDB.db.setting.deleteMany({ where: { key: "blfinder_log" } });
    deniedRequest = true;
    expect(status(await callDeleteAll())).toBe(401);
    expect(await getBlFinderLog()).toHaveLength(0);
  });

  test("classifies unlink failures without inspecting raw error text", async () => {
    const names = ["playable-name.mkv", "ordinary-name.mkv"];
    const rows = [];
    for (const name of names) rows.push(await seed({ filePath: join(tmpDir, name) }));
    // Missing filesystem entries produce ENOENT; category must remain the same
    // even when the path text itself resembles another known reason.
    await callDeleteAll();
    const { getBlFinderLog } = await import("@/lib/db/queries");
    const entry = (await getBlFinderLog())[0];
    expect(entry?.level).toBe("error");
    expect(entry?.msg).toContain(`row ${rows[0].id}: safety check operation failed`);
    expect(entry?.msg).not.toContain("path is not a symlink");
    expect(entry?.msg).not.toContain("playable-name");
  });
  test("refuses unlink if a broken symlink was replaced during the probe", async () => {
    const linkPath = await createBrokenSymlink("replacement.mkv");
    await seed({ filePath: linkPath });
    afterProbe = async () => { await rm(linkPath); await writeFile(linkPath, "regular replacement"); };
    const res = await callDeleteAll();
    expect(status(res)).toBe(200);
    const body = await jsonBody(res);
    if (!body || typeof body !== "object" || !("deleted" in body)) throw new Error("Expected delete-all response with a deleted count");
    expect(body.deleted).toBe(0);
    expect((await lstat(linkPath)).isFile()).toBe(true);
  });
  test("returns 0 deleted when no broken rows exist", async () => {
    const res = await callDeleteAll();
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      deleted: number;
      total: number;
      results: unknown[];
    };
    expect(body.deleted).toBe(0);
    expect(body.total).toBe(0);
    expect(body.results).toEqual([]);
  });

  test("deletes a single broken symlink", async () => {
    const link = await createBrokenSymlink("file1.mkv");
    await seed({ filePath: link });

    const res = await callDeleteAll();
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      deleted: number;
      total: number;
      results: { id: number; deleted: boolean }[];
    };
    expect(body.deleted).toBe(1);
    expect(body.total).toBe(1);
    expect(body.results[0].deleted).toBe(true);

    // Symlink gone
    let gone = false;
    try {
      await lstat(link);
    } catch {
      gone = true;
    }
    expect(gone).toBe(true);

    // Row gone
    const remaining = await testDB.db.fileCheck.findMany();
    expect(remaining.length).toBe(0);
  });

  test("deletes multiple broken symlinks", async () => {
    const link1 = await createBrokenSymlink("f1.mkv");
    const link2 = await createBrokenSymlink("f2.mkv");
    const link3 = await createBrokenSymlink("f3.mkv");
    await seed({ filePath: link1 });
    await seed({ filePath: link2 });
    await seed({ filePath: link3 });

    const res = await callDeleteAll();
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      deleted: number;
      total: number;
      results: { deleted: boolean }[];
    };
    expect(body.deleted).toBe(3);
    expect(body.total).toBe(3);
    expect(body.results.every((r) => r.deleted)).toBe(true);
  });

  test("removes regular broken leaves without recursive deletion", async () => {
    const file = join(tmpDir, "leaf.mkv");
    await writeFile(file, "contents");
    await seed({ filePath: file });
    const res = await callDeleteAll();
    expect(status(res)).toBe(200);
    expect((await jsonBody(res) as { deleted: number }).deleted).toBe(1);
    await expect(lstat(file)).rejects.toThrow();
  });

  test("keeps a regular leaf and row when Zurg health is inconclusive", async () => {
    zurgAvailable = false;
    const file = join(tmpDir, "unavailable.mkv");
    await writeFile(file, "contents");
    const row = await seed({ filePath: file });
    const res = await callDeleteAll();
    expect((await jsonBody(res) as { deleted: number }).deleted).toBe(0);
    expect((await lstat(file)).isFile()).toBe(true);
    expect(await testDB.db.fileCheck.findUnique({ where: { id: row.id } })).not.toBeNull();
  });

  test("bulk never accepts the single-file timeout override", async () => {
    mockProbeResult = { ok: false, packets: 0, error: "timeout after 10s", elapsedMs: 10_000 };
    const file = join(tmpDir, "bulk-timeout.mkv");
    await writeFile(file, "contents");
    const row = await seed({ filePath: file });
    const res = await callDeleteAll({ deleteAnyway: true, filePath: file, errorMessage: "timeout after 30s" });
    expect(status(res)).toBe(400);
    expect((await lstat(file)).isFile()).toBe(true);
    expect(await testDB.db.fileCheck.findUnique({ where: { id: row.id } })).not.toBeNull();
  });

  test("reports regular-leaf outage skips while continuing symlink deletes", async () => {
    zurgAvailable = false;
    const regular = join(tmpDir, "outage.mkv");
    const link = await createBrokenSymlink("still-deletes.mkv");
    await writeFile(regular, "contents");
    const row = await seed({ filePath: regular });
    await seed({ filePath: link });
    const body = await jsonBody(await callDeleteAll()) as {
      deleted: number;
      results: { deleted: boolean }[];
    };
    expect(body.deleted).toBe(1);
    expect(body.results.filter((result) => !result.deleted)).toHaveLength(1);
    expect((await lstat(regular)).isFile()).toBe(true);
    expect(await testDB.db.fileCheck.findUnique({ where: { id: row.id } })).not.toBeNull();
  });

  test("processes every eligible row above 250 and preserves a nonmatching row", async () => {
    const paths = await Promise.all(Array.from({ length: 251 }, async (_, i) => {
      const file = join(tmpDir, `limit-${i}.mkv`);
      await writeFile(file, "contents");
      return file;
    }));
    await testDB.db.fileCheck.createMany({ data: paths.map((filePath) => ({ filePath, status: "broken", mediaDir: "special" })) });
    const outsideFilter = join(tmpDir, "healthy-row.mkv");
    await writeFile(outsideFilter, "keep");
    const preservedRow = await seed({ filePath: outsideFilter, status: "ok" });

    const res = await callDeleteAll();
    expect(status(res)).toBe(200);
    const body = await jsonBody(res) as { deleted: number; total: number; results: { deleted: boolean }[] };
    expect(body.total).toBe(251);
    expect(body.deleted).toBe(251);
    expect(body.results).toHaveLength(251);
    expect(body.results.every((result) => result.deleted)).toBe(true);
    for (const filePath of paths) await expect(lstat(filePath)).rejects.toThrow();
    expect((await lstat(outsideFilter)).isFile()).toBe(true);
    expect(await testDB.db.fileCheck.findUnique({ where: { id: preservedRow.id } })).not.toBeNull();
  });

  test("skips non-broken rows", async () => {
    const brokenLink = await createBrokenSymlink("broken.mkv");
    const okLink = await createHealthySymlink("ok.mkv");
    await seed({ filePath: brokenLink });
    await seed({ filePath: okLink, status: "ok" });

    const res = await callDeleteAll();
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      deleted: number;
      total: number;
      results: { filePath: string; deleted: boolean }[];
    };
    // Only the broken row should be processed.
    expect(body.deleted).toBe(1);
    expect(body.total).toBe(1);
    expect(body.results[0].filePath).toBe(brokenLink);
    expect(body.results[0].deleted).toBe(true);

    // The ok row is untouched.
    const remaining = await testDB.db.fileCheck.findMany({
      where: { status: "ok" },
    });
    expect(remaining.length).toBe(1);
    // And its symlink is still there.
    expect((await lstat(okLink)).isSymbolicLink()).toBe(true);
  });

  test("skips ignored broken rows", async () => {
    const ignoredLink = await createBrokenSymlink("ignored.mkv");
    const activeLink = await createBrokenSymlink("active.mkv");
    await seed({ filePath: ignoredLink, isIgnored: true });
    await seed({ filePath: activeLink });

    const res = await callDeleteAll();
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      deleted: number;
      total: number;
    };
    expect(body.deleted).toBe(1);
    expect(body.total).toBe(1);

    // Ignored row remains.
    const rows = await testDB.db.fileCheck.findMany({ orderBy: { id: "asc" } });
    expect(rows.length).toBe(1);
    expect(rows[0].filePath).toBe(ignoredLink);
    expect(rows[0].isIgnored).toBe(true);
  });

  test("refuses to delete a playable symlink", async () => {
    mockProbeResult = { ok: true, packets: 5, elapsedMs: 10 };

    const recoveredLink = await createHealthySymlink("recovered.mkv");
    // We manually mark it broken in the DB to simulate a row that never
    // got re-checked after the target came back.
    await seed({ filePath: recoveredLink });

    const res = await callDeleteAll();
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      deleted: number;
      total: number;
      results: { deleted: boolean; error?: string }[];
    };
    expect(body.deleted).toBe(0);
    expect(body.total).toBe(1);
    expect(body.results[0].deleted).toBe(false);
    expect(body.results[0].error).toMatch(/playable|packets/);

    // Symlink still there.
    expect((await lstat(recoveredLink)).isSymbolicLink()).toBe(true);
  });

  test("respects mediaDir filter", async () => {
    const link1 = await createBrokenSymlink("movies.mkv");
    const link2 = await createBrokenSymlink("tv.mkv");
    await seed({ filePath: link1, mediaDir: "movies" });
    await seed({ filePath: link2, mediaDir: "tv" });

    const res = await callDeleteAll({ mediaDir: "movies" });
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      deleted: number;
      total: number;
    };
    expect(body.deleted).toBe(1);
    expect(body.total).toBe(1);

    // The tv row is untouched.
    const remaining = await testDB.db.fileCheck.findMany();
    expect(remaining.length).toBe(1);
    expect(remaining[0].mediaDir).toBe("tv");
  });

  test("handles a mix of deletable and non-deletable rows gracefully", async () => {
    const good = await createBrokenSymlink("good.mkv");
    const recovered = await createHealthySymlink("recovered.mkv");
    const notSymlink = join(tmpDir, "regular.txt");
    await writeFile(notSymlink, "");
    const alsoGood = await createBrokenSymlink("also-good.mkv");

    await seed({ filePath: good });
    await seed({ filePath: recovered });
    await seed({ filePath: notSymlink });
    await seed({ filePath: alsoGood });

    // Mock returns unplayable for all rows; the regular leaf is eligible too.
    const res = await callDeleteAll();
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      deleted: number;
      total: number;
      results: { deleted: boolean; error?: string }[];
    };
    expect(body.deleted).toBe(4);
    expect(body.total).toBe(4);
    expect(body.results.filter((r) => !r.deleted).length).toBe(0);
  });
});
