import { afterEach, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";

const originalFetch = globalThis.fetch;
const instances = [{ name: "Sonarr", type: "sonarr", url: "https://arr.test/sonarr", apiKey: "key" }, { name: "Radarr", type: "radarr", url: "http://radarr.test/radarr", apiKey: "key" }];
mock.module("@/lib/config", () => ({ resolveConfig: async () => ({ arrInstances: instances }) }));
const { GET } = await import("./route");
afterEach(() => { globalThis.fetch = originalFetch; });

describe("GET /api/arr-language", () => {
  test("joins Sonarr episodes to episode files and uses audio metadata only", async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/series")) return Response.json([{ id: 2, title: "Show", titleSlug: "show" }]);
      if (url.includes("/episode?")) return Response.json([{ id: 8, title: "Pilot", seasonNumber: 1, episodeNumber: 1, episodeFileId: 9 }, { id: 10, title: "Shared", seasonNumber: 1, episodeNumber: 2, episodeFileId: 11 }]);
      return Response.json([{ id: 9, mediaInfo: { audioLanguages: "eng, jpn" }, releaseTitle: "not-language" }, { id: 11, mediaInfo: {}, subtitles: ["fra"] }, { id: 12, relativePath: "orphan.mkv", mediaInfo: { audioLanguages: "deu" } }]);
    }) as unknown as typeof fetch;
    const response = await GET(new NextRequest("http://local/api/arr-language?instance=sonarr"));
    const body = await response.json();
    expect(body.complete).toBe(true);
    expect(body.rows.map((row: { languages: string[] }) => row.languages)).toEqual([["German"], ["English", "Japanese"], ["Unknown"]]);
    expect(body.rows.find((row: { title: string }) => row.title.includes("Unmatched file"))).toBeDefined();
    expect(body.rows[0].href).toBe("https://arr.test/sonarr/series/show");
  });

  test("keeps successful Radarr file results and marks failures incomplete", async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/movie")) return Response.json([
        { id: 1, title: "A", titleSlug: "a", statistics: { movieFileCount: 1 }, movieFileId: 4, movieFile: { id: 4, mediaInfo: { audioLanguages: "eng/spa" } } },
        { id: 2, title: "B", titleSlug: "b", hasFile: true, statistics: { movieFileCount: 1 } },
        { id: 3, title: "No file", hasFile: false, statistics: { movieFileCount: 0 } },
      ]);
      if (url.includes("movieId=2")) return new Response("", { status: 500 });
      if (url.includes("movieId=3")) throw new Error("should skip movie without file");
      return Response.json([{ id: 4, mediaInfo: { audioLanguages: "fra" } }, { id: 5, mediaInfo: { audioLanguages: "eng" } }]);
    }) as unknown as typeof fetch;
    const response = await GET(new NextRequest("http://local/api/arr-language?instance=radarr"));
    const body = await response.json();
    expect(body.complete).toBe(false);
    expect(body.failures).toEqual(["B"]);
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0].languages).toEqual(["English", "Spanish"]);
  });

  test("falls back to per-movie reads when Radarr statistics are missing or contradictory", async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/movie")) return Response.json([
        { id: 4, title: "Missing stats", hasFile: true },
        { id: 5, title: "Zero stats", hasFile: true, statistics: { movieFileCount: 0 } },
      ]);
      if (url.includes("movieId=4")) return Response.json([{ id: 40, mediaInfo: { audioLanguages: "deu" } }]);
      if (url.includes("movieId=5")) return Response.json([{ id: 50, mediaInfo: { audioLanguages: "jpn" } }]);
      throw new Error(`unexpected request: ${url}`);
    }) as unknown as typeof fetch;
    const response = await GET(new NextRequest("http://local/api/arr-language?instance=radarr"));
    const body = await response.json();
    expect(body.complete).toBe(true);
    expect(body.rows.map((row: { title: string; languages: string[] }) => [row.title, row.languages])).toEqual([
      ["Missing stats", ["German"]],
      ["Zero stats", ["Japanese"]],
    ]);
  });
});
