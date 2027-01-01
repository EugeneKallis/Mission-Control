/**
 * Unit tests for POST /api/bl-finder/delete/[id]
 *
 * The delete route shells out to fs.rm on the symlink path and to
 * deleteFileCheckRow. We test the safety logic + the post-delete
 * DB state. Symlink-on-disk tests use a real temp file.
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
let pathAuthorized = true;
let zurgAvailable = true;
mock.module("@/lib/bl-finder-security", () => ({ ...blFinderSecurity, requireBlFinderRequest: async () => deniedRequest ? new Response("denied", { status: 401 }) : null, isAuthorizedBlFinderFile: async () => pathAuthorized, validateCurrentBlFinderPath: async (path: string) => path }));

let testDB: TestDB;
let tmpDir: string;
let previousSpecialPath: string | undefined;
let mockProbeResult: {
  ok: boolean;
  packets: number;
  error?: string;
  elapsedMs: number;
};
let afterProbe: (() => Promise<void>) | null = null;

beforeAll(async () => {
  testDB = await makeTestDB();
  mock.module("@/lib/db", () => ({ db: testDB.db }));
  mock.module("@/lib/broken-link", () => ({
    probeFileReadable: async () => { const result = mockProbeResult; if (afterProbe) await afterProbe(); return result; },
  }));
  mock.module("@/lib/media-dependency-breaker", () => ({ probeZurgAvailability: async () => zurgAvailable }));
});

beforeEach(() => {
  deniedRequest = false;
  pathAuthorized = true;
  zurgAvailable = true;
  afterProbe = null;
  mockProbeResult = {
    ok: false,
    packets: 0,
    error: "no packets emitted in first 5s",
    elapsedMs: 5,
  };
});

beforeEach(async () => {
  await testDB.db.fileCheck.deleteMany();
  await testDB.db.setting.deleteMany({ where: { key: "blfinder_log" } });
  tmpDir = await mkdtemp(join(tmpdir(), "blf-delete-"));
  previousSpecialPath = process.env.SPECIAL_MEDIA_PATH;
  process.env.SPECIAL_MEDIA_PATH = tmpDir;
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
  if (previousSpecialPath === undefined) delete process.env.SPECIAL_MEDIA_PATH;
  else process.env.SPECIAL_MEDIA_PATH = previousSpecialPath;
});

async function loadRoute() {
  return import(`./route?bust=${Date.now()}-${Math.random()}`);
}

async function seed(p: { filePath: string; status?: string; errorMessage?: string | null }) {
  return testDB.db.fileCheck.create({
    data: {
      filePath: p.filePath,
      status: p.status ?? "broken",
      errorMessage: p.errorMessage ?? null,
      mediaDir: "special",
    },
  });
}

function callDelete(id: number | string, body?: Record<string, unknown>) {
  return loadRoute().then(({ POST }) =>
    POST(
      new NextRequest(`http://localhost/api/bl-finder/delete/${id}`, { method: "POST", ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) }),
      { params: Promise.resolve({ id: String(id) }) },
    ),
  );
}

describe("POST /api/bl-finder/delete/[id]", () => {
  test("persists one safe entry for a successful delete", async () => {
    const f = join(tmpDir, "logged-success.mkv");
    await writeFile(f, "");
    const row = await seed({ filePath: f });
    await callDelete(row.id);
    const { getBlFinderLog } = await import("@/lib/db/queries");
    const entries = await getBlFinderLog();
    expect(entries).toHaveLength(1);
    expect(entries[0].level).toBe("info");
    expect(entries[0].msg).toContain(`Delete row ${row.id}: deleted`);
    expect(entries[0].msg).not.toContain(f);
  });

  test("persists an actionable safe refusal and does not log unauthorized requests", async () => {
    const row = await seed({ filePath: "/not-used.mkv", status: "ok" });
    const refused = await callDelete(row.id);
    expect(status(refused)).toBe(409);
    let { getBlFinderLog } = await import("@/lib/db/queries");
    const refusal = (await getBlFinderLog())[0];
    expect(refusal?.level).toBe("warn");
    expect(refusal?.msg).toContain("row status is not broken");
    await testDB.db.setting.deleteMany({ where: { key: "blfinder_log" } });
    deniedRequest = true;
    expect(status(await callDelete(row.id))).toBe(401);
    ({ getBlFinderLog } = await import("@/lib/db/queries"));
    expect(await getBlFinderLog()).toHaveLength(0);
  });
  test("rejects non-numeric id", async () => {
    const res = await callDelete("abc");
    expect(status(res)).toBe(400);
    const { getBlFinderLog } = await import("@/lib/db/queries");
    expect(await getBlFinderLog()).toHaveLength(1);
    expect((await getBlFinderLog())[0]?.level).toBe("warn");
  });

  test("returns 404 for non-existent row", async () => {
    const res = await callDelete(9999);
    expect(status(res)).toBe(404);
  });

  test("refuses to delete a row whose status is not 'broken'", async () => {
    const row = await seed({ filePath: "/nonexistent/path.mkv", status: "ok" });
    const res = await callDelete(row.id);
    expect(status(res)).toBe(409);
    const body = (await jsonBody(res)) as { error: string };
    expect(body.error).toMatch(/not 'broken'/);
  });

  test("deletes a symlink whose target is unplayable (probe fails)", async () => {
    mockProbeResult = { ok: false, packets: 0, error: "empty file", elapsedMs: 5 };

    const target = join(tmpDir, "target.mkv");
    await writeFile(target, "");
    const link = join(tmpDir, "link.mkv");
    await symlink(target, link);
    // Target exists but is empty/unplayable — probe says not ok.

    const st = await lstat(link);
    expect(st.isSymbolicLink()).toBe(true);

    const row = await seed({ filePath: link });
    const res = await callDelete(row.id);
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as { deleted: boolean; filePath: string };
    expect(body.deleted).toBe(true);

    // The symlink is gone.
    let gone = false;
    try { await lstat(link); } catch { gone = true; }
    expect(gone).toBe(true);

    // The row is gone too.
    const remaining = await testDB.db.fileCheck.findUnique({ where: { id: row.id } });
    expect(remaining).toBeNull();
  });

  test("refuses unlink if the symlink was replaced during the probe", async () => {
    const linkPath = join(tmpDir, "replaced.mkv");
    const target = join(tmpDir, "missing-target");
    await symlink(target, linkPath);
    const row = await seed({ filePath: linkPath });
    afterProbe = async () => { await rm(linkPath); await writeFile(linkPath, "regular replacement"); };
    const res = await callDelete(row.id);
    expect(status(res)).toBe(409);
    expect((await lstat(linkPath)).isFile()).toBe(true);
    const { getBlFinderLog } = await import("@/lib/db/queries");
    expect((await getBlFinderLog())[0]?.msg).toContain("path authorization changed");
  });

  test("refuses to delete if the symlink target is playable (recovered)", async () => {
    mockProbeResult = { ok: true, packets: 5, elapsedMs: 10 };

    const target = join(tmpDir, "target.mkv");
    await writeFile(target, "");
    const link = join(tmpDir, "link.mkv");
    await symlink(target, link);

    const row = await seed({ filePath: link });
    const res = await callDelete(row.id);
    expect(status(res)).toBe(409);
    const body = (await jsonBody(res)) as { error: string };
    expect(body.error).toMatch(/playable|packets/);

    // Symlink and row still present.
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    const stillThere = await testDB.db.fileCheck.findUniqueOrThrow({ where: { id: row.id } });
    expect(stillThere.id).toBe(row.id);
  });

  test("removes the exact broken regular leaf", async () => {
    const f = join(tmpDir, "file.mkv");
    await writeFile(f, "");
    const row = await seed({ filePath: f });
    const res = await callDelete(row.id);
    expect(status(res)).toBe(200);
    await expect(lstat(f)).rejects.toThrow();
    expect(await testDB.db.fileCheck.findUnique({ where: { id: row.id } })).toBeNull();
  });

  test("logs a safe warning when file removal succeeds but row cleanup fails", async () => {
    const f = join(tmpDir, "partial.mkv");
    await writeFile(f, "");
    const row = await seed({ filePath: f });
    await testDB.db.$executeRawUnsafe(`CREATE TRIGGER fail_fixture_row_delete BEFORE DELETE ON "file_checks" WHEN OLD.id = ${row.id} BEGIN SELECT RAISE(ABORT, 'fixture cleanup failure'); END`);
    try {
      const res = await callDelete(row.id);
      expect(status(res)).toBe(200);
      const body = await jsonBody(res) as { row_remaining: boolean };
      expect(body.row_remaining).toBe(true);
      const { getBlFinderLog } = await import("@/lib/db/queries");
      const entry = (await getBlFinderLog())[0];
      expect(entry?.level).toBe("warn");
      expect(entry?.msg).toContain("partial — file removed, database row cleanup failed");
      expect(entry?.msg).not.toContain("fixture cleanup failure");
    } finally {
      await testDB.db.$executeRawUnsafe("DROP TRIGGER fail_fixture_row_delete");
    }
  });

  test("refuses a regular leaf when ffprobe reports it healthy", async () => {
    mockProbeResult = { ok: true, packets: 3, elapsedMs: 5 };
    const f = join(tmpDir, "healthy.mkv");
    await writeFile(f, "video");
    const row = await seed({ filePath: f });
    expect(status(await callDelete(row.id))).toBe(409);
    expect((await lstat(f)).isFile()).toBe(true);
    const { getBlFinderLog } = await import("@/lib/db/queries");
    expect((await getBlFinderLog())[0]?.msg).toContain("probe was inconclusive");
  });

  test("refuses a regular leaf when ffprobe times out", async () => {
    mockProbeResult = { ok: false, packets: 0, error: "timeout after 10s", elapsedMs: 10_000 };
    const f = join(tmpDir, "timeout.mkv");
    await writeFile(f, "video");
    const row = await seed({ filePath: f });
    expect(status(await callDelete(row.id))).toBe(409);
    expect((await lstat(f)).isFile()).toBe(true);
  });

  test("default regular delete asks for a second confirmation after saved and fresh timeout", async () => {
    mockProbeResult = { ok: false, packets: 0, error: "timeout after 10s", elapsedMs: 10_000 };
    const filePath = join(tmpDir, "repeat-timeout.mkv");
    await writeFile(filePath, "video");
    const row = await seed({ filePath, errorMessage: "timeout after 30s" });
    const res = await callDelete(row.id);
    expect(status(res)).toBe(409);
    expect(await jsonBody(res)).toEqual({ code: "repeat_timeout_confirmation_required" });
    expect((await lstat(filePath)).isFile()).toBe(true);
  });

  test("explicit confirmation removes only the same row after a second exact timeout", async () => {
    mockProbeResult = { ok: false, packets: 0, error: "timeout after 10s", elapsedMs: 10_000 };
    const filePath = join(tmpDir, "approved-timeout.mkv");
    await writeFile(filePath, "video");
    const row = await seed({ filePath, errorMessage: "timeout after 30s" });
    const res = await callDelete(row.id, { deleteAnyway: true, filePath, errorMessage: "timeout after 30s" });
    expect(status(res)).toBe(200);
    await expect(lstat(filePath)).rejects.toThrow();
    expect(await testDB.db.fileCheck.findUnique({ where: { id: row.id } })).toBeNull();
  });

  test("rejects stale row, recovered file, unavailable backend, and changed authorization", async () => {
    mockProbeResult = { ok: false, packets: 0, error: "timeout after 10s", elapsedMs: 10_000 };
    const cases = ["stale", "recovered", "backend", "path"] as const;
    for (const kind of cases) {
      pathAuthorized = true;
      zurgAvailable = true;
      afterProbe = null;
      const filePath = join(tmpDir, `${kind}.mkv`);
      await writeFile(filePath, "video");
      const row = await seed({ filePath, errorMessage: "timeout after 30s" });
      if (kind === "stale") afterProbe = async () => { await testDB.db.fileCheck.update({ where: { id: row.id }, data: { errorMessage: "timeout after 31s" } }); };
      if (kind === "recovered") mockProbeResult = { ok: true, packets: 4, elapsedMs: 5 };
      if (kind === "backend") zurgAvailable = false;
      if (kind === "path") pathAuthorized = false;
      const res = await callDelete(row.id, { deleteAnyway: true, filePath, errorMessage: "timeout after 30s" });
      expect(status(res)).toBe(409);
      expect((await lstat(filePath)).isFile()).toBe(true);
      expect(await testDB.db.fileCheck.findUnique({ where: { id: row.id } })).not.toBeNull();
      mockProbeResult = { ok: false, packets: 0, error: "timeout after 10s", elapsedMs: 10_000 };
    }
  });
});
