import { lookup } from "node:dns/promises";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { db } from "@/lib/db";
import {
  classifyProbeResponse,
  isAllowedPreviewRedirect,
  isAllowedPreviewUrl,
  isConfirmedBroken,
  nextBrokenConfirmation,
  selectScraperPreviews,
  shouldRetryProjectjavForbidden,
  type BrokenConfirmation,
  type ProbeResult,
  type ScraperImageSource,
} from "@/lib/scraper-image-health";

const STATE_KEY = "scraper_image_health:v1";
const PAGE_SIZE = 200;
const MAX_RUNTIME_MS = 6 * 60 * 60 * 1000;
const PROBE_TIMEOUT_MS = 10_000;
const MAX_DELETES_PER_SOURCE = 100;
const GAP_PER_HOST_MS = 500;
const hostLastRequest = new Map<string, number>();
const hostCooldownUntil = new Map<string, number>();

interface HealthState {
  version: 1;
  confirmations: Record<string, BrokenConfirmation>;
  flags: Record<string, { checkedAt: number; broken: boolean; imageUrl?: string }>;
  dailyDeletes: Record<string, number>;
  resume: Partial<Record<ScraperImageSource, number>>;
}

function emptyState(): HealthState {
  return { version: 1, confirmations: {}, flags: {}, dailyDeletes: {}, resume: {} };
}

export function parseHealthState(value: string | null): HealthState {
  try {
    const parsed = value ? JSON.parse(value) : null;
    if (parsed?.version !== 1 || typeof parsed.confirmations !== "object" || typeof parsed.flags !== "object") return emptyState();
    return { ...emptyState(), ...parsed } as HealthState;
  } catch {
    return emptyState();
  }
}

type ProbeFn = (source: ScraperImageSource, image: string) => Promise<ProbeResult>;

export function makePinnedLookup(ipv4: string): NonNullable<RequestOptions["lookup"]> {
  return (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address: ipv4, family: 4 }]);
    else callback(null, ipv4, 4);
  };
}

async function boundedPinnedGet(url: URL, deadline = Date.now() + PROBE_TIMEOUT_MS, referer?: string): Promise<{ status: number; contentType: string | null; location: string | null }> {
  const remaining = () => Math.max(1, deadline - Date.now());
  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  const addresses = await Promise.race([
    lookup(url.hostname, { all: true, verbatim: true }),
    new Promise<never>((_, reject) => { dnsTimer = setTimeout(() => reject(new Error("DNS deadline")), remaining()); }),
  ]).finally(() => { if (dnsTimer) clearTimeout(dnsTimer); });
  const ipv4 = addresses.find((entry) => entry.family === 4)?.address;
  if (!ipv4 || !isPublicIpv4(ipv4)) throw new Error("No public IPv4 address");

  return new Promise((resolve, reject) => {
    let settled = false;
    const req = httpsRequest(url, {
      method: "GET",
      headers: { Accept: "image/avif,image/webp,image/*,*/*;q=0.8", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36", ...(referer ? { Referer: referer } : {}) },
      agent: false,
      lookup: makePinnedLookup(ipv4),
      timeout: remaining(),
    }, (res) => {
      settled = true;
      resolve({ status: res.statusCode ?? 0, contentType: res.headers["content-type"] ?? null, location: res.headers.location ?? null });
      res.destroy();
    });
    const deadlineTimer = setTimeout(() => req.destroy(new Error("Request deadline")), remaining());
    req.on("close", () => clearTimeout(deadlineTimer));
    req.on("timeout", () => req.destroy(new Error("Request timeout")));
    req.on("error", (error) => { if (!settled) reject(error); });
    req.end();
  });
}

function isPublicIpv4(value: string) {
  const parts = value.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  const c = parts[2];
  return a !== 0 && a !== 10 && a !== 127 && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 0 || b === 168)) && !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) && !(a === 203 && b === 0 && c === 113) && a < 224;
}

export async function probePreview(source: ScraperImageSource, raw: string): Promise<ProbeResult> {
  let url: URL;
  try { url = new URL(raw); } catch { return "inconclusive"; }
  if (!isAllowedPreviewUrl(source, url)) return "inconclusive";
  try {
    const initialHost = url.hostname;
    const cooldown = hostCooldownUntil.get(url.hostname) ?? 0;
    if (cooldown > Date.now()) return "inconclusive";
    const gap = (hostLastRequest.get(url.hostname) ?? 0) + GAP_PER_HOST_MS - Date.now();
    if (gap > 0) await sleep(gap);
    hostLastRequest.set(url.hostname, Date.now());
    const deadline = Date.now() + PROBE_TIMEOUT_MS;
    let result = await boundedPinnedGet(url, deadline);
    if (result.status === 429) hostCooldownUntil.set(url.hostname, Date.now() + 60_000);
    if (shouldRetryProjectjavForbidden(source, url, result.status) && initialHost === "images.projectjav.com") {
      if (Date.now() >= deadline) return "inconclusive";
      const refererGap = (hostLastRequest.get(url.hostname) ?? 0) + GAP_PER_HOST_MS - Date.now();
      if (refererGap > 0) await sleep(refererGap);
      hostLastRequest.set(url.hostname, Date.now());
      result = await boundedPinnedGet(url, deadline, "https://projectjav.com/");
      if (result.status === 429) hostCooldownUntil.set(url.hostname, Date.now() + 60_000);
    }
    if (result.status >= 300 && result.status < 400 && result.location) {
      const redirected = new URL(result.location, url);
      if (!isAllowedPreviewRedirect(source, url, redirected)) return "inconclusive";
      if (redirected.hostname === "pixhost.cc" && redirected.pathname === "/image/removed.png") return "broken";
      if ((hostCooldownUntil.get(redirected.hostname) ?? 0) > Date.now()) return "inconclusive";
      const redirectGap = (hostLastRequest.get(redirected.hostname) ?? 0) + GAP_PER_HOST_MS - Date.now();
      if (redirectGap > 0) await sleep(redirectGap);
      hostLastRequest.set(redirected.hostname, Date.now());
      if (Date.now() >= deadline) return "inconclusive";
      const redirectResult = await boundedPinnedGet(redirected, deadline);
      if (redirectResult.status === 429) hostCooldownUntil.set(redirected.hostname, Date.now() + 60_000);
      return classifyProbeResponse(redirectResult.status, redirectResult.contentType, redirected);
    }
    return classifyProbeResponse(result.status, result.contentType, url);
  } catch {
    return "inconclusive";
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function runImageHealthCleanupUnlocked(options: { now?: number; probe?: ProbeFn; deadlineMs?: number; observationNow?: () => number } = {}) {
  const started = options.now ?? Date.now();
  const deadline = Date.now() + (options.deadlineMs ?? MAX_RUNTIME_MS);
  const probe = options.probe ?? probePreview;
  const summary = { scanned: 0, uniquePreviews: 0, broken: 0, inconclusive: 0, deleted: 0, partial: 0, incomplete: false };
  const probes = new Map<string, { result: ProbeResult; checkedAt: number }>();
  const deleteCounts: Record<string, number> = { projectjav: 0, pornrips: 0 };
  const highWater = await db.scrapeResult.aggregate({ _max: { id: true } });
  const maxId = highWater._max.id ?? 0;

  const sources = ["projectjav", "pornrips"] as const;
  const observationNow = options.observationNow ?? (options.now !== undefined ? () => options.now! : Date.now);
  for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
    const source = sources[sourceIndex];
    const sourceDeadline = sourceIndex === 0 ? Math.min(deadline, Date.now() + (deadline - Date.now()) / 2) : deadline;
    const stored = await db.setting.findUnique({ where: { key: STATE_KEY } });
    const savedCursor = parseHealthState(stored?.value ?? null).resume[source];
    let cursor = Number.isInteger(savedCursor) && savedCursor! >= 0 && savedCursor! < maxId ? savedCursor! : 0;
    while (Date.now() < sourceDeadline) {
      const rows = await db.scrapeResult.findMany({
        where: { source, isHidden: false, id: { gt: cursor, lte: maxId } },
        orderBy: { id: "asc" }, take: PAGE_SIZE,
        select: { id: true, source: true, imageUrl: true, isHidden: true },
      });
      if (rows.length === 0) {
        const setting = await db.setting.findUnique({ where: { key: STATE_KEY } });
        const state = parseHealthState(setting?.value ?? null);
        delete state.resume[source];
        await db.setting.upsert({ where: { key: STATE_KEY }, update: { value: JSON.stringify(state) }, create: { key: STATE_KEY, value: JSON.stringify(state) } });
        break;
      }
      const observations: Array<{ id: number; source: ScraperImageSource; imageUrl: string; checkedAt: number; earliestPreviewAt: number; result: ProbeResult; allBroken: boolean; anyBroken: boolean }> = [];
      for (const row of rows) {
        if (Date.now() >= sourceDeadline) break;
        cursor = row.id;
        summary.scanned++;
        if (row.imageUrl === null) {
          observations.push({ id: row.id, source, imageUrl: "", checkedAt: observationNow(), earliestPreviewAt: observationNow(), result: "healthy", allBroken: false, anyBroken: false });
          continue;
        }
        const previews = selectScraperPreviews(source, row.imageUrl);
        if (!previews.length) {
          observations.push({ id: row.id, source, imageUrl: row.imageUrl, checkedAt: observationNow(), earliestPreviewAt: observationNow(), result: "healthy", allBroken: false, anyBroken: false });
          continue;
        }
        const outcomes: Array<{ image: string; result: ProbeResult }> = [];
        for (const image of previews) {
          const probeKey = `${source}:${image}`;
          let cached = probes.get(probeKey);
          if (!cached) {
            const result = await probe(source, image);
            cached = { result, checkedAt: observationNow() };
            probes.set(probeKey, cached);
          }
          outcomes.push({ image, result: cached.result });
        }
        summary.uniquePreviews = probes.size;
        const real = outcomes.filter(({ image }) => image.length > 0);
        const allBroken = real.length > 0 && real.every(({ result }) => result === "broken");
        const anyBroken = real.some(({ result }) => result === "broken");
        const anyHealthy = real.some(({ result }) => result === "healthy");
        const previewTimes = real.map(({ image }) => probes.get(`${source}:${image}`)!.checkedAt);
        const checkedAt = previewTimes.length ? Math.max(...previewTimes) : observationNow();
        const earliestPreviewAt = previewTimes.length ? Math.min(...previewTimes) : checkedAt;
        const result: ProbeResult = allBroken ? "broken" : anyHealthy ? "healthy" : "inconclusive";
        observations.push({ id: row.id, source, imageUrl: row.imageUrl, checkedAt, earliestPreviewAt, result, allBroken, anyBroken });
        if (allBroken) summary.broken++;
        else if (real.some(({ result }) => result === "inconclusive")) summary.inconclusive++;
        if (real.some(({ result }) => result === "broken") && !allBroken) summary.partial++;

      }
      const day = new Date(started).toISOString().slice(0, 10);
      if (observations.length) await db.$transaction(async (tx) => {
          const freshSetting = await tx.setting.findUnique({ where: { key: STATE_KEY } });
          const fresh = parseHealthState(freshSetting?.value ?? null);
          const checkedAt = Math.max(...observations.map((observation) => observation.checkedAt));
          const cutoff = checkedAt - 26 * 60 * 60 * 1000;
          for (const [id, flag] of Object.entries(fresh.flags)) {
            if (flag.checkedAt < cutoff) delete fresh.flags[id];
          }
          for (const [id, confirmation] of Object.entries(fresh.confirmations)) {
            if (checkedAt - confirmation.lastCheckedAt > 26 * 60 * 60 * 1000) delete fresh.confirmations[id];
          }
          const removedRows = new Set<number>();
          for (const observation of observations) {
            const key = `${observation.source}:${observation.id}`;
            const { source: rowSource, id, imageUrl, result } = observation;
            const next = nextBrokenConfirmation(fresh.confirmations[key], imageUrl, result, observation.checkedAt);
            if (next) fresh.confirmations[key] = next;
            else delete fresh.confirmations[key];
            if (observation.anyBroken) fresh.flags[key] = { checkedAt: observation.checkedAt, broken: true, imageUrl };
            else delete fresh.flags[key];
            const dayKey = `${day}:${rowSource}`;
            if (observation.allBroken && isConfirmedBroken(fresh.confirmations[key], imageUrl, observation.earliestPreviewAt) && (fresh.dailyDeletes[dayKey] ?? 0) < MAX_DELETES_PER_SOURCE) {
              const deleted = await tx.scrapeResult.deleteMany({ where: { id, source: rowSource, imageUrl, isHidden: false } });
              if (deleted.count) {
                fresh.dailyDeletes[dayKey] = (fresh.dailyDeletes[dayKey] ?? 0) + 1;
                delete fresh.confirmations[key];
                delete fresh.flags[key];
                removedRows.add(id);
              }
            }
          }
          const pageFullyProcessed = observations.length === rows.length;
          if (pageFullyProcessed && (rows.length < PAGE_SIZE || rows[rows.length - 1].id >= maxId)) delete fresh.resume[source];
          else fresh.resume[source] = cursor;
          fresh.dailyDeletes = Object.fromEntries(Object.entries(fresh.dailyDeletes).filter(([storedDay]) => storedDay.slice(0, 10) >= day));
          await tx.setting.upsert({ where: { key: STATE_KEY }, update: { value: JSON.stringify(fresh) }, create: { key: STATE_KEY, value: JSON.stringify(fresh) } });
          summary.deleted += removedRows.size;
          deleteCounts[source] += removedRows.size;
      });
      if (Date.now() >= sourceDeadline) break;
      if (observations.length < rows.length || (rows.length < PAGE_SIZE && observations.length === rows.length) || rows[rows.length - 1].id >= maxId) break;
    }
    if (Date.now() >= sourceDeadline) summary.incomplete = true;
  }
  return { ...summary, deletedBySource: deleteCounts };
}

export async function runImageHealthCleanup(options: { now?: number; probe?: ProbeFn; deadlineMs?: number; observationNow?: () => number } = {}) {
  const lockKey = "scraper_image_health:run_lock:v1";
  const lockValue = String(options.now ?? Date.now());
  const now = Number(lockValue);
  const existing = await db.setting.findUnique({ where: { key: lockKey } });
  if (existing) {
    const previous = Number(existing.value);
    if (Number.isFinite(previous) && now - previous < MAX_RUNTIME_MS + 60 * 60 * 1000) return { skipped: 1, scanned: 0, uniquePreviews: 0, broken: 0, inconclusive: 0, deleted: 0, partial: 0, deletedBySource: { projectjav: 0, pornrips: 0 } };
    const claimed = await db.setting.updateMany({ where: { key: lockKey, value: existing.value }, data: { value: lockValue } });
    if (!claimed.count) return { skipped: 1, scanned: 0, uniquePreviews: 0, broken: 0, inconclusive: 0, deleted: 0, partial: 0, deletedBySource: { projectjav: 0, pornrips: 0 } };
  } else {
    try { await db.setting.create({ data: { key: lockKey, value: lockValue } }); }
    catch { return { skipped: 1, scanned: 0, uniquePreviews: 0, broken: 0, inconclusive: 0, deleted: 0, partial: 0, deletedBySource: { projectjav: 0, pornrips: 0 } }; }
  }
  try { return await runImageHealthCleanupUnlocked(options); }
  finally { await db.setting.deleteMany({ where: { key: lockKey, value: lockValue } }).catch(() => {}); }
}

export async function main() {
  const summary = await runImageHealthCleanup();
  console.log(`[scraper-image-health] ${JSON.stringify(summary)}`);
}

if (import.meta.main) main().catch((error) => { console.error("Scraper image health failed:", error); process.exitCode = 1; });
