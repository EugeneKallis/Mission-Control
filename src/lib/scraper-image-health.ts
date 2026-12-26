export type ScraperImageSource = "projectjav" | "pornrips";

const BADGE_RE = /(?:^|\/)(?:torrent|k2s)\.png(?:[?#].*)?$/i;

export function selectScraperPreviews(source: ScraperImageSource, raw: string | null | undefined): string[] {
  const values = (raw ?? "").split(",").map((value) => {
    const trimmed = value.trim();
    try { return new URL(trimmed).href; } catch { return trimmed; }
  }).filter(Boolean);
  const unique = [...new Set(values)];
  const real = unique.filter((value) => !BADGE_RE.test(value));
  return source === "pornrips" ? real.slice(0, 2) : real.slice(0, 1);
}

export type ProbeResult = "broken" | "healthy" | "inconclusive";

export interface BrokenConfirmation {
  imageUrl: string;
  firstBrokenAt: number;
  lastCheckedAt: number;
}

export function nextBrokenConfirmation(
  current: BrokenConfirmation | undefined,
  imageUrl: string,
  result: ProbeResult,
  now: number,
): BrokenConfirmation | undefined {
  if (result !== "broken") return undefined;
  if (!current || current.imageUrl !== imageUrl) {
    return { imageUrl, firstBrokenAt: now, lastCheckedAt: now };
  }
  return { ...current, lastCheckedAt: now };
}

export function isConfirmedBroken(
  confirmation: BrokenConfirmation | undefined,
  imageUrl: string,
  now: number,
) {
  return !!confirmation && confirmation.imageUrl === imageUrl &&
    now - confirmation.firstBrokenAt >= 20 * 60 * 60 * 1000;
}

export function classifyProbeResponse(status: number, contentType: string | null, url: URL): ProbeResult {
  if (url.protocol !== "https:" || url.username || url.password || url.port) return "inconclusive";
  if (status === 404 || status === 410) return "broken";
  if (status !== 200 || !contentType?.toLowerCase().startsWith("image/")) return "inconclusive";
  if (url.hostname === "pixhost.cc" && url.pathname === "/image/removed.png") return "broken";
  return "healthy";
}

export function isAllowedPreviewUrl(source: ScraperImageSource, url: URL): boolean {
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  if (source === "projectjav") return url.hostname === "images.projectjav.com";
  return /^img\d+\.pixhost\.cc$/i.test(url.hostname);
}

export function shouldRetryProjectjavForbidden(source: ScraperImageSource, url: URL, status: number) {
  return source === "projectjav" && url.hostname === "images.projectjav.com" && status === 403;
}

export function isAllowedPreviewRedirect(source: ScraperImageSource, initial: URL, redirected: URL) {
  const knownPixhostPlaceholder = source === "pornrips" && redirected.protocol === "https:" && !redirected.username && !redirected.password && !redirected.port && redirected.hostname === "pixhost.cc" && redirected.pathname === "/image/removed.png";
  return (redirected.hostname === initial.hostname && isAllowedPreviewUrl(source, redirected)) || knownPixhostPlaceholder;
}

export function isBrokenFlagFresh(checkedAt: number | undefined, now: number) {
  return typeof checkedAt === "number" && Number.isFinite(checkedAt) && now - checkedAt <= 26 * 60 * 60 * 1000;
}
