const DEFAULT_ALLOWED_AUTHORITIES = ["192.168.1.110:3000", "scripts.lan:3000"];
const NO_STORE = { "Cache-Control": "no-store" };

function isCanonicalAuthority(authority: string): boolean {
  if (!authority || authority !== authority.trim() || /[\s/@?#\\]/.test(authority)) return false;
  try {
    const url = new URL(`http://${authority}`);
    return (
      url.host.toLowerCase() === authority.toLowerCase() &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function isAllowedArrLanguageRequest(request: Request): boolean {
  const hostHeader = request.headers.get("host");
  if (!hostHeader || !isCanonicalAuthority(hostHeader)) return false;

  const canonicalHost = hostHeader.toLowerCase();
  const authorities = new Set(DEFAULT_ALLOWED_AUTHORITIES);
  for (const raw of (process.env.ARR_LANGUAGE_ALLOWED_AUTHORITIES ?? "").split(",")) {
    const configured = raw.trim().toLowerCase();
    if (configured && isCanonicalAuthority(configured)) authorities.add(configured);
  }
  if (!authorities.has(canonicalHost)) return false;

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin") return false;

  const origin = request.headers.get("origin");
  const method = request.method.toUpperCase();
  const isMutation = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  if (isMutation) return origin === `http://${canonicalHost}`;
  return origin === null || origin === `http://${canonicalHost}`;
}

export function requireArrLanguageRequest(request: Request): Response | null {
  if (isAllowedArrLanguageRequest(request)) return null;
  return Response.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
}
