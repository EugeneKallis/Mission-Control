import { NextRequest, NextResponse } from "next/server";
import { ARR_INSTANCE_DEFINITIONS } from "@/lib/arr-config";
import { resolveConfig } from "@/lib/config";
import { arrBaseUrl, normalizeAudioLanguages, safeArrHref, type ArrLanguageRow } from "@/lib/arr-language";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };
const inFlight = new Map<string, Promise<unknown>>();
let activeRequests = 0;
const waiting: Array<() => void> = [];

async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (activeRequests >= 4) await new Promise<void>((resolve) => waiting.push(resolve));
  else activeRequests++;
  try { return await fn(); }
  finally {
    const next = waiting.shift();
    if (next) next();
    else activeRequests--;
  }
}

async function getJson<T>(base: string, key: string, path: string): Promise<T> {
  return limited(async () => {
    const url = new URL(`${base}/api/v3${path}`);
    const response = await fetch(url, {
      headers: { "X-Api-Key": key }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error("Arr request failed");
    return response.json() as Promise<T>;
  });
}

async function mapBounded<T, R>(values: T[], limit: number, fn: (value: T) => Promise<R>): Promise<R[]> {
  const result = new Array<R>(values.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor++;
      result[index] = await fn(values[index]);
    }
  }));
  return result;
}

function basename(path?: string): string { return path?.replaceAll("\\", "/").split("/").filter(Boolean).at(-1) ?? ""; }

async function load(slug: string) {
  const definition = ARR_INSTANCE_DEFINITIONS.find((item) => item.slug === slug)!;
  const config = await resolveConfig();
  const instance = config.arrInstances.find((item) => item.name === definition.name);
  if (!instance?.apiKey) throw Object.assign(new Error("This Arr instance is not configured"), { status: 503 });
  const base = arrBaseUrl(instance.url);
  const rows: ArrLanguageRow[] = [];
  const failures = new Map<number, string>();
  if (definition.type === "sonarr") {
    const series = await getJson<Array<{ id: number; title: string; titleSlug?: string }>>(base, instance.apiKey, "/series");
    await mapBounded(series, 3, async (show) => {
      try {
        const files = await getJson<Array<{ id: number; relativePath?: string; path?: string; mediaInfo?: { audioLanguages?: string } }>>(base, instance.apiKey, `/episodefile?seriesId=${show.id}`);
        if (!files.length) return;
        const episodes = await getJson<Array<{ id: number; title: string; seasonNumber: number; episodeNumber: number; episodeFileId?: number }>>(base, instance.apiKey, `/episode?seriesId=${show.id}`);
        const byId = new Map(files.map((file) => [file.id, file]));
        const matchedFileIds = new Set<number>();
        for (const episode of episodes) {
          if (!episode.episodeFileId) continue;
          const file = byId.get(episode.episodeFileId);
          if (!file) { failures.set(show.id, show.title); continue; }
          matchedFileIds.add(file.id);
          rows.push({ id: `${show.id}-${episode.id}`, title: `S${String(episode.seasonNumber).padStart(2, "0")}E${String(episode.episodeNumber).padStart(2, "0")} · ${episode.title}`, group: show.title, groupId: String(show.id), href: safeArrHref(base, `/series/${show.titleSlug || show.id}`), languages: normalizeAudioLanguages(file.mediaInfo?.audioLanguages), season: episode.seasonNumber, episode: episode.episodeNumber });
        }
        for (const file of files) if (!matchedFileIds.has(file.id)) {
          rows.push({ id: `${show.id}-file-${file.id}`, title: `Unmatched file · ${basename(file.relativePath || file.path) || file.id}`, group: show.title, groupId: String(show.id), href: safeArrHref(base, `/series/${show.titleSlug || show.id}`), languages: normalizeAudioLanguages(file.mediaInfo?.audioLanguages) });
        }
      } catch { failures.set(show.id, show.title); }
    });
  } else {
    const movies = await getJson<Array<{ id: number; title: string; titleSlug?: string; statistics?: { movieFileCount?: number }; movieFileId?: number; hasFile?: boolean; movieFile?: { id: number; mediaInfo?: { audioLanguages?: string } } }>>(base, instance.apiKey, "/movie");
    await mapBounded(movies, 3, async (movie) => {
      const movieFileCount = movie.statistics?.movieFileCount;
      if ((movie.hasFile === false && !(movieFileCount && movieFileCount > 0)) || (movieFileCount === 0 && movie.hasFile !== true)) return;
      try {
        const embedded = movieFileCount === 1 && movie.movieFile && (movie.movieFileId === undefined || movie.movieFileId === movie.movieFile.id) ? [movie.movieFile] : null;
        const files = embedded ?? await getJson<Array<{ id: number; mediaInfo?: { audioLanguages?: string } }>>(base, instance.apiKey, `/moviefile?movieId=${movie.id}`);
        for (const file of files) rows.push({ id: `${movie.id}-${file.id}`, title: movie.title, group: movie.title, href: safeArrHref(base, `/movie/${movie.titleSlug || movie.id}`), languages: normalizeAudioLanguages(file.mediaInfo?.audioLanguages) });
      } catch { failures.set(movie.id, movie.title); }
    });
  }
  rows.sort((a, b) => a.group.localeCompare(b.group) || (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0) || a.id.localeCompare(b.id));
  return { instance: slug, type: definition.type, rows, failures: [...failures.values()], complete: failures.size === 0 };
}

export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("instance") ?? "";
  const definition = ARR_INSTANCE_DEFINITIONS.find((item) => item.slug === slug);
  if (!definition) return NextResponse.json({ error: "Unknown Arr instance" }, { status: 400, headers: noStore });
  try {
    let pending = inFlight.get(slug);
    if (!pending) {
      pending = load(slug);
      inFlight.set(slug, pending);
      void pending.finally(() => inFlight.delete(slug)).catch(() => {});
    }
    return NextResponse.json(await pending, { headers: noStore });
  } catch (error) {
    const status = error instanceof Error && "status" in error ? Number(error.status) : 502;
    return NextResponse.json({ error: status === 503 ? "This Arr instance is not configured" : "Failed to load Arr language data" }, { status, headers: noStore });
  }
}
