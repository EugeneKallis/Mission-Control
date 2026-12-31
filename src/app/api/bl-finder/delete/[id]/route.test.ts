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
mock.module("@/lib/bl-finder-security", () => ({ ...blFinderSecurity, requireBlFinderRequest: async () => null, isAuthorizedBlFinderFile: async () => true, validateCurrentBlFinderPath: async (path: string) => path }));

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
  mock.module("@/lib/media-dependency-breaker", () => ({ probeZurgAvailability: async () => true }));
});

beforeEach(() => {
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

async function seed(p: { filePath: string; status?: string }) {
  return testDB.db.fileCheck.create({
    data: {
      filePath: p.filePath,
      status: p.status ?? "broken",
      mediaDir: "special",
    },
  });
}

function callDelete(id: number | string) {
  return loadRoute().then(({ POST }) =>
    POST(
      new NextRequest(`http://localhost/api/bl-finder/delete/${id}`, { method: "POST", headers: { } }),
      { params: Promise.resolve({ id: String(id) }) },
    ),
  );
}

describe("POST /api/bl-finder/delete/[id]", () => {
  test("rejects non-numeric id", async () => {
    const res = await callDelete("abc");
    expect(status(res)).toBe(400);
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

  test("refuses a regular leaf when ffprobe reports it healthy", async () => {
    mockProbeResult = { ok: true, packets: 3, elapsedMs: 5 };
    const f = join(tmpDir, "healthy.mkv");
    await writeFile(f, "video");
    const row = await seed({ filePath: f });
    expect(status(await callDelete(row.id))).toBe(409);
    expect((await lstat(f)).isFile()).toBe(true);
  });

  test("refuses a regular leaf when ffprobe times out", async () => {
    mockProbeResult = { ok: false, packets: 0, error: "timeout after 10s", elapsedMs: 10_000 };
    const f = join(tmpDir, "timeout.mkv");
    await writeFile(f, "video");
    const row = await seed({ filePath: f });
    expect(status(await callDelete(row.id))).toBe(409);
    expect((await lstat(f)).isFile()).toBe(true);
  });
});
