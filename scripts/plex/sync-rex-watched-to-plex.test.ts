import { describe, expect, test } from "bun:test";

const MAIN = "http://192.168.1.112:32400";
const REX = "http://192.168.1.198:32400";
const MAIN_TOKEN = "main-secret";
const REX_TOKEN = "rex-secret";
const MOVIE = "plex://movie/abc";

function json(value: unknown) { return new Response(JSON.stringify(value)); }
function container(metadata: unknown[], totalSize = metadata.length, offset = 0, omitMetadata = false) {
  return { MediaContainer: { ...(omitMetadata ? {} : { Metadata: metadata }), size: metadata.length, totalSize, offset } };
}
function item(ratingKey: string, type: string, guid = MOVIE, extra: Record<string, unknown> = {}) {
  const row = { ratingKey, type, guid, title: "Film", viewCount: 1, ...extra };
  if (Object.hasOwn(extra, "viewCount") && extra.viewCount === undefined) delete (row as any).viewCount;
  return row;
}
function harness(options: { rex?: unknown[]; main?: unknown[]; watched?: Set<string>; pageSize?: number; ignoreGuid?: boolean } = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const rexItems = options.rex ?? [item("10", "movie")];
  const mainItems = options.main ?? [item("20", "movie", MOVIE, { viewCount: 0 })];
  const fetcher = async (input: string, init?: RequestInit) => {
    const url = String(input); calls.push({ url, init });
    const parsed = new URL(url);
    if (url === `${REX}/identity`) return json({ MediaContainer: { machineIdentifier: "rex-id" } });
    if (url === `${MAIN}/identity`) return json({ MediaContainer: { machineIdentifier: "main-id" } });
    if (url.startsWith("https://plex.tv/api/v2/resources")) return json([{ clientIdentifier: "rex-id", owned: false, accessToken: REX_TOKEN }]);
    if (parsed.origin === REX && parsed.pathname === "/library/sections") return json({ MediaContainer: { Directory: [{ key: "1", type: "movie" }, { key: "2", type: "show" }] } });
    if (parsed.origin === MAIN && parsed.pathname === "/library/all") {
      const guid = parsed.searchParams.get("guid");
      const requestedType = parsed.searchParams.get("type") === "1" ? "movie" : "episode";
      const filtered = mainItems.filter((x: any) => (options.ignoreGuid || x.guid === guid) && x.type === requestedType);
      const rows = filtered.map((x: any) => options.watched?.has(x.ratingKey) ? { ...x, viewCount: 1 } : x);
      return json(container(rows, rows.length));
    }
    if (parsed.origin === REX && parsed.pathname.includes("/all")) {
      const start = Number(parsed.searchParams.get("X-Plex-Container-Start") ?? 0);
      const kind = parsed.searchParams.get("type");
      const all = rexItems.filter((x: any) => kind === "1" ? x.type === "movie" : x.type === "episode");
      const size = options.pageSize ?? 20;
      if (options.pageSize === undefined && size !== 20) throw new Error("pagination size regression");
      return json(container(all.slice(start, start + size), all.length, start));
    }
    if (parsed.origin === MAIN && parsed.pathname === "/:/scrobble") return json({ ok: true });
    throw new Error(`Unexpected request ${parsed.pathname}`);
  };
  const logger = { info: (..._args: unknown[]) => {}, warn: (..._args: unknown[]) => {}, error: (..._args: unknown[]) => {}, banner: (..._args: unknown[]) => {} };
  return { calls, fetcher, logger, config: { plexUrl: MAIN, plexToken: MAIN_TOKEN } };
}

describe("sync finished Rex watches to main Plex", () => {
  test("dry-run enumerates and previews exact movie candidates without watched-state requests", async () => {
    const h = harness();
    const mod = await import(`./sync-rex-watched-to-plex.ts?t=${Math.random()}`);
    const result = await mod.syncRexWatchedToPlex(h.config, { fetch: h.fetcher as typeof fetch, logger: h.logger });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({ guid: MOVIE, ratingKey: "20" });
    expect(h.calls.some((x) => new URL(x.url).pathname === "/:/scrobble")).toBe(false);
    expect(h.calls.some((x) => new URL(x.url).pathname === "/library/metadata/20")).toBe(false);
    expect(h.calls.every((x) => !x.url.includes(MAIN_TOKEN))).toBe(true);
    expect(JSON.stringify(h.calls.find((x) => x.url.includes("plex.tv"))?.init?.headers)).toContain(MAIN_TOKEN);
  });

  test("accepts only exact type and GUID, skips watched duplicate copies, and chooses one stable key", async () => {
    const h = harness({
      rex: [item("10", "movie"), item("11", "movie", "plex://movie/second")],
      main: [item("30", "movie", MOVIE), item("20", "movie", MOVIE), item("40", "episode", MOVIE)],
      watched: new Set(["30"]),
    });
    const mod = await import(`./sync-rex-watched-to-plex.ts?t=${Math.random()}`);
    const result = await mod.syncRexWatchedToPlex(h.config, { fetch: h.fetcher as typeof fetch, logger: h.logger });
    expect(result.candidates).toHaveLength(0);
    expect(result.skippedAlreadyWatched).toBe(1);
  });

  test("paginates source sections and main exact matches with complete totals", async () => {
    const rex = Array.from({ length: 41 }, (_, i) => item(String(i + 1), "movie", `plex://movie/${i}`));
    const target = item("102", "movie", MOVIE);
    rex[100] = target;
    const h = harness({ rex, main: [item("25", "movie", MOVIE, { viewCount: 0 })] });
    const mod = await import(`./sync-rex-watched-to-plex.ts?t=${Math.random()}`);
    await mod.syncRexWatchedToPlex(h.config, { fetch: h.fetcher as typeof fetch, logger: h.logger });
    const pages = h.calls.filter((x) => new URL(x.url).pathname === "/library/sections/1/all");
    expect(pages).toHaveLength(3);
    expect(pages.every((x) => new URL(x.url).searchParams.get("X-Plex-Container-Size") === "20")).toBe(true);
    expect(pages.map((x) => new URL(x.url).searchParams.get("X-Plex-Container-Start"))).toEqual(["0", "20", "40"]);
    expect(h.calls.some((x) => new URL(x.url).searchParams.get("guid") === MOVIE)).toBe(true);
  });

  test("accepts an empty exact GUID response without Metadata", async () => {
    const h = harness();
    const original = h.fetcher;
    h.fetcher = async (url, init) => {
      const parsed = new URL(String(url));
      if (parsed.origin === MAIN && parsed.pathname === "/library/all") return json(container([], 0, Number(parsed.searchParams.get("X-Plex-Container-Start") ?? 0), true));
      return original(url, init);
    };
    const mod = await import(`./sync-rex-watched-to-plex.ts?t=${Math.random()}`);
    const result = await mod.syncRexWatchedToPlex(h.config, { fetch: h.fetcher as typeof fetch, logger: h.logger });
    expect(result.candidates).toHaveLength(0);
  });

  test("treats missing viewCount as zero on main and Rex, but rejects supplied nonnumeric values", async () => {
    const rex = [{ ratingKey: "10", type: "movie", guid: MOVIE, title: "Film", viewCount: 1 }];
    const main = [{ ratingKey: "20", type: "movie", guid: MOVIE, title: "Film" }];
    const h = harness({ rex, main });
    const baseFetch = h.fetcher;
    h.fetcher = async (url, init) => {
      const parsed = new URL(String(url));
      if (parsed.origin === REX && parsed.pathname.includes("/all")) return json(container([rex[0]], 1, Number(parsed.searchParams.get("X-Plex-Container-Start") ?? 0)));
      return baseFetch(url, init);
    };
    const mod = await import(`./sync-rex-watched-to-plex.ts?t=${Math.random()}`);
    const result = await mod.syncRexWatchedToPlex(h.config, { fetch: h.fetcher as typeof fetch, logger: h.logger });
    expect(result.candidates).toHaveLength(1);
    const invalid = harness({ rex: [item("10", "movie", MOVIE, { viewCount: "bad" })] });
    const invalidResult = await mod.syncRexWatchedToPlex(invalid.config, { fetch: invalid.fetcher as typeof fetch, logger: invalid.logger });
    expect(invalidResult.candidates).toHaveLength(0);
  });

  test("live mode rechecks and writes once, then verifies exact item", async () => {
    const h = harness();
    let scrobbles = 0;
    const original = h.fetcher;
    h.fetcher = async (url, init) => {
      h.calls.push({ url: String(url), init });
      if (String(url).includes("/:/scrobble")) { scrobbles++; return json({ ok: true }); }
      if (String(url).includes("/library/all")) {
        const parsed = new URL(String(url));
        const guid = parsed.searchParams.get("guid");
        return json(container([item("20", "movie", guid!, { viewCount: scrobbles ? 1 : 0 })]));
      }
      return original(url, init);
    };
    const mod = await import(`./sync-rex-watched-to-plex.ts?t=${Math.random()}`);
    const result = await mod.syncRexWatchedToPlex(h.config, { run: true, fetch: h.fetcher as typeof fetch, logger: h.logger });
    expect(scrobbles).toBe(1);
    expect(result.completed).toBe(1);
    const write = h.calls.find((x) => new URL(x.url).pathname === "/:/scrobble")!;
    expect(new URL(write.url).searchParams.get("key")).toBe("20");
    expect(new URL(write.url).searchParams.get("identifier")).toBe("com.plexapp.plugins.library");
    expect(write.init?.method).toBe("GET");
  });

  test("aborts malformed pagination and ignored exact-match filters before mutation", async () => {
    const incomplete = harness();
    const original = incomplete.fetcher;
    incomplete.fetcher = async (url, init) => {
      if (String(url).includes("/library/sections/1/all")) return json(container([item("10", "movie")], 2));
      return original(url, init);
    };
    const mod = await import(`./sync-rex-watched-to-plex.ts?t=${Math.random()}`);
    await expect(mod.syncRexWatchedToPlex(incomplete.config, { run: true, fetch: incomplete.fetcher as typeof fetch, logger: incomplete.logger })).rejects.toThrow(/pagination|complete/i);
    expect(incomplete.calls.some((x) => new URL(x.url).pathname === "/:/scrobble")).toBe(false);

    const mismatched = harness({ main: [item("20", "movie", "plex://movie/wrong")], ignoreGuid: true });
    const wrongFetch = async (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      if (parsed.origin === MAIN && parsed.pathname === "/library/all") return json(container([item("20", "movie", "plex://movie/wrong")]));
      return mismatched.fetcher(url, init);
    };
    await expect(mod.syncRexWatchedToPlex(mismatched.config, { run: true, fetch: wrongFetch as typeof fetch, logger: mismatched.logger })).rejects.toThrow(/exact|match/i);
  });
});
