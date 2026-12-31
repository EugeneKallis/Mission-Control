import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { makeTestDB, type TestDB } from "@/lib/db/test-helpers";
import { jsonBody, status } from "@/test-utils/route-helpers";

mock.module("@/lib/bl-finder-security", () => ({
  requireBlFinderRequest: async () => null,
}));

let testDB: TestDB;
let fixtureDir: string;

beforeAll(async () => {
  testDB = await makeTestDB();
  mock.module("@/lib/db", () => ({ db: testDB.db }));
});
afterAll(async () => { await testDB.cleanup(); });
beforeEach(async () => {
  await testDB.db.fileCheck.deleteMany();
  await testDB.db.setting.deleteMany();
  fixtureDir = await mkdtemp(join(tmpdir(), "blf-clear-results-"));
});
afterEach(async () => { await rm(fixtureDir, { recursive: true, force: true }); });

async function loadRoute() { return import(`./route?bust=${Date.now()}-${Math.random()}`); }
function request(body: string) {
  return new NextRequest("http://localhost/api/bl-finder/clear-results", { method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half" });
}
async function setConfig(enabled: boolean) {
  await testDB.db.setting.create({ data: { key: "blfinder_config", value: JSON.stringify({ enabled }) } });
}
async function seed(filePath: string, isIgnored = false) {
  return testDB.db.fileCheck.create({ data: { filePath, mediaDir: "old-root", status: isIgnored ? "ok" : "broken", isIgnored } });
}

describe("POST /api/bl-finder/clear-results", () => {
  test("requires an explicit confirmation payload", async () => {
    await setConfig(false);
    const { POST } = await loadRoute();
    expect(status(await POST(request(JSON.stringify({ confirmed: false })) ))).toBe(400);
  });

  test("refuses while enabled or running", async () => {
    const { POST } = await loadRoute();
    await setConfig(true);
    expect(status(await POST(request(JSON.stringify({ confirmed: true }))))).toBe(409);
    await testDB.db.setting.update({ where: { key: "blfinder_config" }, data: { value: JSON.stringify({ enabled: false }) } });
    await testDB.db.setting.create({ data: { key: "blfinder_status", value: JSON.stringify({ running: true }) } });
    expect(status(await POST(request(JSON.stringify({ confirmed: true }))))).toBe(409);
  });

  test("clears all saved results only, preserving settings, logs, and files", async () => {
    await setConfig(false);
    const statusValue = JSON.stringify({ running: false, lastPassAt: 10 });
    const logValue = JSON.stringify([{ t: 1, level: "info", msg: "keep" }]);
    await testDB.db.setting.createMany({ data: [{ key: "blfinder_status", value: statusValue }, { key: "blfinder_log", value: logValue }] });
    const filePath = join(fixtureDir, "sentinel.mkv");
    await writeFile(filePath, "leave this file");
    await seed("/historical/old/path/stale.mkv");
    await seed("/another/old/path/ignored.mkv", true);
    const { POST } = await loadRoute();
    const res = await POST(request(JSON.stringify({ confirmed: true })));
    expect(status(res)).toBe(200);
    expect(await jsonBody(res)).toMatchObject({ cleared: 2 });
    expect(await testDB.db.fileCheck.count()).toBe(0);
    expect((await testDB.db.setting.findUniqueOrThrow({ where: { key: "blfinder_config" } })).value).toBe(JSON.stringify({ enabled: false }));
    expect((await testDB.db.setting.findUniqueOrThrow({ where: { key: "blfinder_status" } })).value).toBe(statusValue);
    expect((await testDB.db.setting.findUniqueOrThrow({ where: { key: "blfinder_log" } })).value).toBe(logValue);
    expect(await readFile(filePath, "utf8")).toBe("leave this file");
  });
});
