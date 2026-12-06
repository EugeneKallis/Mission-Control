import { afterEach, describe, expect, mock, test } from "bun:test";

const originalFetch = globalThis.fetch;
const MAIN = "http://192.168.1.112:32400";
const REX = "http://192.168.1.198:32400";
const TOKEN = "source secret/+=";
const REX_TOKEN = "rex-shared-secret";
const ID = "rex-client-id";
const mainLibraries = { MediaContainer: { Directory: [{ key: "1", title: "Movies", type: "movie" }] } };
const rexLibraries = { MediaContainer: { Directory: [{ key: "1", title: "Movies", type: "movie" }] } };
const resources = [{ clientIdentifier: ID, owned: false, accessToken: REX_TOKEN, connections: [{ uri: "http://untrusted.invalid", accessToken: "wrong-connection-token" }] }];

function response(body: unknown, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
}

function setup(fetcher: (url: string, init?: RequestInit) => Promise<Response>) {
  const fetchMock = mock(fetcher);
  const logger = { info: mock(() => {}), warn: mock(() => {}), error: mock(() => {}), banner: mock(() => {}), summary: mock(() => {}) };
  const cfg = { plexUrl: MAIN, plexToken: TOKEN };
  return { fetchMock, logger, cfg };
}

function fixtureFetch(calls: Array<{ url: string; init?: RequestInit }>, postBody?: unknown) {
  return async (input: string, init?: RequestInit) => {
    const url = String(input); calls.push({ url, init });
    if (url === `${MAIN}/identity`) return response({ MediaContainer: { machineIdentifier: "main-id" } });
    if (url === `${REX}/identity`) return response({ MediaContainer: { machineIdentifier: ID } });
    if (url === "https://plex.tv/api/v2/resources?includeHttps=1") return response(resources);
    if (url === `${MAIN}/library/sections`) return response(mainLibraries);
    if (url === `${REX}/library/sections`) return response(rexLibraries);
    if (url === `${REX}/rex/import-watched`) return response(postBody ?? { watched: 2, inProgress: 1, rated: 1, alreadyHere: 4, notInRex: 3 });
    throw new Error("unexpected request");
  };
}

afterEach(() => { globalThis.fetch = originalFetch; });

describe("Rex watch-state import", () => {
  test("read-only preflight uses JSON shapes, distinct identities, and no POST", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const deps = setup(fixtureFetch(calls));
    const mod = await import(`./import-rex-watch-state.ts?test=${Math.random()}`);
    const result = await mod.runImport(deps.cfg, { fetch: deps.fetchMock, logger: deps.logger });
    expect(result).toEqual({ imported: false });
    expect(calls).toHaveLength(5);
    expect(calls.some((call) => (call.init?.method ?? "GET") === "POST")).toBe(false);
    expect(calls.map((call) => call.url)).toContain("https://plex.tv/api/v2/resources?includeHttps=1");
    expect(deps.logger.info.mock.calls.flat().join(" ")).toContain("does not predict import counts");
    for (const call of calls) if (call.url !== "https://plex.tv/api/v2/resources?includeHttps=1") expect(call.url).not.toContain(TOKEN);
    expect(JSON.stringify(calls.find((call) => call.url.includes("plex.tv"))?.init?.headers)).toContain(TOKEN);
    expect(JSON.stringify(calls.find((call) => call.url === `${REX}/library/sections`)?.init?.headers)).toContain(REX_TOKEN);
    expect(JSON.stringify(calls.find((call) => call.url === `${REX}/library/sections`)?.init?.headers)).not.toContain(TOKEN);
  });

  test("--run posts once with encoded source token only in the retained raw body scheme", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const deps = setup(fixtureFetch(calls));
    const mod = await import(`./import-rex-watch-state.ts?test=${Math.random()}`);
    const result = await mod.runImport(deps.cfg, { run: true, fetch: deps.fetchMock, logger: deps.logger });
    const post = calls.filter((call) => call.init?.method === "POST");
    expect(result).toEqual({ imported: true, counts: { watched: 2, inProgress: 1, rated: 1, alreadyHere: 4, notInRex: 3 } });
    expect(post).toHaveLength(1);
    expect(post[0].url).toBe(`${REX}/rex/import-watched`);
    expect(post[0].init?.headers).toMatchObject({ "X-Plex-Token": REX_TOKEN, "Content-Type": "application/x-www-form-urlencoded" });
    expect(post[0].init?.body).toBe(`${MAIN}/library/sections?X-Plex-Token=source+secret%2F%2B%3D`);
    expect(post[0].url).not.toContain(TOKEN);
    expect(post[0].url).not.toContain(REX_TOKEN);
    expect(deps.logger.info.mock.calls.flat().join(" ")).not.toContain(TOKEN);
    expect(deps.logger.info.mock.calls.flat().join(" ")).not.toContain(REX_TOKEN);
  });

  test("uses the matching device token, ignoring connections and URLs", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const deps = setup(fixtureFetch(calls));
    const mod = await import(`./import-rex-watch-state.ts?test=${Math.random()}`);
    await mod.runImport(deps.cfg, { run: true, fetch: deps.fetchMock, logger: deps.logger });
    expect(calls.find((call) => call.url === `${REX}/library/sections`)?.init?.headers).toMatchObject({ "X-Plex-Token": REX_TOKEN });
  });

  test("rejects malformed and ambiguous resources, identical identities/tokens, and missing library sections", async () => {
    const cases: Array<(url: string) => Response | undefined> = [
      (url) => url.includes("plex.tv") ? response({ MediaContainer: {} }) : undefined,
      (url) => url.includes("plex.tv") ? response([...resources, ...resources]) : undefined,
      (url) => url.includes("plex.tv") ? response([{ ...resources[0], owned: 0 }]) : undefined,
      (url) => url === `${MAIN}/identity` ? response({ MediaContainer: { machineIdentifier: ID } }) : undefined,
      (url) => url === `${REX}/library/sections` ? response({ MediaContainer: {} }) : undefined,
    ];
    const mod = await import(`./import-rex-watch-state.ts?test=${Math.random()}`);
    for (const override of cases) {
      const deps = setup(async (input, init) => override(String(input)) ?? fixtureFetch([])(String(input), init));
      await expect(mod.runImport(deps.cfg, { fetch: deps.fetchMock, logger: deps.logger })).rejects.toThrow();
    }
    const sameToken = setup(async (input, init) => {
      const url = String(input);
      if (url.includes("plex.tv")) return response([{ ...resources[0], accessToken: TOKEN }]);
      return fixtureFetch([])(url, init);
    });
    await expect(mod.runImport(sameToken.cfg, { fetch: sameToken.fetchMock, logger: sameToken.logger })).rejects.toThrow(/identical/i);
  });

  test("fails safely on upstream/read errors and never retries a POST", async () => {
    const upstream = setup(async (input) => String(input) === `${MAIN}/identity` ? response("not-json") : response("", 401));
    const mod = await import(`./import-rex-watch-state.ts?test=${Math.random()}`);
    await expect(mod.runImport(upstream.cfg, { fetch: upstream.fetchMock, logger: upstream.logger })).rejects.toThrow(/JSON/i);

    let posts = 0;
    const mutation = setup(async (input, init) => {
      const url = String(input);
      if (init?.method === "POST") { posts++; return new Response("broken", { status: 200 }); }
      return fixtureFetch([])(url, init);
    });
    await expect(mod.runImport(mutation.cfg, { run: true, fetch: mutation.fetchMock, logger: mutation.logger })).rejects.toThrow(/uncertain/i);
    expect(posts).toBe(1);
  });
});
