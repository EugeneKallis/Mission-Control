import { afterAll, beforeAll, beforeEach, describe, expect, test, mock } from "bun:test";
import { makeTestDB, type TestDB } from "@/lib/db/test-helpers";
import type { LookupAddress } from "node:dns";
import type { ProbeResult, ScraperImageSource } from "@/lib/scraper-image-health";

let testDB: TestDB;
beforeAll(async () => {
  testDB = await makeTestDB();
  mock.module("@/lib/db", () => ({ db: testDB.db }));
});
afterAll(async () => { await testDB.cleanup(); });
beforeEach(async () => {
  await testDB.db.scrapeResult.deleteMany();
  await testDB.db.setting.deleteMany();
});

async function worker() {
  return import(`./scraper-image-health.ts?bust=${Date.now()}-${Math.random()}`);
}
async function seed(imageUrl: string, title = "Row") {
  return testDB.db.scrapeResult.create({ data: { source: "pornrips", title, uniqueKey: `${title}-${Math.random()}`, imageUrl } });
}

test("pinned HTTPS lookup returns Bun's required all-address array", async () => {
  const { makePinnedLookup } = await worker();
  const lookup = makePinnedLookup("8.8.8.8");
  const result = await new Promise<unknown>((resolve, reject) => {
    lookup("images.projectjav.com", { all: true, family: 4 }, (error: NodeJS.ErrnoException | null, address: LookupAddress[]) => error ? reject(error) : resolve(address));
  });
  expect(result).toEqual([{ address: "8.8.8.8", family: 4 }]);
});

describe("scraper image health cleanup", () => {
  test("deletes immediately when a saved preview is definitively broken", async () => {
    const row = await seed("https://img3.pixhost.cc/a.jpg,https://img3.pixhost.cc/b.jpg");
    const { runImageHealthCleanup } = await worker();
    const result = await runImageHealthCleanup({ now: 1_000_000, probe: async (_source: ScraperImageSource, url: string): Promise<ProbeResult> => url.endsWith("a.jpg") ? "broken" : "healthy", deadlineMs: 2_000 });
    expect(result.deleted).toBe(1);
    expect(result.partial).toBe(1);
    expect(await testDB.db.scrapeResult.findUnique({ where: { id: row.id } })).toBeNull();
  });

  test("keeps healthy, all-unknown, invalid URL, and hidden rows", async () => {
    const healthy = await seed("https://img3.pixhost.cc/healthy.jpg", "healthy");
    const uncertain = await seed("https://img3.pixhost.cc/unknown.jpg", "uncertain");
    const invalid = await seed("not a URL", "invalid");
    const hidden = await seed("https://img3.pixhost.cc/h.jpg", "hidden");
    await testDB.db.scrapeResult.update({ where: { id: hidden.id }, data: { isHidden: true } });
    const { runImageHealthCleanup } = await worker();
    const result = await runImageHealthCleanup({ probe: async (_s: ScraperImageSource, url: string): Promise<ProbeResult> => url.includes("unknown") ? "inconclusive" : "healthy", deadlineMs: 2_000 });
    expect(result.deleted).toBe(0);
    expect(await testDB.db.scrapeResult.count()).toBe(4);
  });

  test("deletes every definitive hit without the old daily cap", async () => {
    const { runImageHealthCleanup } = await worker();
    const firstDay = 1_800_000_000_000;
    for (let i = 0; i < 101; i++) await seed(`https://img3.pixhost.cc/${i}.jpg`, `row-${i}`);
    const probe = async () => "broken" as const;
    const result = await runImageHealthCleanup({ now: firstDay, probe, deadlineMs: 5_000 });
    expect(result.deleted).toBe(101);
    expect(await testDB.db.scrapeResult.count()).toBe(0);
  });

  test("skips an overlapping invocation", async () => {
    const now = Date.now();
    await testDB.db.setting.create({ data: { key: "scraper_image_health:run_lock:v1", value: String(now) } });
    const { runImageHealthCleanup } = await worker();
    const result = await runImageHealthCleanup({ now, probe: async () => "broken" });
    expect(result.skipped).toBe(1);
    expect(result.scanned).toBe(0);
  });

  test("guards against an image URL change while a probe is in flight", async () => {
    const changed = await seed("https://img3.pixhost.cc/original.jpg", "changed");
    const { runImageHealthCleanup } = await worker();
    const result = await runImageHealthCleanup({ probe: async () => {
      await testDB.db.scrapeResult.update({ where: { id: changed.id }, data: { imageUrl: "https://img3.pixhost.cc/replaced.jpg" } });
      return "broken";
    }, deadlineMs: 2_000 });
    expect(result.deleted).toBe(0);
    expect((await testDB.db.scrapeResult.findUniqueOrThrow({ where: { id: changed.id } })).imageUrl).toContain("replaced");
  });

  test("consumes fresh exact legacy flags and discards stale or mismatching flags", async () => {
    const fresh = await seed("https://img3.pixhost.cc/fresh.jpg", "legacy-fresh");
    const stale = await seed("https://img3.pixhost.cc/stale.jpg", "legacy-stale");
    const changed = await seed("https://img3.pixhost.cc/changed.jpg", "legacy-changed");
    const hidden = await seed("https://img3.pixhost.cc/hidden.jpg", "legacy-hidden");
    await testDB.db.scrapeResult.update({ where: { id: changed.id }, data: { imageUrl: "https://img3.pixhost.cc/current.jpg" } });
    await testDB.db.scrapeResult.update({ where: { id: hidden.id }, data: { isHidden: true } });
    const now = Date.now();
    await testDB.db.setting.create({ data: { key: "scraper_image_health:v1", value: JSON.stringify({ version: 1, confirmations: {}, dailyDeletes: {}, resume: {}, flags: {
      [`pornrips:${fresh.id}`]: { checkedAt: now, broken: true, imageUrl: fresh.imageUrl },
      [`pornrips:${stale.id}`]: { checkedAt: now - 27 * 60 * 60 * 1000, broken: true, imageUrl: stale.imageUrl },
      [`pornrips:${changed.id}`]: { checkedAt: now, broken: true, imageUrl: changed.imageUrl },
      [`pornrips:${hidden.id}`]: { checkedAt: now, broken: true, imageUrl: hidden.imageUrl },
    } }) } });
    const { runImageHealthCleanup } = await worker();
    const result = await runImageHealthCleanup({ now, probe: async () => "healthy", deadlineMs: 2_000 });
    expect(result.deleted).toBe(1);
    expect(await testDB.db.scrapeResult.findUnique({ where: { id: fresh.id } })).toBeNull();
    expect(await testDB.db.scrapeResult.findUnique({ where: { id: stale.id } })).not.toBeNull();
    const state = JSON.parse((await testDB.db.setting.findUniqueOrThrow({ where: { key: "scraper_image_health:v1" } })).value!);
    expect(Object.keys(state.flags)).toEqual([]);
  });

  test("probe cache does not share outcomes across sources", async () => {
    await testDB.db.scrapeResult.create({ data: { source: "projectjav", title: "pj", uniqueKey: "pj-cache", imageUrl: "https://images.projectjav.com/shared.jpg" } });
    await seed("https://images.projectjav.com/shared.jpg", "pr-cache");
    const seen: string[] = [];
    const { runImageHealthCleanup } = await worker();
    const result = await runImageHealthCleanup({ now: 4_000_000, probe: async (source: ScraperImageSource): Promise<ProbeResult> => { seen.push(source); return source === "projectjav" ? "broken" : "inconclusive"; }, deadlineMs: 2_000 });
    expect(seen).toEqual(["projectjav", "pornrips"]);
    expect(result.uniquePreviews).toBe(2);
  });

  test("deduplicates previews within one run without sharing cached results across rows incorrectly", async () => {
    await seed("https://img3.pixhost.cc/a.jpg", "cached-donor");
    await seed("https://img3.pixhost.cc/a.jpg,https://img3.pixhost.cc/c.jpg", "cached-target");
    const { runImageHealthCleanup } = await worker();
    const seen: string[] = [];
    const result = await runImageHealthCleanup({ probe: async (_source: ScraperImageSource, url: string): Promise<ProbeResult> => { seen.push(url); return "healthy"; }, deadlineMs: 2_000 });
    expect(seen).toEqual(["https://img3.pixhost.cc/a.jpg", "https://img3.pixhost.cc/c.jpg"]);
    expect(result.uniquePreviews).toBe(2);
  });

  test("bounded pass scans from a saved cursor and clears it at the high water mark", async () => {
    for (let i = 0; i < 4; i++) {
      await testDB.db.scrapeResult.create({ data: { source: "projectjav", title: `pj${i}`, uniqueKey: `pj-resume-${i}`, imageUrl: `https://images.projectjav.com/${i}.jpg` } });
      await seed(`https://img3.pixhost.cc/${i}.jpg`, `pr${i}`);
    }
    const { runImageHealthCleanup } = await worker();
    const projectjavRows = await testDB.db.scrapeResult.findMany({ where: { source: "projectjav" }, orderBy: { id: "asc" } });
    const state = { version: 1, confirmations: {}, flags: {}, dailyDeletes: {}, resume: { projectjav: projectjavRows[0].id } };
    await testDB.db.setting.create({ data: { key: "scraper_image_health:v1", value: JSON.stringify(state) } });
    const seen: string[] = [];
    const second = await runImageHealthCleanup({ probe: async (_source: ScraperImageSource, url: string) => { seen.push(url); return "healthy"; }, deadlineMs: 2_000 });
    expect(second.scanned).toBe(7);
    expect(seen).toEqual(["https://images.projectjav.com/1.jpg", "https://images.projectjav.com/2.jpg", "https://images.projectjav.com/3.jpg", "https://img3.pixhost.cc/0.jpg", "https://img3.pixhost.cc/1.jpg", "https://img3.pixhost.cc/2.jpg", "https://img3.pixhost.cc/3.jpg"]);
    const finalState = JSON.parse((await testDB.db.setting.findUniqueOrThrow({ where: { key: "scraper_image_health:v1" } })).value!);
    expect(finalState.resume.projectjav).toBeUndefined();
    expect(finalState.resume.pornrips).toBeUndefined();
    finalState.resume.projectjav = 999999;
    await testDB.db.setting.update({ where: { key: "scraper_image_health:v1" }, data: { value: JSON.stringify(finalState) } });
    const staleSeen: string[] = [];
    const stale = await runImageHealthCleanup({ probe: async (_source: ScraperImageSource, url: string) => { staleSeen.push(url); return "healthy"; }, deadlineMs: 2_000 });
    expect(stale.scanned).toBe(8);
    expect(staleSeen.slice(0, 4)).toEqual(["https://images.projectjav.com/0.jpg", "https://images.projectjav.com/1.jpg", "https://images.projectjav.com/2.jpg", "https://images.projectjav.com/3.jpg"]);
    const cleared = JSON.parse((await testDB.db.setting.findUniqueOrThrow({ where: { key: "scraper_image_health:v1" } })).value!);
    expect(cleared.resume.projectjav).toBeUndefined();
  });
});
