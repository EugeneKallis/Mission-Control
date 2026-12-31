/**
 * Unit tests for GET/PUT /api/bl-finder/config
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { makeTestDB, type TestDB } from "@/lib/db/test-helpers";
import { getRequest, jsonBody, jsonRequest, status } from "@/test-utils/route-helpers";
let pathValidationFails = false;
mock.module("@/lib/bl-finder-security", () => ({
  requireBlFinderRequest: async () => null,
  validateCurrentBlFinderPath: async (path: string) => { if (pathValidationFails) throw new Error("mount unavailable"); return path; },
}));

let testDB: TestDB;

beforeAll(async () => {
  testDB = await makeTestDB();
  mock.module("@/lib/db", () => ({ db: testDB.db }));
});

afterAll(async () => {
  await testDB.cleanup();
});

beforeEach(async () => {
  pathValidationFails = false;
  await testDB.db.setting.deleteMany();
});

async function loadRoute() {
  return import(`./route?bust=${Date.now()}-${Math.random()}`);
}

describe("GET /api/bl-finder/config", () => {
  test("returns defaults when no row is stored", async () => {
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/bl-finder/config"));
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      config: { intervalSec: number; batchSize: number };
      defaults: { intervalSec: number };
    };
    expect(body.config.intervalSec).toBe(60);
    expect(body.config.batchSize).toBe(5);
    expect(body.defaults.intervalSec).toBe(60);
  });

  test("returns editable config and unavailable path status during mount outage", async () => {
    await testDB.db.setting.create({ data: { key: "blfinder_config", value: JSON.stringify({ enabled: true, intervalSec: 60, batchSize: 5, concurrency: 2, timeoutSec: 30, recheckAgeDays: 7, discoverIntervalSec: 1800, mediaDirs: ["special"], scanPath: "/mnt/zurg/special" }) } });
    pathValidationFails = true;
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/bl-finder/config"));
    expect(status(res)).toBe(200);
    expect(await jsonBody(res)).toMatchObject({ config: { scanPath: "/mnt/zurg/special" }, pathAvailability: { available: false } });
  });
});

describe("PUT /api/bl-finder/config", () => {
  test("merges partial updates into the stored config", async () => {
    const { PUT } = await loadRoute();
    const res = await PUT(jsonRequest("/api/bl-finder/config", { batchSize: 20 }, "PUT"));
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      config: { batchSize: number; intervalSec: number };
    };
    expect(body.config.batchSize).toBe(20);
    // Untouched fields keep their defaults.
    expect(body.config.intervalSec).toBe(60);
  });

  test("validates input — rejects negative batchSize", async () => {
    const { PUT } = await loadRoute();
    const res = await PUT(jsonRequest("/api/bl-finder/config", { batchSize: -1 }, "PUT"));
    expect(status(res)).toBe(400);
  });

  test("validates input — rejects timeoutSec > 600", async () => {
    const { PUT } = await loadRoute();
    const res = await PUT(jsonRequest("/api/bl-finder/config", { timeoutSec: 9999 }, "PUT"));
    expect(status(res)).toBe(400);
  });

  test("validates input — rejects invalid JSON body", async () => {
    const { PUT } = await loadRoute();
    const req = new (await import("next/server")).NextRequest(
      "http://localhost/api/bl-finder/config",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: "not json",
        duplex: "half",
      },
    );
    const res = await PUT(req);
    expect(status(res)).toBe(400);
  });

  test("subsequent GET returns the merged config", async () => {
    const { PUT, GET } = await loadRoute();
    await PUT(jsonRequest("/api/bl-finder/config", { concurrency: 8 }, "PUT"));
    const res = await GET(getRequest("/api/bl-finder/config"));
    const body = (await jsonBody(res)) as { config: { concurrency: number; intervalSec: number } };
    expect(body.config.concurrency).toBe(8);
    expect(body.config.intervalSec).toBe(60);
  });

  test("accepts enabled=false, persists it, and clears stale pass status", async () => {
    await testDB.db.setting.create({
      data: {
        key: "blfinder_status",
        value: JSON.stringify({
          running: false,
          setAt: Date.now(),
          lastPassAt: Date.now(),
          processed: 4,
          ok: 3,
          broken: 1,
          error: null,
          forceWakeAt: Date.now() + 5000,
        }),
      },
    });

    const { PUT, GET } = await loadRoute();
    const r1 = await PUT(jsonRequest("/api/bl-finder/config", { enabled: false }, "PUT"));
    expect(status(r1)).toBe(200);
    const b1 = (await jsonBody(r1)) as { config: { enabled: boolean } };
    expect(b1.config.enabled).toBe(false);
    const r2 = await GET(getRequest("/api/bl-finder/config"));
    const b2 = (await jsonBody(r2)) as { config: { enabled: boolean } };
    expect(b2.config.enabled).toBe(false);

    const statusRow = await testDB.db.setting.findUniqueOrThrow({
      where: { key: "blfinder_status" },
    });
    const workerStatus = JSON.parse(statusRow.value!);
    expect(workerStatus.lastPassAt).toBeNull();
    expect(workerStatus.forceWakeAt).toBeNull();
    expect(workerStatus.processed).toBe(0);
    expect(workerStatus.ok).toBe(0);
    expect(workerStatus.broken).toBe(0);
  });

  test("a path-only update preserves the existing live settings", async () => {
    await testDB.db.setting.create({ data: { key: "blfinder_config", value: JSON.stringify({ enabled: false, intervalSec: 73, batchSize: 9, concurrency: 4, timeoutSec: 22, recheckAgeDays: 3, discoverIntervalSec: 600, mediaDirs: ["special"], scanPath: "/mnt/zurg/special" }) } });
    await testDB.db.setting.create({ data: { key: "blfinder_status", value: JSON.stringify({ running: false, setAt: 1, lastPassAt: 2, processed: 3, ok: 2, broken: 1, error: null, forceWakeAt: 4 }) } });
    const { PUT } = await loadRoute();
    const res = await PUT(jsonRequest("/api/bl-finder/config", { scanPath: "/mnt/zurg/special/archive" }, "PUT"));
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as { config: { enabled: boolean; intervalSec: number; batchSize: number; concurrency: number; scanPath: string } };
    expect(body.config).toMatchObject({ enabled: false, intervalSec: 73, batchSize: 9, concurrency: 4, scanPath: "/mnt/zurg/special/archive" });
    const statusRow = await testDB.db.setting.findUniqueOrThrow({ where: { key: "blfinder_status" } });
    expect(JSON.parse(statusRow.value!)).toMatchObject({ lastPassAt: 2, processed: 3, forceWakeAt: 4 });
  });
});
