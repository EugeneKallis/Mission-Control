import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import { makeTestDB, type TestDB } from "@/lib/db/test-helpers";

let testDB: TestDB;
beforeAll(async () => {
  testDB = await makeTestDB();
  mock.module("@/lib/db", () => ({ db: testDB.db }));
});
afterAll(() => testDB.cleanup());
beforeEach(async () => {
  await testDB.db.setting.deleteMany();
  await testDB.db.proxmoxEndpoint.deleteMany();
  await testDB.db.proxmoxEndpoint.create({ data: { id: 1, name: "PVE", apiUrl: "https://pve.test", apiToken: "secret" } });
});

async function load() { return import(`./route?bust=${Date.now()}-${Math.random()}`); }
const requestOf = (body: unknown, headers: Record<string, string> = { "content-type": "application/json", host: "localhost", origin: "http://localhost" }) => ({
  url: "http://localhost/api/pve/pins",
  headers: new Headers(headers),
  json: async () => { if (body === "INVALID_JSON") throw new Error("bad JSON"); return body; },
}) as NextRequest;
const put = (body: unknown) => requestOf(body);

describe("global LXC pins", () => {
  test("sets independently, is idempotent, and reads the shared Setting rows", async () => {
    const { GET, PUT } = await load();
    expect((await PUT(put({ type: "lxc", endpointId: 1, vmid: 200, pinned: true }))).status).toBe(200);
    expect((await PUT(put({ type: "lxc", endpointId: 1, vmid: 201, pinned: true }))).status).toBe(200);
    expect((await PUT(put({ type: "lxc", endpointId: 1, vmid: 200, pinned: true }))).status).toBe(200);
    expect((await GET()).json()).resolves.toEqual({ pins: [{ type: "lxc", endpointId: 1, vmid: 200 }, { type: "lxc", endpointId: 1, vmid: 201 }] });
    expect(await testDB.db.setting.count()).toBe(2);
  });

  test("unset is idempotent and leaves other pins intact", async () => {
    const { GET, PUT } = await load();
    await PUT(put({ type: "lxc", endpointId: 1, vmid: 200, pinned: true }));
    await PUT(put({ type: "lxc", endpointId: 1, vmid: 201, pinned: true }));
    await PUT(put({ type: "lxc", endpointId: 1, vmid: 200, pinned: false }));
    await PUT(put({ type: "lxc", endpointId: 1, vmid: 200, pinned: false }));
    expect((await GET()).json()).resolves.toEqual({ pins: [{ type: "lxc", endpointId: 1, vmid: 201 }] });
  });

  test("rejects invalid JSON, non-canonical IDs, unknown endpoint, type, and cross-origin writes", async () => {
    const { PUT } = await load();
    const invalidJson = requestOf("INVALID_JSON");
    expect((await PUT(invalidJson)).status).toBe(400);
    for (const body of [
      { type: "vm", endpointId: 1, vmid: 200, pinned: true },
      { type: "lxc", endpointId: "1", vmid: 200, pinned: true },
      { type: "lxc", endpointId: 1, vmid: 200.5, pinned: true },
      { type: "lxc", endpointId: 2, vmid: 200, pinned: true },
    ]) expect((await PUT(put(body))).status).toBe(400);
    expect((await PUT(requestOf({ type: "lxc", endpointId: 1, vmid: 200, pinned: true }, { "content-type": "application/json", host: "localhost", origin: "https://attacker.test" }))).status).toBe(403);
  });

  test("accepts browser origins matching the observed Host across proxy schemes", async () => {
    const { PUT } = await load();
    for (const origin of ["http://scripts.lan:3000", "https://scripts.lan:3000"]) {
      expect((await PUT(requestOf({ type: "lxc", endpointId: 1, vmid: 200, pinned: true }, { "content-type": "application/json", host: "scripts.lan:3000", origin, "sec-fetch-site": "same-origin" }))).status).toBe(200);
    }
    expect((await PUT(requestOf("INVALID_JSON", { "content-type": "application/json", host: "scripts.lan:3000", origin: "http://scripts.lan:3000", "sec-fetch-site": "same-origin" }))).status).toBe(400);
  });

  test("rejects null Origin and non-same-origin Fetch Metadata while allowing originless LAN clients", async () => {
    const { PUT } = await load();
    const body = JSON.stringify({ type: "lxc", endpointId: 1, vmid: 200, pinned: true });
    const rejectedHeaders: Record<string, string>[] = [
      { "content-type": "application/json", host: "scripts.lan:3000", origin: "null" },
      { "content-type": "application/json", host: "scripts.lan:3000", origin: "http://scripts.lan:3000", "sec-fetch-site": "same-site" },
      { "content-type": "application/json", host: "scripts.lan:3000", origin: "http://scripts.lan:3000", "sec-fetch-site": "cross-site" },
    ];
    for (const headers of rejectedHeaders) {
      expect((await PUT(requestOf(JSON.parse(body), headers))).status).toBe(403);
    }
    expect((await PUT(requestOf(JSON.parse(body), { "content-type": "application/json", host: "scripts.lan:3000" }))).status).toBe(200);
  });

  test("never imports pre-existing browser pin data", async () => {
    const { GET } = await load();
    expect((await GET()).json()).resolves.toEqual({ pins: [] });
    expect(await testDB.db.setting.findMany()).toEqual([]);
  });
});
