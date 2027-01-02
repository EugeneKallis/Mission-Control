import { afterEach, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";

const originalFetch = globalThis.fetch;
const HOST = "192.168.1.110:3000";
const ORIGIN = `http://${HOST}`;

const instances = [
  { name: "Sonarr", type: "sonarr", url: "https://arr.test", apiKey: "key" },
  { name: "Sonarr4K", type: "sonarr", url: "https://arr4k.test", apiKey: "" },
  { name: "Radarr", type: "radarr", url: "http://radarr.test/radarr", apiKey: "key" },
];
mock.module("@/lib/config", () => ({ resolveConfig: async () => ({ arrInstances: instances }) }));

const { POST: previewPOST } = await import("./preview/route");
const { POST: confirmPOST } = await import("./confirm/route");
const { clearDeletionPreviews } = await import("@/lib/arr-language-deletion");

interface RawFile {
  id: number;
  seriesId?: number;
  relativePath: string;
  path: string;
  size: number;
  dateAdded: string;
  mediaInfo: { audioLanguages?: string };
}
interface RawEpisode {
  id: number;
  seriesId?: number;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  episodeFileId?: number;
}
interface State {
  files: RawFile[];
  episodes: RawEpisode[];
  media: { recycleBin: string; deleteEmptyFolders: boolean; autoUnmonitorPreviouslyDownloadedEpisodes: boolean };
}
interface DeleteBehavior {
  deleteFile?: (id: number, state: State) => Response | "throw" | "ok";
  readback?: (state: State) => Response | "throw";
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearDeletionPreviews();
});

function nextRequest(path: string, body: unknown, headers: Record<string, string> = {}): NextRequest {
  const init = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    duplex: "half",
  } as unknown as ConstructorParameters<typeof NextRequest>[1];
  const request = new NextRequest(`${ORIGIN}/api/arr-language/deletions/${path}`, init);
  for (const [name, value] of Object.entries({
    host: HOST,
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    ...headers,
  })) request.headers.set(name, value);
  if (headers.origin === "") request.headers.delete("origin");
  return request;
}

function baseState(): State {
  return {
    files: [
      { id: 1, seriesId: 7, relativePath: "S01E01 - English.mkv", path: "/tv/Show/Season 1/S01E01 - English.mkv", size: 1000, dateAdded: "2026-01-01T00:00:00Z", mediaInfo: { audioLanguages: "eng/jpn" } },
      { id: 2, seriesId: 7, relativePath: "S01E02 - French.mkv", path: "/tv/Show/Season 1/S01E02 - French.mkv", size: 2000, dateAdded: "2026-01-02T00:00:00Z", mediaInfo: { audioLanguages: "fre/deu" } },
      { id: 3, seriesId: 7, relativePath: "S01E03 - Unknown.mkv", path: "/tv/Show/Season 1/S01E03 - Unknown.mkv", size: 3000, dateAdded: "2026-01-03T00:00:00Z", mediaInfo: { audioLanguages: "und" } },
      { id: 4, seriesId: 7, relativePath: "S01E04 - Mixed.mkv", path: "/tv/Show/Season 1/S01E04 - Mixed.mkv", size: 4000, dateAdded: "2026-01-04T00:00:00Z", mediaInfo: { audioLanguages: "spa/und" } },
      { id: 5, seriesId: 7, relativePath: "S01E05 - Shared.mkv", path: "/tv/Show/Season 1/S01E05 - Shared.mkv", size: 5000, dateAdded: "2026-01-05T00:00:00Z", mediaInfo: { audioLanguages: "fre" } },
      { id: 6, seriesId: 7, relativePath: "Orphan.mkv", path: "/tv/Show/Orphan.mkv", size: 6000, dateAdded: "2026-01-06T00:00:00Z", mediaInfo: { audioLanguages: "deu" } },
      { id: 7, seriesId: 7, relativePath: "S01E06 - Match.mkv", path: "/tv/Show/Season 1/S01E06 - Match.mkv", size: 7000, dateAdded: "2026-01-07T00:00:00Z", mediaInfo: { audioLanguages: "eng" } },
    ],
    episodes: [
      { id: 60, seriesId: 7, seasonNumber: 1, episodeNumber: 1, title: "English", episodeFileId: 1 },
      { id: 20, seriesId: 7, seasonNumber: 1, episodeNumber: 2, title: "French", episodeFileId: 2 },
      { id: 30, seriesId: 7, seasonNumber: 1, episodeNumber: 3, title: "Unknown", episodeFileId: 3 },
      { id: 40, seriesId: 7, seasonNumber: 1, episodeNumber: 4, title: "Mixed", episodeFileId: 4 },
      { id: 50, seriesId: 7, seasonNumber: 1, episodeNumber: 5, title: "Shared one", episodeFileId: 5 },
      { id: 51, seriesId: 7, seasonNumber: 1, episodeNumber: 6, title: "Shared two", episodeFileId: 5 },
      { id: 70, seriesId: 7, seasonNumber: 1, episodeNumber: 7, title: "Match", episodeFileId: 7 },
    ],
    media: { recycleBin: "", deleteEmptyFolders: true, autoUnmonitorPreviouslyDownloadedEpisodes: true },
  };
}

function installFeed(state: State, calls: string[], behavior: DeleteBehavior = {}) {
  let deleteAttempted = false;
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const key = `${method} ${url.pathname}${url.search}`;
    calls.push(key);
    if (url.pathname === "/api/v3/series/7") return Response.json({ id: 7, title: "Test Show" });
    if (url.pathname === "/api/v3/config/mediamanagement") return Response.json(state.media);
    if (url.pathname === "/api/v3/episode" && method === "GET") return Response.json(state.episodes);
    if (url.pathname === "/api/v3/episodefile" && method === "GET") {
      if (deleteAttempted && behavior.readback) {
        const result = behavior.readback(state);
        if (result === "throw") throw new Error("readback unavailable");
        return result;
      }
      return Response.json(state.files);
    }
    if (url.pathname.startsWith("/api/v3/episodefile/") && method === "DELETE") {
      deleteAttempted = true;
      const id = Number(url.pathname.split("/").at(-1));
      if (behavior.deleteFile) {
        const result = behavior.deleteFile(id, state);
        if (result === "throw") throw new Error("delete timeout");
        if (result === "ok") {
          state.files = state.files.filter((file) => file.id !== id);
          return new Response(null, { status: 200 });
        }
        return result;
      }
      state.files = state.files.filter((file) => file.id !== id);
      return new Response(null, { status: 200 });
    }
    throw new Error(`unexpected ${method} ${url}`);
  }) as unknown as typeof fetch;
}

async function getPreview(calls: string[], languages = ["English"]) {
  const response = await previewPOST(nextRequest("preview", { instance: "sonarr", seriesId: 7, languages }));
  return { response, body: await response.json() };
}

describe("Arr Language deletion validation", () => {
  test("rejects cross-origin, unapproved-host, and malformed preview requests before upstream calls", async () => {
    const calls: string[] = [];
    installFeed(baseState(), calls);
    const invalid = [
      nextRequest("preview", { instance: "sonarr", seriesId: 7, languages: ["English"] }, { origin: "http://evil.test" }),
      nextRequest("preview", { instance: "sonarr", seriesId: 7, languages: ["English"] }, { host: "evil.test:3000" }),
      nextRequest("preview", { instance: "sonarr", seriesId: 7, languages: ["English"] }, { "sec-fetch-site": "cross-site" }),
      nextRequest("preview", { instance: "sonarr", seriesId: 7, languages: ["English"] }, { origin: "" }),
    ];
    for (const request of invalid) {
      expect((await previewPOST(request)).status).toBe(403);
    }
    expect(calls).toEqual([]);

    const wrongType = new NextRequest(`${ORIGIN}/api/arr-language/deletions/preview`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({}),
    });
    wrongType.headers.set("host", HOST);
    wrongType.headers.set("origin", ORIGIN);
    expect((await previewPOST(wrongType)).status).toBe(400);
    const malformed = await previewPOST(nextRequest("preview", { instance: "sonarr", seriesId: 7, languages: ["English"], extra: true }));
    expect(malformed.status).toBe(400);
    expect((await confirmPOST(nextRequest("confirm", { previewId: "p", extra: true }))).status).toBe(400);
    expect((await confirmPOST(nextRequest("confirm", { previewId: "p" }, { origin: "http://evil.test" }))).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("allows only configured allowlisted Sonarr instances", async () => {
    const calls: string[] = [];
    installFeed(baseState(), calls);
    expect((await previewPOST(nextRequest("preview", { instance: "radarr", seriesId: 7, languages: ["English"] }))).status).toBe(400);
    expect((await previewPOST(nextRequest("preview", { instance: "unknown", seriesId: 7, languages: ["English"] }))).status).toBe(400);
    expect((await previewPOST(nextRequest("preview", { instance: "sonarr4k", seriesId: 7, languages: ["English"] }))).status).toBe(503);
    expect(calls).toEqual([]);
  });

  test("rejects out-of-scope file and episode records", async () => {
    const state = baseState();
    state.files[1]!.seriesId = 999;
    const calls: string[] = [];
    installFeed(state, calls);
    expect((await previewPOST(nextRequest("preview", { instance: "sonarr", seriesId: 7, languages: ["English"] }))).status).toBe(409);
    const state2 = baseState();
    state2.episodes[1]!.seriesId = 999;
    installFeed(state2, calls);
    expect((await previewPOST(nextRequest("preview", { instance: "sonarr", seriesId: 7, languages: ["English"] }))).status).toBe(409);
  });
});

describe("Arr Language deletion preview", () => {
  test("lists only eligible files, keeps shared files once, and excludes matching and unknown-only files", async () => {
    const state = baseState();
    const calls: string[] = [];
    installFeed(state, calls);
    const { response, body } = await getPreview(calls);
    expect(response.status).toBe(200);
    expect(body.instance).toBe("sonarr");
    expect(body.series).toEqual({ id: 7, title: "Test Show" });
    expect(body.languages).toEqual(["English"]);
    expect(body.files.map((file: { id: number }) => file.id)).toEqual([2, 4, 5]);
    expect(body.files[2].episodes.map((episode: { id: number }) => episode.id)).toEqual([50, 51]);
    expect(body.files.map((file: { id: number }) => file.id)).not.toContain(1);
    expect(body.files.map((file: { id: number }) => file.id)).not.toContain(3);
    expect(body.files.map((file: { id: number }) => file.id)).not.toContain(6);
    expect(body.files.map((file: { id: number }) => file.id)).not.toContain(7);
    expect(body.skipped).toEqual([{ id: 6, relativePath: "Orphan.mkv", reason: "No attached episodes" }]);
    expect(body.counts).toEqual({ files: 3, episodes: 4 });
    expect(body.warnings).toEqual({ permanentDeletion: true, deleteEmptyFolders: true, autoUnmonitorOnDelete: true });
    expect(JSON.stringify(body)).not.toContain("/tv/Show/");
    expect(calls.every((call) => call.startsWith("GET "))).toBe(true);
  });

  test("returns a preview with no files when nothing is eligible", async () => {
    const state = baseState();
    state.files = state.files.filter((file) => file.id === 1);
    const calls: string[] = [];
    installFeed(state, calls);
    const { response, body } = await getPreview(calls, ["English"]);
    expect(response.status).toBe(200);
    expect(body.files).toEqual([]);
    expect(body.counts).toEqual({ files: 0, episodes: 0 });
    const confirm = await confirmPOST(nextRequest("confirm", { previewId: body.previewId }));
    expect(confirm.status).toBe(409);
    expect(calls.some((call) => call.startsWith("DELETE "))).toBe(false);
  });
});

describe("Arr Language deletion confirmation", () => {
  test("deletes only the confirmed IDs sequentially and reports removed with no search or monitoring calls", async () => {
    const state = baseState();
    const calls: string[] = [];
    installFeed(state, calls);
    const { response: previewResponse, body: preview } = await getPreview(calls);
    expect(previewResponse.status).toBe(200);
    calls.length = 0;

    const confirm = await confirmPOST(nextRequest("confirm", { previewId: preview.previewId }));
    const report = await confirm.json();
    expect(confirm.status).toBe(200);
    expect(report.requested).toBe(3);
    expect(report.counts).toEqual({ removed: 3, failed: 0, unknown: 0 });
    expect(report.readbackComplete).toBe(true);
    expect(report.outcomes.map((outcome: { id: number; status: string }) => [outcome.id, outcome.status])).toEqual([
      [2, "removed"], [4, "removed"], [5, "removed"],
    ]);
    expect(calls.filter((call) => call.startsWith("DELETE "))).toEqual([
      "DELETE /api/v3/episodefile/2",
      "DELETE /api/v3/episodefile/4",
      "DELETE /api/v3/episodefile/5",
    ]);
    expect(calls.some((call) => /bulk|command|seasonPass|search/i.test(call))).toBe(false);

    const replay = await confirmPOST(nextRequest("confirm", { previewId: preview.previewId }));
    expect(replay.status).toBe(409);
    expect(calls.filter((call) => call.startsWith("DELETE "))).toHaveLength(3);
  });

  test("rejects a changed file identity, ineligible audio, changed episodes, removed file, or changed settings with no deletes", async () => {
    const mutations: Array<{ name: string; mutate: (state: State) => void }> = [
      { name: "identity", mutate: (state) => { state.files.find((file) => file.id === 2)!.size = 9999; } },
      { name: "audio", mutate: (state) => { state.files.find((file) => file.id === 2)!.mediaInfo.audioLanguages = "eng/fre"; } },
      { name: "unknown", mutate: (state) => { state.files.find((file) => file.id === 2)!.mediaInfo.audioLanguages = "und"; } },
      { name: "episodes", mutate: (state) => { state.episodes.push({ id: 52, seriesId: 7, seasonNumber: 1, episodeNumber: 7, title: "New", episodeFileId: 5 }); } },
      { name: "removed", mutate: (state) => { state.files = state.files.filter((file) => file.id !== 2); } },
      { name: "settings", mutate: (state) => { state.media.recycleBin = "/recycle"; } },
    ];
    for (const mutation of mutations) {
      const state = baseState();
      const calls: string[] = [];
      installFeed(state, calls);
      const { body: preview } = await getPreview(calls);
      mutation.mutate(state);
      calls.length = 0;
      const response = await confirmPOST(nextRequest("confirm", { previewId: preview.previewId }));
      expect(response.status, mutation.name).toBe(409);
      expect(calls.filter((call) => call.startsWith("DELETE ")), mutation.name).toEqual([]);
    }
  });

  test("ignores newly eligible files not present in the confirmed preview", async () => {
    const state = baseState();
    const calls: string[] = [];
    installFeed(state, calls);
    const { body: preview } = await getPreview(calls);
    state.files.push({ id: 8, seriesId: 7, relativePath: "S01E08 - New.mkv", path: "/tv/Show/Season 1/S01E08 - New.mkv", size: 8000, dateAdded: "2026-01-08T00:00:00Z", mediaInfo: { audioLanguages: "deu" } });
    state.episodes.push({ id: 80, seriesId: 7, seasonNumber: 1, episodeNumber: 8, title: "New", episodeFileId: 8 });
    calls.length = 0;
    const response = await confirmPOST(nextRequest("confirm", { previewId: preview.previewId }));
    const report = await response.json();
    expect(response.status).toBe(200);
    expect(report.outcomes.map((outcome: { id: number }) => outcome.id)).toEqual([2, 4, 5]);
    expect(calls.some((call) => call === "DELETE /api/v3/episodefile/8")).toBe(false);
  });

  test("reports partial HTTP failure and keeps processing other stored targets", async () => {
    const state = baseState();
    const calls: string[] = [];
    installFeed(state, calls, {
      deleteFile: (id, current) => {
        if (id === 4) return new Response(null, { status: 500 });
        current.files = current.files.filter((file) => file.id !== id);
        return "ok";
      },
    });
    const { body: preview } = await getPreview(calls);
    const response = await confirmPOST(nextRequest("confirm", { previewId: preview.previewId }));
    const report = await response.json();
    expect(response.status).toBe(200);
    expect(report.counts).toEqual({ removed: 2, failed: 1, unknown: 0 });
    expect(report.outcomes.map((outcome: { id: number; status: string }) => [outcome.id, outcome.status])).toEqual([
      [2, "removed"], [4, "failed"], [5, "removed"],
    ]);
  });

  test("reports unknown when delete/readback outcomes are ambiguous and still returns per-file attempts", async () => {
    const state = baseState();
    const calls: string[] = [];
    installFeed(state, calls, {
      deleteFile: (id, current) => {
        if (id === 2) {
          current.files = current.files.filter((file) => file.id !== id);
          return "ok";
        }
        if (id === 4) return new Response(null, { status: 500 });
        return "throw";
      },
      readback: () => "throw",
    });
    const { body: preview } = await getPreview(calls);
    const response = await confirmPOST(nextRequest("confirm", { previewId: preview.previewId }));
    const report = await response.json();
    expect(response.status).toBe(200);
    expect(report.readbackComplete).toBe(false);
    expect(report.counts).toEqual({ removed: 0, failed: 1, unknown: 2 });
    expect(report.outcomes.map((outcome: { id: number; status: string }) => [outcome.id, outcome.status])).toEqual([
      [2, "unknown"], [4, "failed"], [5, "unknown"],
    ]);
  });
});
