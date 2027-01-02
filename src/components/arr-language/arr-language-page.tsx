"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ARR_INSTANCE_DEFINITIONS } from "@/lib/arr-config";
import { filterLanguageRows, STANDARD_PREFERRED_LANGUAGES, UNKNOWN_AUDIO, type ArrLanguageRow } from "@/lib/arr-language";

type Data = { instance: string; type: "radarr" | "sonarr"; rows: ArrLanguageRow[]; failures: string[]; complete: boolean };

export function ArrLanguagePage() {
  const [instance, setInstance] = useState(ARR_INSTANCE_DEFINITIONS[0].slug);
  const [data, setData] = useState<Data | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(0);

  const load = useCallback(async (slug = instance, signal?: AbortSignal) => {
    const id = ++requestId.current;
    setLoading(true); setError(""); setData(null); setSelected([]);
    try {
      const response = await fetch(`/api/arr-language?instance=${encodeURIComponent(slug)}`, { cache: "no-store", signal });
      const result = await response.json() as Data & { error?: string };
      if (!response.ok) throw new Error("Could not load language data for this instance");
      if (!signal?.aborted && id === requestId.current && result.instance === slug) setData(result);
    } catch {
      if (!signal?.aborted && id === requestId.current) setError("Could not load language data. Check the Arr instance settings and retry.");
    } finally { if (!signal?.aborted && id === requestId.current) setLoading(false); }
  }, [instance]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(instance, controller.signal), 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [instance, load]);

  const languageOptions = useMemo(() => {
    const counts = new Map<string, number>(STANDARD_PREFERRED_LANGUAGES.map((language) => [language, 0]));
    for (const row of data?.rows ?? []) {
      for (const language of new Set(row.languages)) {
        if (!language || language === UNKNOWN_AUDIO) continue;
        counts.set(language, (counts.get(language) ?? 0) + 1);
      }
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [data]);
  const filtered = useMemo(() => filterLanguageRows(data?.rows ?? [], selected), [data, selected]);
  const filteredGroups = useMemo(() => groupRows(filtered.missing), [filtered]);
  const unknownGroups = useMemo(() => groupRows(filtered.unknown), [filtered]);

  return <main className="flex h-full min-h-0 flex-col overflow-hidden">
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-outline-variant/30 px-4 py-4 sm:px-6">
      <div><h1 className="text-xl font-bold text-on-surface">Arr Language</h1><p className="text-sm text-on-surface-variant">Find imported files missing your preferred audio languages.</p></div>
      <div className="flex items-center gap-2"><label htmlFor="arr-language-instance" className="text-sm text-on-surface-variant">Instance</label>
        <select id="arr-language-instance" value={instance} onChange={(event) => setInstance(event.target.value)} className="rounded-[var(--radius-button)] border border-outline-variant/50 bg-surface-container px-3 py-2 text-sm text-on-surface">
          {ARR_INSTANCE_DEFINITIONS.map((item) => <option key={item.slug} value={item.slug}>{item.name}</option>)}
        </select>
        <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-[var(--radius-button)] bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-50"><span className={`material-symbols-outlined text-lg ${loading ? "animate-spin" : ""}`}>refresh</span>{loading ? "Loading…" : "Refresh"}</button>
      </div>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
      {error && <div role="alert" className="mb-4 rounded-[var(--radius-card)] border border-error/30 bg-error/10 p-4 text-sm text-error">{error} <button className="ml-2 underline" onClick={() => void load()}>Retry</button></div>}
      {loading && <p role="status" className="text-sm text-on-surface-variant">Loading selected Arr instance…</p>}
      {data && <>
        {!data.complete && <div role="status" className="mb-4 rounded-[var(--radius-card)] border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">Some library groups could not be loaded ({data.failures.length}). Refresh to retry; results are incomplete.</div>}
        {data.complete && data.rows.length === 0 && <p className="mb-4 text-sm text-on-surface-variant">Loaded successfully. No imported files were returned.</p>}
        <section aria-label="Preferred audio filter" className="mb-5 rounded-[var(--radius-card)] border border-outline-variant/30 bg-surface-container-low p-4">
          <h2 className="mb-1 text-sm font-semibold text-on-surface">Preferred audio languages <span className="font-normal text-on-surface-variant">({selected.length ? `${filtered.missing.length} missing${filtered.unknown.length ? `, ${filtered.unknown.length} unknown audio` : ""}` : "select one or more"})</span></h2>
          <p className="mb-3 text-xs text-on-surface-variant">A file is hidden if any audio tag matches a selected language.</p>
          <div className="flex flex-wrap gap-2">{languageOptions.map(([language, count]) => <label key={language} className={`inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm ${selected.includes(language) ? "border-primary/50 bg-primary/15 text-primary" : "border-outline-variant/40 text-on-surface-variant"}`}><input type="checkbox" checked={selected.includes(language)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, language] : current.filter((value) => value !== language))} />{language}<span className="opacity-70">{count}</span></label>)}</div>
        </section>
        {selected.length > 0 && <div className="space-y-5">
          <section aria-label="Missing preferred audio" className="space-y-2">
            <div>
              <h2 className="text-base font-semibold text-on-surface">Missing preferred audio <span className="font-normal text-on-surface-variant">({filtered.missing.length})</span></h2>
              <p className="text-xs text-on-surface-variant">Files with usable audio tags that do not include any selected preferred language.</p>
            </div>
            {filtered.missing.length ? <GroupedRows groups={filteredGroups} type={data.type} /> : <p className="text-sm text-on-surface-variant">{data.complete ? "No imported files are missing the selected preferred languages." : "No loaded files are missing the selected preferred languages."}</p>}
          </section>
          <section aria-label="Unknown audio" className="space-y-2">
            <div>
              <h2 className="text-base font-semibold text-on-surface">Unknown audio <span className="font-normal text-on-surface-variant">({filtered.unknown.length})</span></h2>
              <p className="text-xs text-on-surface-variant">Files with no usable audio language metadata. These are not counted as missing preferred audio.</p>
            </div>
            {filtered.unknown.length ? <GroupedRows groups={unknownGroups} type={data.type} /> : <p className="text-sm text-on-surface-variant">No {data.complete ? "imported" : "loaded"} files have unknown audio metadata.</p>}
          </section>
        </div>}
      </>}
    </div>
  </main>;
}

function groupRows(rows: ArrLanguageRow[]) {
  const result = new Map<string, ArrLanguageRow[]>();
  for (const row of rows) {
    const key = row.groupId ?? row.group;
    const group = result.get(key);
    if (group) group.push(row);
    else result.set(key, [row]);
  }
  return [...result];
}

function GroupedRows({ groups, type }: { groups: Array<[string, ArrLanguageRow[]]>; type: Data["type"] }) {
  return <div className="space-y-2">{groups.map(([groupId, rows]) => type === "sonarr" ? (
    <details key={groupId} className="rounded-[var(--radius-card)] border border-outline-variant/30 bg-surface-container-low">
      <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-3 font-semibold text-on-surface"><span>{rows[0].group} <span className="text-sm font-normal text-on-surface-variant">({rows.length})</span></span><a href={rows[0].href} target="_blank" rel="noreferrer" className="text-xs font-medium text-primary hover:underline" onClick={(event) => event.stopPropagation()}>Open in Sonarr</a></summary>
      <div className="divide-y divide-outline-variant/20 border-t border-outline-variant/20">{rows.map((row) => <Row key={row.id} row={row} />)}</div>
    </details>
  ) : rows.map((row) => <article key={row.id} className="rounded-[var(--radius-card)] border border-outline-variant/30 bg-surface-container-low"><Row row={row} /></article>))}</div>;
}

function Row({ row }: { row: ArrLanguageRow }) {
  return <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"><a href={row.href} target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">{row.title}</a><div className="flex flex-wrap gap-1.5">{row.languages.map((language) => <span key={language} className="rounded-full border border-outline-variant/40 px-2 py-0.5 text-xs text-on-surface-variant">{language}</span>)}</div></div>;
}
