#!/usr/bin/env bun
/** Sync finished Rex movie/episode watches to matching main Plex items. */
import { resolveConfig } from "@/lib/config";
import { parseArgs } from "../_lib/cli";
import { banner } from "../_lib/log";
import { discoverRexAccess } from "./import-rex-watch-state";

const MAIN = "http://192.168.1.112:32400";
const REX = "http://192.168.1.198:32400";
const RESOURCES = "https://plex.tv/api/v2/resources?includeHttps=1";
const PAGE_SIZE = 20;
const TIMEOUT = 30_000;
type Obj = Record<string, unknown>;
type ItemType = "movie" | "episode";
type Item = { ratingKey: string; type: ItemType; guid: string; title: string; grandparentTitle?: string; parentIndex?: number; index?: number; viewCount: number; year?: number };
type Candidate = { guid: string; type: ItemType; ratingKey: string; title: string; context?: string };
type Logger = Pick<Console, "info" | "warn" | "error">;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (message: string): never => { throw new Error(message); };

async function json(fetcher: typeof fetch, url: string, token: string, headers: Record<string, string> = {}): Promise<unknown> {
  let response: Response;
  try { response = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT), headers: { Accept: "application/json", "X-Plex-Token": token, ...headers } }); }
  catch { return fail("Plex request failed or timed out; no mutation was attempted for this request"); }
  if (!response.ok || (response.status >= 300 && response.status < 400)) fail(`Plex request failed (HTTP ${response.status}); no mutation was attempted for this request`);
  try { return await response.json(); } catch { return fail("Plex returned invalid JSON; refusing to continue"); }
}

function metadata(value: unknown, label: string): Obj[] {
  if (!isObj(value) || !isObj(value.MediaContainer) || !Array.isArray(value.MediaContainer.Metadata)) fail(`${label} returned malformed metadata`);
  const rows = (value as Obj).MediaContainer as Obj;
  return (rows.Metadata as unknown[]).filter(isObj);
}

function parseItem(row: Obj, expected: ItemType): Item | undefined {
  if (row.type !== expected || typeof row.ratingKey !== "string" || !/^\d+$/.test(row.ratingKey) || !row.ratingKey ||
    typeof row.guid !== "string" || !new RegExp(`^plex://${expected}/[A-Za-z0-9._~-]+$`).test(row.guid) ||
    (row.viewCount !== undefined && (!Number.isInteger(row.viewCount) || (row.viewCount as number) < 0)) || row.trashed === true || row.deletedAt != null) return;
  if (typeof row.title !== "string" || !row.title.trim()) return;
  return { ratingKey: row.ratingKey, type: expected, guid: row.guid, title: row.title.trim(), viewCount: (row.viewCount ?? 0) as number,
    ...(typeof row.grandparentTitle === "string" ? { grandparentTitle: row.grandparentTitle } : {}),
    ...(Number.isInteger(row.parentIndex) ? { parentIndex: row.parentIndex as number } : {}), ...(Number.isInteger(row.index) ? { index: row.index as number } : {}),
    ...(Number.isInteger(row.year) ? { year: row.year as number } : {}) };
}

async function paged(fetcher: typeof fetch, url: URL, token: string, label: string, expected: ItemType): Promise<Obj[]> {
  const rows: Obj[] = []; let start = 0; let total: number | undefined;
  for (;;) {
    const pageUrl = new URL(url);
    pageUrl.searchParams.set("X-Plex-Container-Size", String(PAGE_SIZE));
    pageUrl.searchParams.set("X-Plex-Container-Start", String(start));
    const raw = await json(fetcher, pageUrl.toString(), token);
    if (!isObj(raw) || !isObj(raw.MediaContainer)) fail(`${label} returned malformed pagination metadata`);
    const mc = (raw as Obj).MediaContainer as Obj;
    const page = mc.Metadata === undefined && mc.totalSize === 0 && mc.size === 0 && mc.offset === start ? [] : metadata(raw, label);
    if (!Number.isInteger(mc.totalSize) || (mc.totalSize as number) < 0 || !Number.isInteger(mc.size) || mc.size !== page.length || !Number.isInteger(mc.offset) || mc.offset !== start || page.length > PAGE_SIZE || (page.length === 0 && start < (mc.totalSize as number))) fail(`${label} pagination is incomplete or inconsistent`);
    if (total === undefined) total = mc.totalSize as number; else if (total !== mc.totalSize) fail(`${label} total changed during pagination`);
    rows.push(...page); start += page.length;
    if (start === total) return rows;
    if (start > total || page.length === 0) fail(`${label} pagination is incomplete`);
  }
}

function typeId(type: ItemType) { return type === "movie" ? "1" : "4"; }
function candidateTitle(item: Item): string {
  if (item.type === "movie") return `${item.title}${item.year ? ` (${item.year})` : ""}`;
  const episode = item.parentIndex && item.index ? ` S${String(item.parentIndex).padStart(2, "0")}E${String(item.index).padStart(2, "0")}` : "";
  return `${item.grandparentTitle ?? "?"}${episode} — ${item.title}`;
}

async function rexItems(fetcher: typeof fetch, token: string): Promise<Item[]> {
  const sections = await json(fetcher, `${REX}/library/sections`, token);
  if (!isObj(sections) || !isObj(sections.MediaContainer) || !Array.isArray(sections.MediaContainer.Directory)) fail("Rex library sections response is malformed");
  const output: Item[] = [];
  for (const section of ((sections as Obj).MediaContainer as Obj).Directory as unknown[]) {
    if (!isObj(section)) continue;
    if (typeof section.key !== "string" || !/^\d+$/.test(section.key) || !["movie", "show"].includes(String(section.type))) continue;
    const type: ItemType = section.type === "movie" ? "movie" : "episode";
    const url = new URL(`/library/sections/${section.key}/all`, REX); url.searchParams.set("type", typeId(type));
    const rows = await paged(fetcher, url, token, "Rex section", type);
    for (const row of rows) { const item = parseItem(row, type); if (item && item.viewCount > 0) output.push(item); }
  }
  const unique = new Map<string, Item>();
  for (const item of output) unique.set(`${item.type}\0${item.guid}`, item);
  return [...unique.values()];
}

async function exactMain(fetcher: typeof fetch, token: string, source: Item): Promise<Item[]> {
  const url = new URL("/library/all", MAIN); url.searchParams.set("type", typeId(source.type)); url.searchParams.set("guid", source.guid);
  const rows = await paged(fetcher, url, token, "Main exact GUID query", source.type);
  const found: Item[] = [];
  for (const row of rows) {
    if (row.type !== source.type || typeof row.guid !== "string" || row.guid !== source.guid) fail("Main Plex returned a nonmatching row for an exact GUID query; refusing to sync");
    const parsed = parseItem(row, source.type);
    if (!parsed) fail("Main Plex exact GUID result has malformed identity or metadata; refusing to sync");
    found.push(parsed!);
  }
  return found;
}

export async function syncRexWatchedToPlex(config: { plexUrl: string; plexToken: string }, options: { run?: boolean; title?: string; maxUpdates?: number; fetch?: typeof fetch; logger?: Logger } = {}) {
  const fetcher = options.fetch ?? fetch; const logger = options.logger ?? console;
  if (!config.plexToken) fail("Plex token is not configured");
  let configured: URL; try { configured = new URL(config.plexUrl); } catch { return fail("Configured Plex URL does not target the required main Plex origin"); }
  if (configured.origin !== MAIN || configured.username || configured.password) fail("Configured Plex URL does not target the required main Plex origin");
  const accept = { Accept: "application/json" };
  const mainIdentity = await json(fetcher, `${MAIN}/identity`, config.plexToken);
  if (!isObj(mainIdentity) || !isObj(mainIdentity.MediaContainer) || typeof mainIdentity.MediaContainer.machineIdentifier !== "string") fail("Main Plex identity is malformed");
  const rexAccess = await discoverRexAccess(config.plexToken, fetcher);
  if (rexAccess.identity === ((mainIdentity as Obj).MediaContainer as Obj).machineIdentifier) fail("Main and Rex identity requests resolved to the same Plex server");
  const source = await rexItems(fetcher, rexAccess.token);
  const selected = options.title ? source.filter((x) => x.title === options.title || x.grandparentTitle === options.title) : source;
  const candidates: Candidate[] = []; let skippedAlreadyWatched = 0;
  for (const item of selected) {
    const matches = await exactMain(fetcher, config.plexToken, item);
    if (matches.length === 0) continue;
    if (matches.some((x) => x.viewCount > 0)) { skippedAlreadyWatched++; continue; }
    matches.sort((a, b) => a.ratingKey.localeCompare(b.ratingKey, undefined, { numeric: true }));
    candidates.push({ guid: item.guid, type: item.type, ratingKey: matches[0].ratingKey, title: item.title, ...(item.type === "episode" ? { context: candidateTitle(item) } : {}) });
  }
  logger.info(`Preview: Rex finished=${source.length}, selected=${selected.length}, candidates=${candidates.length}, already watched copies=${skippedAlreadyWatched}, no main match=${selected.length - candidates.length - skippedAlreadyWatched}`);
  for (const c of candidates) logger.info(`Would mark watched: ${c.type} ${c.context ?? c.title} [${c.guid}] → main ratingKey ${c.ratingKey}`);
  if (!options.run) return { candidates, skippedAlreadyWatched, resolvedByConcurrentWatch: 0, completed: 0, remaining: selected.length - skippedAlreadyWatched - (selected.length - candidates.length - skippedAlreadyWatched) };
  const max = options.maxUpdates ?? 100;
  if (!Number.isInteger(max) || max < 1) fail("--max-updates must be a positive integer");
  const work = candidates.slice(0, max); let completed = 0; let resolvedByConcurrentWatch = 0;
  for (const candidate of work) {
    const sourceItem = selected.find((x) => x.guid === candidate.guid && x.type === candidate.type);
    if (!sourceItem) throw new Error(`Source item disappeared for ${candidate.guid}; stopped safely`);
    const matches = await exactMain(fetcher, config.plexToken, sourceItem);
    if (matches.some((x) => x.viewCount > 0)) { resolvedByConcurrentWatch++; logger.info(`Already watched before action; skipped ${candidate.guid}`); continue; }
    const chosen = matches.find((x) => x.ratingKey === candidate.ratingKey);
    if (!chosen || matches.length === 0) throw new Error(`Pre-write exact match changed for ${candidate.guid}; stopped with ${completed} completed and ${work.length - completed} remaining`);
    const scrobble = new URL("/:/scrobble", MAIN); scrobble.searchParams.set("key", candidate.ratingKey); scrobble.searchParams.set("identifier", "com.plexapp.plugins.library");
    try {
      const response = await fetcher(scrobble.toString(), { method: "GET", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT), headers: { Accept: "application/json", "X-Plex-Token": config.plexToken } });
      if (!response.ok || (response.status >= 300 && response.status < 400)) fail(`Scrobble failed or has uncertain outcome for ${candidate.guid}; stopped with ${completed} completed and ${work.length - completed} remaining; do not retry automatically`);
    } catch (error) {
      if (error instanceof Error && error.message.includes("Scrobble failed")) throw error;
      fail(`Scrobble outcome is uncertain for ${candidate.guid}; stopped with ${completed} completed and ${work.length - completed} remaining; do not retry automatically`);
    }
    let verified: Item[];
    try { verified = await exactMain(fetcher, config.plexToken, sourceItem); }
    catch { return fail(`Verification request failed after write for ${candidate.guid}; write may have happened; stopped with ${completed} completed, ${resolvedByConcurrentWatch} resolved by concurrent watch, and ${candidates.length - completed - resolvedByConcurrentWatch} remaining; do not retry automatically`); }
    if (!verified.some((x) => x.ratingKey === candidate.ratingKey && x.viewCount > 0)) fail(`Verification failed for ${candidate.guid}; stopped with ${completed} completed and ${work.length - completed} remaining; do not retry automatically`);
    completed++;
  }
  const remaining = candidates.length - completed - resolvedByConcurrentWatch;
  logger.info(`Sync finished: completed=${completed}, resolved by concurrent watch=${resolvedByConcurrentWatch}, remaining=${remaining}`);
  return { candidates, skippedAlreadyWatched, resolvedByConcurrentWatch, completed, remaining };
}

export async function main(argv?: string[]): Promise<void> {
  const args = parseArgs({ run: { type: "boolean", default: false }, title: { type: "string" }, maxUpdates: { type: "number", default: 100 } }, argv);
  banner("Rex → Plex Finished Watch Sync", { dryRun: !args.run });
  try { await syncRexWatchedToPlex(await resolveConfig(), { run: args.run, title: args.title || undefined, maxUpdates: args.maxUpdates }); }
  catch (error) { console.error(`[script] ${error instanceof Error ? error.message : "Rex watch sync failed safely"}`); process.exitCode = 1; }
}

if (import.meta.main) await main();
