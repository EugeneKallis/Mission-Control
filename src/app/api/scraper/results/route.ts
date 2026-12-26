/**
 * GET /api/scraper/results?source=
 * Returns the visible (not hidden) scrape results for the given source, oldest
 * first, in pages of at most 20.
 *
 * Resume with the previous response's `nextCursor` as `cursorCreatedAt` +
 * `cursorId` (both required together) to fetch rows strictly newer than that
 * cursor row; `nextCursor: null` marks the terminal page. A partial or
 * malformed cursor is a 400. Mirrors the Go APIScraperResults handler.
 */

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { listScrapeResults } from "@/lib/db/queries";
import { isBrokenFlagFresh, selectScraperPreviews } from "@/lib/scraper-image-health";

const PAGE_SIZE = 20;

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const source = searchParams.get("source") ?? "projectjav";
  const cursorCreatedAt = searchParams.get("cursorCreatedAt");
  const cursorId = searchParams.get("cursorId");
  const brokenOnly = searchParams.get("brokenOnly") === "1";
  const hasCursorCreatedAt = cursorCreatedAt !== null;
  const hasCursorId = cursorId !== null;

  if (hasCursorCreatedAt !== hasCursorId) {
    return NextResponse.json({ error: "Invalid pagination cursor" }, { status: 400 });
  }

  let after: { createdAt: Date; id: number } | undefined;
  if (hasCursorCreatedAt && hasCursorId) {
    const createdAt = new Date(cursorCreatedAt);
    const id = Number(cursorId);
    if (
      Number.isNaN(createdAt.getTime()) ||
      !/^[1-9]\d*$/.test(cursorId) ||
      !Number.isSafeInteger(id) ||
      id <= 0
    ) {
      return NextResponse.json({ error: "Invalid pagination cursor" }, { status: 400 });
    }
    after = { createdAt, id };
  }

  try {
    const [initialRows, groupedCounts, stateRow] = await Promise.all([
      listScrapeResults(source, { limit: brokenOnly ? 500 : PAGE_SIZE + 1, after }),
      db.scrapeResult.groupBy({
        by: ["source"],
        where: { isHidden: false },
        _count: { _all: true },
      }),
      brokenOnly ? db.setting.findUnique({ where: { key: "scraper_image_health:v1" } }) : Promise.resolve(null),
    ]);
    let rows = initialRows;
    let flags: Record<string, { checkedAt: number; broken: boolean; imageUrl?: string }> = {};
    if (brokenOnly) {
      try { flags = JSON.parse(stateRow?.value ?? "{}").flags ?? {}; } catch { flags = {}; }
      const now = Date.now();
      const matches = (r: (typeof rows)[number]) => flags[`${source}:${r.id}`]?.broken && flags[`${source}:${r.id}`]?.imageUrl === r.imageUrl && isBrokenFlagFresh(flags[`${source}:${r.id}`]?.checkedAt, now);
      let candidate = rows.filter(matches);
      let scanAfter = rows.at(-1);
      while (candidate.length < PAGE_SIZE + 1 && rows.length === 500 && scanAfter) {
        rows = await listScrapeResults(source, { limit: 500, after: { createdAt: scanAfter.createdAt, id: scanAfter.id } });
        scanAfter = rows.at(-1);
        candidate = candidate.concat(rows.filter(matches));
      }
      rows = candidate;
    }
    const emittedRows = rows.slice(0, PAGE_SIZE);
    const results = emittedRows.map((r) => {
      const tags = r.tags ? r.tags.split(",").filter(Boolean) : [];
      const images = r.source === "pornrips" ? selectScraperPreviews("pornrips", r.imageUrl) : [];
      const projectjavPreview = r.source === "projectjav" ? selectScraperPreviews("projectjav", r.imageUrl)[0] ?? null : null;
      const mainImage = r.source === "pornrips" ? images[0] ?? null : projectjavPreview;
      return {
        id: r.id,
        source: r.source,
        title: r.title,
        image: mainImage,
        images,
        magnet: r.magnetLink,
        torrent: r.torrentLink,
        tags,
        is_downloaded: r.isDownloaded,
        is_hidden: r.isHidden,
        created_at: r.createdAt,
      };
    });
    const counts = Object.fromEntries(
      groupedCounts.map((row) => [row.source, row._count._all]),
    );
    const lastRow = emittedRows[PAGE_SIZE - 1];
    const nextCursor =
      rows.length > PAGE_SIZE && lastRow
        ? { createdAt: lastRow.createdAt.toISOString(), id: lastRow.id }
        : null;
    return NextResponse.json({ results, counts, nextCursor });
  } catch (err) {
    console.error("Failed to list scrape results:", err);
    return NextResponse.json({ error: "Failed to list scrape results" }, { status: 500 });
  }
}
