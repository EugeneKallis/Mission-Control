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
  test("requires two all-preview broken passes 20 hours apart and deletes only the still-visible unchanged row", async () => {
    const row = await seed("https://img3.pixhost.cc/a.jpg,https://img3.pixhost.cc/b.jpg");
    const { runImageHealthCleanup } = await worker();
    const probe = async () => "broken" as const;
    const first = await runImageHealthCleanup({ now: 1_000_000, observationNow: () => 1_000_000, probe, deadlineMs: 2_000 });
    expect(first.deleted).toBe(0);
    const tooSoon = await runImageHealthCleanup({ now: 1_000_000 + 19 * 60 * 60 * 1000, observationNow: () => 1_000_000 + 19 * 60 * 60 * 1000, probe, deadlineMs: 2_000 });
    expect(tooSoon.deleted).toBe(0);
    const last = await runImageHealthCleanup({ now: 1_000_000 + 20 * 60 * 60 * 1000, observationNow: () => 1_000_000 + 20 * 60 * 60 * 1000, probe, deadlineMs: 2_000 });
    expect(last.deleted).toBe(1);
    expect(await testDB.db.scrapeResult.findUnique({ where: { id: row.id } })).toBeNull();
  });

  test("keeps partial, inconclusive, recovered, and hidden rows", async () => {
    const partial = await seed("https://img3.pixhost.cc/p.jpg,https://img3.pixhost.cc/q.jpg", "partial");
    const uncertain = await seed("https://img3.pixhost.cc/u.jpg", "uncertain");
    const recovered = await seed("https://img3.pixhost.cc/r.jpg", "recovered");
    const hidden = await seed("https://img3.pixhost.cc/h.jpg", "hidden");
    const missing = await seed("", "missing");
    await testDB.db.scrapeResult.update({ where: { id: hidden.id }, data: { isHidden: true } });
    const { runImageHealthCleanup } = await worker();
    const at = 2_000_000;
    await runImageHealthCleanup({ now: at, observationNow: () => at, probe: async (_s: ScraperImageSource, url: string): Promise<ProbeResult> => url.includes("r.jpg") ? "broken" : "broken", deadlineMs: 2_000 });
    await runImageHealthCleanup({ now: at + 21 * 60 * 60 * 1000, observationNow: () => at + 21 * 60 * 60 * 1000, probe: async (_s: ScraperImageSource, url: string): Promise<ProbeResult> => {
      if (url.includes("p.jpg")) return "broken";
      if (url.includes("q.jpg")) return "healthy";
      if (url.includes("u.jpg")) return "inconclusive";
      if (url.includes("r.jpg")) return "healthy";
      return "broken";
    }, deadlineMs: 2_000 });
    const remaining = await testDB.db.scrapeResult.findMany({ orderBy: { id: "asc" } });
    expect(remaining.map((item) => item.id)).toEqual([partial.id, uncertain.id, recovered.id, hidden.id, missing.id]);
    const setting = await testDB.db.setting.findUnique({ where: { key: "scraper_image_health:v1" } });
    expect(JSON.parse(setting?.value ?? "{}").flags[`pornrips:${partial.id}`]).toMatchObject({ broken: true, imageUrl: partial.imageUrl });
  });

  test("persists daily delete limit across separate runs", async () => {
    const { runImageHealthCleanup } = await worker();
    const firstDay = 1_800_000_000_000;
    for (let i = 0; i < 101; i++) await seed(`https://img3.pixhost.cc/${i}.jpg`, `row-${i}`);
    const probe = async () => "broken" as const;
    await runImageHealthCleanup({ now: firstDay, observationNow: () => firstDay, probe, deadlineMs: 5_000 });
    const result = await runImageHealthCleanup({ now: firstDay + 20 * 60 * 60 * 1000, observationNow: () => firstDay + 20 * 60 * 60 * 1000, probe, deadlineMs: 5_000 });
    expect(result.deleted).toBe(100);
    expect(await testDB.db.scrapeResult.count()).toBe(1);
  });

  test("skips an overlapping invocation", async () => {
    const now = Date.now();
    await testDB.db.setting.create({ data: { key: "scraper_image_health:run_lock:v1", value: String(now) } });
    const { runImageHealthCleanup } = await worker();
    const result = await runImageHealthCleanup({ now, probe: async () => "broken" });
    expect(result.skipped).toBe(1);
    expect(result.scanned).toBe(0);
  });

  test("a saved image change or hidden visibility breaks the confirmation chain", async () => {
    const changed = await seed("https://img3.pixhost.cc/original.jpg", "changed");
    const hidden = await seed("https://img3.pixhost.cc/hidden.jpg", "hidden-after-pass");
    const { runImageHealthCleanup } = await worker();
    const at = 3_000_000;
    await runImageHealthCleanup({ now: at, observationNow: () => at, probe: async () => "broken", deadlineMs: 2_000 });
    await testDB.db.scrapeResult.update({ where: { id: changed.id }, data: { imageUrl: "https://img3.pixhost.cc/replaced.jpg" } });
    await testDB.db.scrapeResult.update({ where: { id: hidden.id }, data: { isHidden: true } });
    await runImageHealthCleanup({ now: at + 21 * 60 * 60 * 1000, observationNow: () => at + 21 * 60 * 60 * 1000, probe: async () => "broken", deadlineMs: 2_000 });
    expect(await testDB.db.scrapeResult.count()).toBe(2);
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

  test("cached preview keeps its first completion time and cannot age a confirmation by row time", async () => {
    await seed("https://img3.pixhost.cc/a.jpg", "cached-donor");
    const target = await seed("https://img3.pixhost.cc/a.jpg,https://img3.pixhost.cc/c.jpg", "cached-target");
    const { runImageHealthCleanup } = await worker();
    const t0 = 10_000;
    const firstTimes = [t0, t0 + 60 * 60 * 1000];
    let secondIndex = 0;
    const probe = async () => "broken" as const;
    await runImageHealthCleanup({ now: t0, observationNow: () => firstTimes.shift()!, probe, deadlineMs: 2_000 });
    const secondTimes = [t0 + 20 * 60 * 60 * 1000, t0 + 22 * 60 * 60 * 1000];
    await runImageHealthCleanup({ now: t0 + 20 * 60 * 60 * 1000, observationNow: () => secondTimes[secondIndex++]!, probe, deadlineMs: 2_000 });
    expect(await testDB.db.scrapeResult.findUnique({ where: { id: target.id } })).not.toBeNull();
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
