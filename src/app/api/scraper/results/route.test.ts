/**
 * Unit tests for GET /api/scraper/results
 *
 * Strategy: spin up a temp-file Prisma client, mock @/lib/db, seed
 * scrape_result rows, and re-import the route with a cache-busting
 * query string so the mocks take effect.
 */

import {
  describe,
  test,
  expect,
  mock,
  beforeAll,
  afterAll,
  beforeEach,
} from "bun:test";
import { makeTestDB, type TestDB } from "@/lib/db/test-helpers";
import { getRequest, jsonBody, status } from "@/test-utils/route-helpers";

let testDB: TestDB;

beforeAll(async () => {
  testDB = await makeTestDB();
  mock.module("@/lib/db", () => ({ db: testDB.db }));
});

afterAll(async () => {
  await testDB.cleanup();
});

beforeEach(async () => {
  await testDB.db.scrapeResult.deleteMany();
  await testDB.db.setting.deleteMany({ where: { key: "scraper_image_health:v1" } });
});

async function loadRoute() {
  return import(`./route?bust=${Date.now()}-${Math.random()}`);
}

async function seed(opts: {
  source: string;
  title: string;
  imageUrl?: string | null;
  magnetLink?: string | null;
  torrentLink?: string | null;
  tags?: string | null;
  isHidden?: boolean;
  isDownloaded?: boolean;
  createdAt?: Date;
}) {
  return testDB.db.scrapeResult.create({
    data: {
      source: opts.source,
      title: opts.title,
      uniqueKey: `${opts.source}-${opts.title}-${Date.now()}-${Math.random()}`,
      imageUrl: opts.imageUrl ?? null,
      magnetLink: opts.magnetLink ?? null,
      torrentLink: opts.torrentLink ?? null,
      tags: opts.tags ?? null,
      isHidden: opts.isHidden ?? false,
      isDownloaded: opts.isDownloaded ?? false,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    },
  });
}

// ── GET /api/scraper/results ─────────────────────────────────────────────

describe("GET /api/scraper/results", () => {
  test("returns 200 and empty results when no rows exist", async () => {
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results?source=projectjav"));
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as { results: unknown[] };
    expect(body.results).toEqual([]);
  });

  test("defaults source to projectjav when query param is missing", async () => {
    await seed({ source: "projectjav", title: "Default source item" });
    await seed({ source: "pornrips", title: "Other source" });
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results"));
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      results: Array<{ source: string; title: string }>;
    };
    expect(body.results).toHaveLength(1);
    expect(body.results[0].source).toBe("projectjav");
  });

  test("returns visible rows for the given source", async () => {
    const visible = await seed({
      source: "projectjav",
      title: "Visible item",
      magnetLink: "magnet:?xt=urn:btih:ABC",
    });
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results?source=projectjav"));
    expect(status(res)).toBe(200);
    const body = (await jsonBody(res)) as {
      results: Array<{ id: number; source: string; title: string; magnet: string }>;
    };
    expect(body.results).toHaveLength(1);
    expect(body.results[0].id).toBe(visible.id);
    expect(body.results[0].title).toBe("Visible item");
    expect(body.results[0].magnet).toBe("magnet:?xt=urn:btih:ABC");
  });

  test("hides hidden rows from the response", async () => {
    await seed({ source: "projectjav", title: "Visible A" });
    await seed({ source: "projectjav", title: "Hidden B", isHidden: true });
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results?source=projectjav"));
    const body = (await jsonBody(res)) as { results: Array<{ title: string }> };
    expect(body.results).toHaveLength(1);
    expect(body.results[0].title).toBe("Visible A");
  });

  test("splits tags by comma and drops empty entries", async () => {
    await seed({
      source: "projectjav",
      title: "Tagged item",
      tags: "tag1,tag2,,tag3",
    });
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results?source=projectjav"));
    const body = (await jsonBody(res)) as { results: Array<{ tags: string[] }> };
    expect(body.results[0].tags).toEqual(["tag1", "tag2", "tag3"]);
  });

  test("returns empty tags array when tags is null", async () => {
    await seed({ source: "projectjav", title: "Untagged" });
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results?source=projectjav"));
    const body = (await jsonBody(res)) as { results: Array<{ tags: string[] }> };
    expect(body.results[0].tags).toEqual([]);
  });

  test("pornrips source returns only its two selected real preview slots", async () => {
    await seed({
      source: "pornrips",
      title: "Pornrips item",
      imageUrl: "https://a.example/torrent.png,https://a.example/1.jpg,https://a.example/k2s.png,https://a.example/2.jpg,https://a.example/3.jpg",
    });
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results?source=pornrips"));
    const body = (await jsonBody(res)) as {
      results: Array<{ image: string; images: string[] }>;
    };
    expect(body.results[0].image).toBe("https://a.example/1.jpg");
    expect(body.results[0].images).toEqual([
      "https://a.example/1.jpg",
      "https://a.example/2.jpg",
    ]);
  });

  test("non-pornrips source keeps imageUrl as-is in image field, images empty", async () => {
    await seed({
      source: "projectjav",
      title: "Single image",
      imageUrl: "https://a.example/cover.jpg",
    });
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results?source=projectjav"));
    const body = (await jsonBody(res)) as {
      results: Array<{ image: string; images: string[] }>;
    };
    expect(body.results[0].image).toBe("https://a.example/cover.jpg");
    expect(body.results[0].images).toEqual([]);
  });

  test("broken preview filter is applied before the cursor page and hide-all is not invoked by GET", async () => {
    const broken = await seed({ source: "pornrips", title: "Broken", imageUrl: "https://img3.pixhost.cc/a.jpg" });
    await seed({ source: "pornrips", title: "Healthy", imageUrl: "https://img3.pixhost.cc/b.jpg" });
    await testDB.db.setting.create({ data: { key: "scraper_image_health:v1", value: JSON.stringify({ version: 1, confirmations: {}, dailyDeletes: {}, flags: { [`pornrips:${broken.id}`]: { checkedAt: Date.now(), broken: true, imageUrl: broken.imageUrl } } }) } });
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results?source=pornrips&brokenOnly=1"));
    const body = await jsonBody(res) as { results: Array<{ id: number }> };
    expect(body.results.map((row) => row.id)).toEqual([broken.id]);
  });

  test("broken filter paginates filtered rows instead of slicing visible rows first", async () => {
    const brokenRows = [];
    for (let i = 0; i < 45; i++) {
      const row = await seed({ source: "projectjav", title: `health-${i}`, imageUrl: `https://images.projectjav.com/${i}.webp` });
      if (i % 2 === 0) brokenRows.push(row);
    }
    await testDB.db.setting.create({ data: { key: "scraper_image_health:v1", value: JSON.stringify({ version: 1, confirmations: {}, dailyDeletes: {}, flags: Object.fromEntries(brokenRows.map((row) => [`projectjav:${row.id}`, { checkedAt: Date.now(), broken: true, imageUrl: row.imageUrl }])) }) } });
    const { GET } = await loadRoute();
    const first = await GET(getRequest("/api/scraper/results?source=projectjav&brokenOnly=1"));
    const firstBody = await jsonBody(first) as { results: Array<{ id: number }>; nextCursor: { createdAt: string; id: number } | null };
    expect(firstBody.results.map((row) => row.id)).toEqual(brokenRows.slice(0, 20).map((row) => row.id));
    expect(firstBody.nextCursor?.id).toBe(brokenRows[19].id);
    const second = await GET(getRequest(`/api/scraper/results?source=projectjav&brokenOnly=1&cursorCreatedAt=${encodeURIComponent(firstBody.nextCursor!.createdAt)}&cursorId=${firstBody.nextCursor!.id}`));
    const secondBody = await jsonBody(second) as { results: Array<{ id: number }>; nextCursor: unknown };
    expect(secondBody.results.map((row) => row.id)).toEqual(brokenRows.slice(20).map((row) => row.id));
    expect(secondBody.nextCursor).toBeNull();
  });

  test("maps response fields from DB column names (magnet/torrent/is_downloaded/is_hidden/created_at)", async () => {
    await seed({
      source: "projectjav",
      title: "Field mapping item",
      magnetLink: "magnet:?xt=urn:btih:XYZ",
      torrentLink: "https://example.com/x.torrent",
      isDownloaded: true,
    });
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results?source=projectjav"));
    const body = (await jsonBody(res)) as {
      results: Array<{
        magnet: string;
        torrent: string;
        is_downloaded: boolean;
        is_hidden: boolean;
        created_at: string;
      }>;
    };
    expect(body.results[0].magnet).toBe("magnet:?xt=urn:btih:XYZ");
    expect(body.results[0].torrent).toBe("https://example.com/x.torrent");
    expect(body.results[0].is_downloaded).toBe(true);
    expect(body.results[0].is_hidden).toBe(false);
    expect(typeof body.results[0].created_at).toBe("string");
  });

  test("filters results by source and reports visible counts for every source", async () => {
    await seed({ source: "projectjav", title: "A" });
    await seed({ source: "projectjav", title: "Hidden A", isHidden: true });
    await seed({ source: "pornrips", title: "B" });
    await seed({ source: "pornrips", title: "C" });
    await seed({ source: "pornrips", title: "Hidden C", isHidden: true });
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results?source=pornrips"));
    const body = (await jsonBody(res)) as {
      results: Array<{ title: string }>;
      counts: Record<string, number>;
    };
    expect(body.results.map((result) => result.title)).toEqual(["B", "C"]);
    expect(body.counts).toEqual({ "projectjav": 1, pornrips: 2 });
  });

  test("sorts both scraper sources oldest first", async () => {
    const older = new Date("2026-09-16T00:00:00.000Z");
    const newer = new Date("2026-09-17T00:00:00.000Z");

    for (const source of ["projectjav", "pornrips"] as const) {
      await seed({ source, title: `${source} newer`, createdAt: newer });
      await seed({ source, title: `${source} older`, createdAt: older });
    }

    const { GET } = await loadRoute();
    for (const source of ["projectjav", "pornrips"] as const) {
      const res = await GET(getRequest(`/api/scraper/results?source=${source}`));
      const body = (await jsonBody(res)) as { results: Array<{ title: string }> };
      expect(body.results.map((result) => result.title)).toEqual([
        `${source} older`,
        `${source} newer`,
      ]);
    }
  });

  test("returns keyset-paginated pages with deterministic equal-timestamp ordering", async () => {
    const createdAt = new Date("2026-09-17T00:00:00.000Z");
    const rows = [];
    for (let index = 0; index < 25; index++) {
      rows.push(
        await seed({
          source: "projectjav",
          title: `Paginated ${index}`,
          createdAt,
        }),
      );
    }

    const { GET } = await loadRoute();
    const firstResponse = await GET(getRequest("/api/scraper/results?source=projectjav"));
    const firstBody = (await jsonBody(firstResponse)) as {
      results: Array<{ id: number }>;
      counts: Record<string, number>;
      nextCursor: { createdAt: string; id: number } | null;
    };
    const expectedIds = rows.map((row) => row.id).sort((a, b) => a - b);

    expect(firstBody.results).toHaveLength(20);
    expect(firstBody.results.map((result) => result.id)).toEqual(expectedIds.slice(0, 20));
    expect(firstBody.counts["projectjav"]).toBe(25);
    expect(firstBody.nextCursor).not.toBeNull();

    const cursor = firstBody.nextCursor!;
    const secondUrl =
      `/api/scraper/results?source=projectjav&cursorCreatedAt=${encodeURIComponent(cursor.createdAt)}` +
      `&cursorId=${cursor.id}`;
    const secondResponse = await GET(getRequest(secondUrl));
    const secondBody = (await jsonBody(secondResponse)) as {
      results: Array<{ id: number }>;
      counts: Record<string, number>;
      nextCursor: { createdAt: string; id: number } | null;
    };
    const secondIds = secondBody.results.map((result) => result.id);

    expect(secondIds).toHaveLength(5);
    expect(secondIds).toEqual(expectedIds.slice(20));
    expect(new Set([...firstBody.results.map((result) => result.id), ...secondIds]).size).toBe(25);
    expect(secondBody.counts["projectjav"]).toBe(25);
    expect(secondBody.nextCursor).toBeNull();
  });

  test("rejects partial and malformed pagination cursors", async () => {
    const invalidUrls = [
      "/api/scraper/results?source=projectjav&cursorCreatedAt=2026-09-17T00%3A00%3A00.000Z",
      "/api/scraper/results?source=projectjav&cursorId=1",
      "/api/scraper/results?source=projectjav&cursorCreatedAt=not-a-date&cursorId=1",
      "/api/scraper/results?source=projectjav&cursorCreatedAt=2026-09-17T00%3A00%3A00.000Z&cursorId=0",
    ];

    const { GET } = await loadRoute();
    for (const url of invalidUrls) {
      const res = await GET(getRequest(url));
      expect(status(res)).toBe(400);
      expect(await jsonBody(res)).toEqual({ error: "Invalid pagination cursor" });
    }
  });

  test("returns 500 when the DB throws", async () => {
    mock.module("@/lib/db/queries", () => ({
      listScrapeResults: async () => {
        throw new Error("DB unavailable");
      },
    }));
    const { GET } = await loadRoute();
    const res = await GET(getRequest("/api/scraper/results?source=projectjav"));
    expect(status(res)).toBe(500);
    const body = (await jsonBody(res)) as { error: string };
    expect(body.error).toBe("Failed to list scrape results");
  });
});
