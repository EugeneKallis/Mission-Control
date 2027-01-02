import { randomUUID } from "node:crypto";
import { ARR_INSTANCE_DEFINITIONS } from "@/lib/arr-config";
import { arrBaseUrl, normalizeAudioLanguages, UNKNOWN_AUDIO } from "@/lib/arr-language";
import { resolveConfig } from "@/lib/config";

const GET_TIMEOUT_MS = 15_000;
const DELETE_TIMEOUT_MS = 20_000;
const PREVIEW_TTL_MS = 5 * 60_000;
const MAX_PREVIEWS = 100;

export class ArrLanguageHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ArrLanguageHttpError";
    this.status = status;
  }
}

export interface DeletionPreviewInput {
  instance: string;
  seriesId: number;
  languages: string[];
}

export interface DeletionEpisode {
  id: number;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
}

export interface DeletionPreviewFile {
  id: number;
  relativePath: string;
  episodes: DeletionEpisode[];
  languages: string[];
}

export interface DeletionSkippedFile {
  id: number;
  relativePath: string;
  reason: string;
}

export interface DeletionWarnings {
  permanentDeletion: boolean;
  deleteEmptyFolders: boolean;
  autoUnmonitorOnDelete: boolean;
}

export interface DeletionPreviewResponse {
  previewId: string;
  instance: string;
  series: { id: number; title: string };
  languages: string[];
  files: DeletionPreviewFile[];
  skipped: DeletionSkippedFile[];
  counts: { files: number; episodes: number };
  warnings: DeletionWarnings;
  expiresAt: string;
}

export type DeletionOutcomeStatus = "removed" | "failed" | "unknown";

export interface DeletionOutcome extends DeletionPreviewFile {
  status: DeletionOutcomeStatus;
}

export interface DeletionReport {
  previewId: string;
  instance: string;
  series: { id: number; title: string };
  requested: number;
  outcomes: DeletionOutcome[];
  counts: { removed: number; failed: number; unknown: number };
  readbackComplete: boolean;
}

interface DeletionSettingsSnapshot {
  recycleBin: string;
  deleteEmptyFolders: boolean;
  autoUnmonitorOnDelete: boolean;
}

interface FileIdentity {
  seriesId: number;
  relativePath: unknown;
  path: unknown;
  size: unknown;
  dateAdded: unknown;
}

interface StoredFile {
  id: number;
  relativePath: string;
  identity: FileIdentity;
  episodeIds: number[];
  episodes: DeletionEpisode[];
  languages: string[];
}

interface StoredPreview {
  previewId: string;
  instance: string;
  seriesId: number;
  seriesTitle: string;
  languages: string[];
  settings: DeletionSettingsSnapshot;
  files: StoredFile[];
  expiresAt: number;
}

interface RawEpisodeFile {
  id: number;
  seriesId?: unknown;
  relativePath?: unknown;
  path?: unknown;
  size?: unknown;
  dateAdded?: unknown;
  mediaInfo?: unknown;
}

interface RawEpisode {
  id: number;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  episodeFileId: number | null;
}

interface SonarrDeletionContext {
  series: { id: number; title: string };
  filesById: Map<number, RawEpisodeFile>;
  episodesByFile: Map<number, RawEpisode[]>;
  settings: DeletionSettingsSnapshot;
}

const previewStore = new Map<string, StoredPreview>();

export function clearDeletionPreviews(): void {
  previewStore.clear();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseJsonObjectBody(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) throw new ArrLanguageHttpError(400, "Invalid request body");
  return value;
}

export function parseDeletionPreviewInput(value: unknown): DeletionPreviewInput {
  const body = parseJsonObjectBody(value);
  const keys = Object.keys(body);
  if (keys.length !== 3 || !("instance" in body) || !("seriesId" in body) || !("languages" in body)) {
    throw new ArrLanguageHttpError(400, "Invalid request body");
  }
  if (typeof body.instance !== "string" || !body.instance || body.instance.trim() !== body.instance) {
    throw new ArrLanguageHttpError(400, "Invalid Arr instance");
  }
  if (!isPositiveSafeInt(body.seriesId)) {
    throw new ArrLanguageHttpError(400, "Invalid seriesId");
  }
  if (!Array.isArray(body.languages) || body.languages.length === 0) {
    throw new ArrLanguageHttpError(400, "Select at least one preferred language");
  }
  const seen = new Set<string>();
  const languages: string[] = [];
  for (const language of body.languages) {
    if (typeof language !== "string" || !language || language.trim() !== language) {
      throw new ArrLanguageHttpError(400, "Invalid language selection");
    }
    if (language === UNKNOWN_AUDIO) {
      throw new ArrLanguageHttpError(400, "Unknown audio cannot be selected for deletion");
    }
    if (seen.has(language)) {
      throw new ArrLanguageHttpError(400, "Duplicate language selection");
    }
    seen.add(language);
    languages.push(language);
  }
  return { instance: body.instance, seriesId: body.seriesId, languages };
}

export function parseDeletionConfirmInput(value: unknown): { previewId: string } {
  const body = parseJsonObjectBody(value);
  const keys = Object.keys(body);
  if (keys.length !== 1 || !("previewId" in body)) {
    throw new ArrLanguageHttpError(400, "Invalid request body");
  }
  if (typeof body.previewId !== "string" || !body.previewId || body.previewId.trim() !== body.previewId) {
    throw new ArrLanguageHttpError(400, "Invalid previewId");
  }
  return { previewId: body.previewId };
}

async function resolveSonarrInstance(slug: string) {
  const definition = ARR_INSTANCE_DEFINITIONS.find((item) => item.slug === slug);
  if (!definition) throw new ArrLanguageHttpError(400, "Unknown Arr instance");
  if (definition.type !== "sonarr") {
    throw new ArrLanguageHttpError(400, "File deletion is only supported for Sonarr instances");
  }
  const config = await resolveConfig();
  const instance = config.arrInstances.find((item) => item.name === definition.name);
  if (!instance || !instance.apiKey || !instance.apiKey.trim()) {
    throw new ArrLanguageHttpError(503, "This Arr instance is not configured");
  }
  let base: string;
  try {
    base = arrBaseUrl(instance.url);
  } catch {
    throw new ArrLanguageHttpError(502, "Failed to load Sonarr data");
  }
  return { definition, base, apiKey: instance.apiKey };
}

async function fetchSonarrJson(base: string, apiKey: string, path: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(new URL(`${base}/api/v3${path}`), {
      method: "GET",
      headers: { "X-Api-Key": apiKey, Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(GET_TIMEOUT_MS),
    });
  } catch {
    throw new ArrLanguageHttpError(502, "Failed to load Sonarr data");
  }
  if (!response.ok) throw new ArrLanguageHttpError(502, "Failed to load Sonarr data");
  try {
    return await response.json();
  } catch {
    throw new ArrLanguageHttpError(502, "Failed to load Sonarr data");
  }
}

function parseMediaManagement(raw: unknown): DeletionSettingsSnapshot {
  if (!isPlainObject(raw)) throw new ArrLanguageHttpError(502, "Failed to load Sonarr data");
  const recycleBin = typeof raw.recycleBin === "string" ? raw.recycleBin : "";
  const deleteEmptyFolders = raw.deleteEmptyFolders === true;
  const autoUnmonitorSetting =
    raw.autoUnmonitorOnDelete !== undefined
      ? raw.autoUnmonitorOnDelete
      : raw.autoUnmonitorPreviouslyDownloadedEpisodes;
  return {
    recycleBin,
    deleteEmptyFolders,
    autoUnmonitorOnDelete: autoUnmonitorSetting === true,
  };
}

function mediaWarnings(settings: DeletionSettingsSnapshot): DeletionWarnings {
  return {
    permanentDeletion: settings.recycleBin.trim().length === 0,
    deleteEmptyFolders: settings.deleteEmptyFolders,
    autoUnmonitorOnDelete: settings.autoUnmonitorOnDelete,
  };
}

function sameSettings(a: DeletionSettingsSnapshot, b: DeletionSettingsSnapshot): boolean {
  return (
    a.recycleBin === b.recycleBin &&
    a.deleteEmptyFolders === b.deleteEmptyFolders &&
    a.autoUnmonitorOnDelete === b.autoUnmonitorOnDelete
  );
}

function audioLanguagesFor(file: RawEpisodeFile): string[] {
  const mediaInfo = isPlainObject(file.mediaInfo) ? file.mediaInfo : undefined;
  return normalizeAudioLanguages(mediaInfo?.audioLanguages);
}

function isEligible(languages: string[], selected: Set<string>): boolean {
  const known = languages.filter((language) => Boolean(language) && language !== UNKNOWN_AUDIO);
  if (known.length === 0) return false;
  return !languages.some((language) => selected.has(language));
}

function basename(path: string): string {
  return path.replaceAll("\\", "/").split("/").filter(Boolean).at(-1) ?? "";
}

function displayRelativePath(file: RawEpisodeFile, id: number): string {
  const rawRelativePath = typeof file.relativePath === "string" ? file.relativePath : "";
  const candidate =
    rawRelativePath ||
    (typeof file.path === "string" ? basename(file.path) : "");
  if (!candidate) return String(id);
  if (candidate.startsWith("/") || /^[A-Za-z]:[\\/]/.test(candidate)) {
    return basename(candidate) || String(id);
  }
  return candidate;
}

function buildIdentity(file: RawEpisodeFile, seriesId: number): FileIdentity {
  return {
    seriesId,
    relativePath: file.relativePath,
    path: file.path,
    size: file.size,
    dateAdded: file.dateAdded,
  };
}

function sameIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return (
    Object.is(a.seriesId, b.seriesId) &&
    Object.is(a.relativePath, b.relativePath) &&
    Object.is(a.path, b.path) &&
    Object.is(a.size, b.size) &&
    Object.is(a.dateAdded, b.dateAdded)
  );
}

function compareEpisodes(a: DeletionEpisode, b: DeletionEpisode): number {
  return (
    a.seasonNumber - b.seasonNumber ||
    a.episodeNumber - b.episodeNumber ||
    a.id - b.id
  );
}

function sameNumberSet(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort((x, y) => x - y);
  const sortedB = [...b].sort((x, y) => x - y);
  return sortedA.every((value, index) => value === sortedB[index]);
}

async function fetchDeletionContext(
  base: string,
  apiKey: string,
  seriesId: number,
): Promise<SonarrDeletionContext> {
  const seriesRaw = await fetchSonarrJson(base, apiKey, `/series/${seriesId}`);
  if (!isPlainObject(seriesRaw) || !isPositiveSafeInt(seriesRaw.id)) {
    throw new ArrLanguageHttpError(502, "Failed to load Sonarr data");
  }
  if (seriesRaw.id !== seriesId) {
    throw new ArrLanguageHttpError(409, "Series does not match the requested Sonarr series");
  }
  const seriesTitle = typeof seriesRaw.title === "string" ? seriesRaw.title : "";

  const [filesRaw, episodesRaw, mediaRaw] = await Promise.all([
    fetchSonarrJson(base, apiKey, `/episodefile?seriesId=${seriesId}`),
    fetchSonarrJson(base, apiKey, `/episode?seriesId=${seriesId}`),
    fetchSonarrJson(base, apiKey, "/config/mediamanagement"),
  ]);

  if (!Array.isArray(filesRaw) || !Array.isArray(episodesRaw)) {
    throw new ArrLanguageHttpError(502, "Failed to load Sonarr data");
  }

  const filesById = new Map<number, RawEpisodeFile>();
  for (const item of filesRaw) {
    if (!isPlainObject(item) || !isPositiveSafeInt(item.id)) {
      throw new ArrLanguageHttpError(502, "Failed to load Sonarr data");
    }
    if (item.seriesId !== undefined && item.seriesId !== seriesId) {
      throw new ArrLanguageHttpError(409, "File does not belong to the requested Sonarr series");
    }
    if (!filesById.has(item.id)) {
      filesById.set(item.id, {
        id: item.id,
        seriesId: item.seriesId,
        relativePath: item.relativePath,
        path: item.path,
        size: item.size,
        dateAdded: item.dateAdded,
        mediaInfo: item.mediaInfo,
      });
    }
  }

  const episodesByFile = new Map<number, RawEpisode[]>();
  for (const item of episodesRaw) {
    if (!isPlainObject(item) || !isPositiveSafeInt(item.id)) {
      throw new ArrLanguageHttpError(502, "Failed to load Sonarr data");
    }
    if (item.seriesId !== undefined && item.seriesId !== seriesId) {
      throw new ArrLanguageHttpError(409, "Episode does not belong to the requested Sonarr series");
    }
    let episodeFileId: number | null = null;
    if (item.episodeFileId !== undefined && item.episodeFileId !== null) {
      if (!isPositiveSafeInt(item.episodeFileId)) {
        throw new ArrLanguageHttpError(502, "Failed to load Sonarr data");
      }
      episodeFileId = item.episodeFileId;
    }
    const episode: RawEpisode = {
      id: item.id,
      seasonNumber:
        typeof item.seasonNumber === "number" && Number.isFinite(item.seasonNumber)
          ? item.seasonNumber
          : 0,
      episodeNumber:
        typeof item.episodeNumber === "number" && Number.isFinite(item.episodeNumber)
          ? item.episodeNumber
          : 0,
      title: typeof item.title === "string" ? item.title : "",
      episodeFileId,
    };
    if (episodeFileId !== null) {
      const attached = episodesByFile.get(episodeFileId);
      if (attached) attached.push(episode);
      else episodesByFile.set(episodeFileId, [episode]);
    }
  }

  const settings = parseMediaManagement(mediaRaw);
  return {
    series: { id: seriesId, title: seriesTitle },
    filesById,
    episodesByFile,
    settings,
  };
}

function pruneExpiredPreviews(now: number): void {
  for (const [key, value] of previewStore) {
    if (value.expiresAt <= now) previewStore.delete(key);
  }
}

function storePreview(entry: StoredPreview): void {
  const now = Date.now();
  pruneExpiredPreviews(now);
  while (previewStore.size >= MAX_PREVIEWS) {
    const oldest = previewStore.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    previewStore.delete(oldest);
  }
  previewStore.set(entry.previewId, entry);
}

function consumePreview(previewId: string): StoredPreview | null {
  const entry = previewStore.get(previewId);
  if (!entry) return null;
  previewStore.delete(previewId);
  if (entry.expiresAt <= Date.now()) return null;
  return entry;
}

export async function createDeletionPreview(
  input: DeletionPreviewInput,
): Promise<DeletionPreviewResponse> {
  const { base, apiKey } = await resolveSonarrInstance(input.instance);
  const context = await fetchDeletionContext(base, apiKey, input.seriesId);
  const selected = new Set(input.languages);
  const previewId = randomUUID();
  const expiresAt = Date.now() + PREVIEW_TTL_MS;
  const files: DeletionPreviewFile[] = [];
  const skipped: DeletionSkippedFile[] = [];
  const storedFiles: StoredFile[] = [];
  let episodeCount = 0;

  for (const [id, rawFile] of context.filesById) {
    const languages = audioLanguagesFor(rawFile);
    if (!isEligible(languages, selected)) continue;
    const episodes = [...(context.episodesByFile.get(id) ?? [])]
      .map((episode) => ({
        id: episode.id,
        seasonNumber: episode.seasonNumber,
        episodeNumber: episode.episodeNumber,
        title: episode.title,
      }))
      .sort(compareEpisodes);
    const relativePath = displayRelativePath(rawFile, id);
    if (episodes.length === 0) {
      skipped.push({ id, relativePath, reason: "No attached episodes" });
      continue;
    }
    files.push({ id, relativePath, episodes, languages });
    storedFiles.push({
      id,
      relativePath,
      identity: buildIdentity(rawFile, input.seriesId),
      episodeIds: episodes.map((episode) => episode.id),
      episodes,
      languages,
    });
    episodeCount += episodes.length;
  }

  storePreview({
    previewId,
    instance: input.instance,
    seriesId: input.seriesId,
    seriesTitle: context.series.title,
    languages: [...input.languages],
    settings: context.settings,
    files: storedFiles,
    expiresAt,
  });

  return {
    previewId,
    instance: input.instance,
    series: context.series,
    languages: [...input.languages],
    files,
    skipped,
    counts: { files: files.length, episodes: episodeCount },
    warnings: mediaWarnings(context.settings),
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

export async function confirmDeletionPreview(previewId: string): Promise<DeletionReport> {
  // Consume the single-use token synchronously before any await or upstream call.
  const stored = consumePreview(previewId);
  if (!stored) {
    throw new ArrLanguageHttpError(409, "Preview is stale or expired");
  }
  if (stored.files.length === 0) {
    throw new ArrLanguageHttpError(409, "Preview contains no files to delete");
  }

  let base: string;
  let apiKey: string;
  let context: SonarrDeletionContext;
  try {
    const resolved = await resolveSonarrInstance(stored.instance);
    base = resolved.base;
    apiKey = resolved.apiKey;
    context = await fetchDeletionContext(base, apiKey, stored.seriesId);
  } catch {
    throw new ArrLanguageHttpError(409, "Preview is stale or expired");
  }

  if (!sameSettings(stored.settings, context.settings)) {
    throw new ArrLanguageHttpError(409, "Preview is stale or expired");
  }

  const selected = new Set(stored.languages);
  for (const file of stored.files) {
    const current = context.filesById.get(file.id);
    if (!current) throw new ArrLanguageHttpError(409, "Preview is stale or expired");
    if (!sameIdentity(file.identity, buildIdentity(current, stored.seriesId))) {
      throw new ArrLanguageHttpError(409, "Preview is stale or expired");
    }
    const currentEpisodeIds = (context.episodesByFile.get(file.id) ?? []).map((episode) => episode.id);
    if (!sameNumberSet(file.episodeIds, currentEpisodeIds)) {
      throw new ArrLanguageHttpError(409, "Preview is stale or expired");
    }
    const currentLanguages = audioLanguagesFor(current);
    if (!isEligible(currentLanguages, selected)) {
      throw new ArrLanguageHttpError(409, "Preview is stale or expired");
    }
  }

  type Attempt = "ok" | "http-failure" | "network-failure";
  const attempts: Array<{ file: StoredFile; attempt: Attempt }> = [];

  for (const file of stored.files) {
    let attempt: Attempt;
    try {
      const response = await fetch(new URL(`${base}/api/v3/episodefile/${file.id}`), {
        method: "DELETE",
        headers: { "X-Api-Key": apiKey },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(DELETE_TIMEOUT_MS),
      });
      attempt = response.ok ? "ok" : "http-failure";
    } catch {
      attempt = "network-failure";
    }
    attempts.push({ file, attempt });
  }

  let readbackIds: Set<number> | null = null;
  try {
    const response = await fetch(new URL(`${base}/api/v3/episodefile?seriesId=${stored.seriesId}`), {
      method: "GET",
      headers: { "X-Api-Key": apiKey, Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(GET_TIMEOUT_MS),
    });
    if (response.ok) {
      const raw = await response.json();
      if (
        Array.isArray(raw) &&
        raw.every((item) => isPlainObject(item) && isPositiveSafeInt(item.id))
      ) {
        readbackIds = new Set(raw.map((item) => (item as { id: number }).id));
      }
    }
  } catch {
    readbackIds = null;
  }

  const readbackComplete = readbackIds !== null;
  let removed = 0;
  let failed = 0;
  let unknown = 0;
  const outcomes: DeletionOutcome[] = attempts.map(({ file, attempt }) => {
    let status: DeletionOutcomeStatus;
    if (readbackComplete) {
      status = readbackIds!.has(file.id) ? "failed" : "removed";
    } else if (attempt === "http-failure") {
      status = "failed";
    } else {
      status = "unknown";
    }
    if (status === "removed") removed++;
    else if (status === "failed") failed++;
    else unknown++;
    return {
      id: file.id,
      relativePath: file.relativePath,
      episodes: file.episodes,
      languages: file.languages,
      status,
    };
  });

  return {
    previewId,
    instance: stored.instance,
    series: { id: stored.seriesId, title: stored.seriesTitle },
    requested: stored.files.length,
    outcomes,
    counts: { removed, failed, unknown },
    readbackComplete,
  };
}
