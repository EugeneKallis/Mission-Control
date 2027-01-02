export interface ArrLanguageRow {
  id: string;
  title: string;
  group: string;
  groupId?: string;
  href: string;
  languages: string[];
  season?: number;
  episode?: number;
}

const LANGUAGE_ALIASES: Record<string, string> = { ger: "deu", fre: "fra", chi: "zho" };
const languageNames = new Intl.DisplayNames(["en"], { type: "language" });

export function normalizeAudioLanguages(value: unknown): string[] {
  const raw = (Array.isArray(value) ? value : typeof value === "string" ? [value] : [])
    .flatMap((item) => typeof item === "string" ? item.split(/[\/;,|]+/) : [])
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const names = new Set<string>();
  for (const code of raw) {
    if (code === "und" || code === "zxx") { names.add("Unknown"); continue; }
    const normalized = LANGUAGE_ALIASES[code] ?? code;
    let name: string | undefined;
    try { name = languageNames.of(normalized) ?? undefined; } catch { name = undefined; }
    names.add(!name || name.toLowerCase() === normalized ? "Unknown" : name[0].toUpperCase() + name.slice(1));
  }
  return names.size ? [...names] : ["Unknown"];
}

export function filterLanguageRows(rows: ArrLanguageRow[], selected: string[]): ArrLanguageRow[] {
  if (!selected.length) return [];
  const wanted = new Set(selected);
  return rows.filter((row) => row.languages.some((language) => wanted.has(language)));
}

export function arrBaseUrl(base: string): string {
  const url = new URL(base);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Invalid Arr URL");
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
}

export function safeArrHref(base: string, path: string): string {
  return `${arrBaseUrl(base)}/${path.replace(/^\/+/, "")}`;
}
