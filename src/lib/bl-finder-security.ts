import { lstat, realpath, readFile, readlink } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export function isAllowedBlFinderRequest(request: Request): boolean {
  const host = request.headers.get("host");
  if (!host || !isCanonicalAuthority(host)) return false;
  const authorities = new Set(["192.168.1.110:3000", "scripts.lan:3000"]);
  for (const authority of (process.env.BL_FINDER_ALLOWED_AUTHORITIES ?? "").split(",")) {
    const configured = authority.trim().toLowerCase();
    if (configured && isCanonicalAuthority(configured)) authorities.add(configured);
  }
  const canonicalHost = host.toLowerCase();
  if (!authorities.has(canonicalHost)) return false;

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return false;

  const origin = request.headers.get("origin");
  const safe = request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS";
  if (!origin) return safe;
  return origin === `http://${canonicalHost}`;
}

function isCanonicalAuthority(authority: string): boolean {
  if (authority !== authority.trim() || /[\s/@?#\\]/.test(authority)) return false;
  try {
    const url = new URL(`http://${authority}`);
    return url.host.toLowerCase() === authority.toLowerCase() && !url.username && !url.password && url.pathname === "/";
  } catch { return false; }
}

export async function requireBlFinderRequest(request: Request): Promise<Response | null> {
  if (isAllowedBlFinderRequest(request)) return null;
  return Response.json({ error: "Forbidden origin or host" }, { status: 403, headers: { "Cache-Control": "no-store" } });
}

export async function validateCurrentBlFinderPath(candidate: string): Promise<string> {
  return validateBlFinderPath(candidate, await readFile("/proc/self/mountinfo", "utf8"));
}

export async function isAuthorizedBlFinderFile(filePath: string, scanRoot: string, fixture?: { mountInfo: string; mountRoot: string }): Promise<boolean> {
  try {
    if (filePath !== resolve(filePath)) return false;
    const mountInfo = fixture?.mountInfo ?? await readFile("/proc/self/mountinfo", "utf8");
    const mountRoot = fixture?.mountRoot ?? "/mnt/zurg";
    if (!isStrictZurgDescendant(scanRoot, mountInfo, mountRoot)) return false;
    const rootInfo = await lstat(scanRoot);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || await realpath(scanRoot) !== scanRoot) return false;
    const normalized = resolve(filePath);
    const rel = relative(scanRoot, normalized);
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
    let current = scanRoot;
    for (const part of rel.split(sep)) {
      current = resolve(current, part);
      const info = await lstat(current);
      if (current !== normalized && (info.isSymbolicLink() || !info.isDirectory())) return false;
    }
    const info = await lstat(normalized);
    if (info.isSymbolicLink()) {
      const rawTarget = await readlink(normalized);
      const lexicalTarget = isAbsolute(rawTarget) ? resolve(rawTarget) : resolve(dirname(normalized), rawTarget);
      if (!isStrictZurgDescendant(lexicalTarget, mountInfo, mountRoot) || !isPathWithin(scanRoot, lexicalTarget)) return false;
      try {
        const target = await realpath(normalized);
        if (!isStrictZurgDescendant(target, mountInfo, mountRoot) || !isPathWithin(scanRoot, target)) return false;
        return (await lstat(target)).isFile();
      } catch { return false; }
    }
    return info.isFile() && isStrictZurgDescendant(normalized, mountInfo, mountRoot);
  } catch {
    return false;
  }
}

export async function isAuthorizedBlFinderDirectory(dirPath: string, scanRoot: string, fixture?: { mountInfo: string; mountRoot: string }): Promise<boolean> {
  try {
    if (dirPath !== resolve(dirPath)) return false;
    const mountInfo = fixture?.mountInfo ?? await readFile("/proc/self/mountinfo", "utf8");
    const mountRoot = fixture?.mountRoot ?? "/mnt/zurg";
    const rel = relative(scanRoot, dirPath);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !isStrictZurgDescendant(scanRoot, mountInfo, mountRoot) || !isStrictZurgDescendant(dirPath, mountInfo, mountRoot)) return false;
    let current = scanRoot;
    const rootInfo = await lstat(current);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || await realpath(current) !== current) return false;
    for (const part of rel ? rel.split(sep) : []) {
      current = resolve(current, part);
      const info = await lstat(current);
      if (!info.isDirectory() || info.isSymbolicLink()) return false;
    }
    return true;
  } catch { return false; }
}

export function isStrictZurgDescendant(candidate: string, mountInfo: string, root = "/mnt/zurg"): boolean {
  if (!isAbsolute(candidate) || candidate !== resolve(candidate) || candidate.includes("\0")) return false;
  const rel = relative(root, candidate);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  const decode = (value: string | undefined) => value?.replace(/\\(040|011|012|134)/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
  const mounts = mountInfo.split("\n").map((line) => {
    const fields = line.trim().split(/\s+/);
    const separator = fields.indexOf("-");
    return { point: decode(fields[4]), type: fields[separator + 1], source: decode(fields[separator + 2]) };
  });
  const rootMounts = mounts.filter((m) => m.point === root);
  if (rootMounts.length !== 1 || rootMounts[0].type !== "fuse.rclone" || rootMounts[0].source !== "zurg-magic:") return false;
  return !mounts.some((m) => m.point && m.point !== root && m.point.startsWith(`${root}/`) &&
    (candidate === m.point || candidate.startsWith(`${m.point}/`) || m.point.startsWith(`${candidate}/`)));
}

function isPathWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return !!rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export async function validateBlFinderPath(candidate: string, mountInfo: string, mount = "/mnt/zurg"): Promise<string> {
  if (!isStrictZurgDescendant(candidate, mountInfo, mount)) throw new Error("Path must be a strict descendant of the Zurg mount");
  const normalized = resolve(candidate);
  const parts = relative(mount, normalized).split(sep);
  let current = mount;
  for (const part of parts) {
    current = resolve(current, part);
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("Path and parent directories must be real directories");
  }
  const canonical = await realpath(normalized);
  if (canonical !== normalized || dirname(canonical) === canonical) throw new Error("Path is not canonical");
  return canonical;
}
