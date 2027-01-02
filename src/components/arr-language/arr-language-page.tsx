"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ARR_INSTANCE_DEFINITIONS } from "@/lib/arr-config";
import { filterLanguageRows, STANDARD_PREFERRED_LANGUAGES, UNKNOWN_AUDIO, type ArrLanguageRow } from "@/lib/arr-language";

type Data = { instance: string; type: "radarr" | "sonarr"; rows: ArrLanguageRow[]; failures: string[]; complete: boolean };

export function ArrLanguagePage() {
  const [{ instance, id }, setRequest] = useState({ instance: ARR_INSTANCE_DEFINITIONS[0].slug, id: 0 });
  const [data, setData] = useState<Data | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  const pendingPrune = useRef(false);

  const load = (next = instance) => {
    if (next !== instance) pendingPrune.current = true;
    setRequest({ instance: next, id: ++requestId.current });
    setLoading(true);
    setData(null);
    setOpenGroups({});
    setError("");
  };

  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && id === requestId.current;
    const timer = window.setTimeout(async () => {
      if (!isCurrent()) return;
      try {
        const response = await fetch(`/api/arr-language?instance=${encodeURIComponent(instance)}`, { cache: "no-store", signal: controller.signal });
        const result = await response.json() as Data;
        if (!response.ok || result.instance !== instance) throw new Error("Could not load language data for this instance");
        if (!isCurrent()) return;
        // A partial inventory cannot prove a language is absent.
        if (result.complete && pendingPrune.current) {
          const available = new Set(result.rows.flatMap((row) => row.languages));
          setSelected((current) => current.filter((language) => available.has(language)));
          pendingPrune.current = false;
        }
        setData(result);
      } catch {
        if (isCurrent()) setError("Could not load language data. Check the Arr instance settings and retry.");
      } finally {
        if (isCurrent()) setLoading(false);
      }
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [id, instance]);

  const instanceIndex = ARR_INSTANCE_DEFINITIONS.findIndex((item) => item.slug === instance);
  const previous = instanceIndex > 0 ? ARR_INSTANCE_DEFINITIONS[instanceIndex - 1] : undefined;
  const next = instanceIndex >= 0 ? ARR_INSTANCE_DEFINITIONS[instanceIndex + 1] : undefined;

  const visibleData = data && data.instance === instance ? data : null;
  const languageOptions = useMemo(() => {
    const counts = new Map<string, number>(STANDARD_PREFERRED_LANGUAGES.map((language) => [language, 0]));
    for (const row of visibleData?.rows ?? []) {
      for (const language of new Set(row.languages)) {
        if (!language || language === UNKNOWN_AUDIO) continue;
        counts.set(language, (counts.get(language) ?? 0) + 1);
      }
    }
    for (const language of selected) {
      if (language && language !== UNKNOWN_AUDIO && !counts.has(language)) counts.set(language, 0);
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [visibleData, selected]);
  const filtered = useMemo(() => filterLanguageRows(visibleData?.rows ?? [], selected), [visibleData, selected]);
  const audioSummaries = useMemo(() => summarizeAudioByGroup(visibleData), [visibleData]);
  const filteredGroups = useMemo(() => groupRows(filtered.missing), [filtered]);
  const unknownGroups = useMemo(() => groupRows(filtered.unknown), [filtered]);
  const visibleGroupKeys = useMemo(() => visibleData?.type === "sonarr" && selected.length > 0
    ? [
        ...filteredGroups.map(([groupId]) => `missing:${groupId}`),
        ...unknownGroups.map(([groupId]) => `unknown:${groupId}`),
      ]
    : [], [visibleData, selected.length, filteredGroups, unknownGroups]);
  const allGroupsOpen = visibleGroupKeys.length > 0 && visibleGroupKeys.every((key) => openGroups[key]);
  const setGroupOpen = (key: string, open: boolean) => {
    setOpenGroups((current) => current[key] === open ? current : { ...current, [key]: open });
  };
  const toggleAllGroups = () => {
    const open = !allGroupsOpen;
    setOpenGroups((current) => {
      const updated = { ...current };
      for (const key of visibleGroupKeys) updated[key] = open;
      return updated;
    });
  };

  return <main className="flex h-full min-h-0 flex-col overflow-hidden">
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-outline-variant/30 px-4 py-4 sm:px-6">
      <div><h1 className="text-xl font-bold text-on-surface">Arr Language</h1><p className="text-sm text-on-surface-variant">Find imported files missing your preferred audio languages.</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2">
          <label htmlFor="arr-language-instance" className="text-sm text-on-surface-variant">Instance</label>
          <select id="arr-language-instance" value={instance} onChange={(event) => load(event.target.value)} className="min-w-0 rounded-[var(--radius-button)] border border-outline-variant/50 bg-surface-container px-3 py-2 text-sm text-on-surface">
            {ARR_INSTANCE_DEFINITIONS.map((item) => <option key={item.slug} value={item.slug}>{item.name}</option>)}
          </select>
          <button type="button" aria-label="Previous Arr" disabled={!previous} onClick={() => { if (previous) load(previous.slug); }} className="size-11 shrink-0 rounded-[var(--radius-button)] border border-outline-variant/50 bg-surface-container text-on-surface disabled:opacity-50">&lt;</button>
          <button type="button" aria-label="Next Arr" disabled={!next} onClick={() => { if (next) load(next.slug); }} className="size-11 shrink-0 rounded-[var(--radius-button)] border border-outline-variant/50 bg-surface-container text-on-surface disabled:opacity-50">&gt;</button>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-[var(--radius-button)] bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-50"><span className={`material-symbols-outlined text-lg ${loading ? "animate-spin" : ""}`}>refresh</span>{loading ? "Loading…" : "Refresh"}</button>
      </div>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
      {error && <div role="alert" className="mb-4 rounded-[var(--radius-card)] border border-error/30 bg-error/10 p-4 text-sm text-error">{error} <button className="ml-2 underline" onClick={() => void load()}>Retry</button></div>}
      {loading && <p role="status" className="text-sm text-on-surface-variant">Loading selected Arr instance…</p>}
      {visibleData && <>
        {!visibleData.complete && <div role="status" className="mb-4 rounded-[var(--radius-card)] border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">Some library groups could not be loaded ({visibleData.failures.length}). Refresh to retry; results are incomplete.</div>}
        {visibleData.complete && visibleData.rows.length === 0 && <p className="mb-4 text-sm text-on-surface-variant">Loaded successfully. No imported files were returned.</p>}
        <section aria-label="Preferred audio filter" className="mb-5 rounded-[var(--radius-card)] border border-outline-variant/30 bg-surface-container-low p-4">
          <h2 className="mb-1 text-sm font-semibold text-on-surface">Preferred audio languages <span className="font-normal text-on-surface-variant">({selected.length ? `${filtered.missing.length} missing${filtered.unknown.length ? `, ${filtered.unknown.length} unknown audio` : ""}` : "select one or more"})</span></h2>
          <p className="mb-3 text-xs text-on-surface-variant">A file is hidden if any audio tag matches a selected language.</p>
          <div className="flex flex-wrap gap-2">{languageOptions.map(([language, count]) => <label key={language} className={`inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm ${selected.includes(language) ? "border-primary/50 bg-primary/15 text-primary" : "border-outline-variant/40 text-on-surface-variant"}`}><input type="checkbox" checked={selected.includes(language)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, language] : current.filter((value) => value !== language))} />{language}<span className="opacity-70">{count}</span></label>)}</div>
        </section>
        {selected.length > 0 && <div className="space-y-5">
          {visibleData.type === "sonarr" && visibleGroupKeys.length > 0 && <div>
            <button type="button" onClick={toggleAllGroups} className="rounded-[var(--radius-button)] border border-outline-variant/50 bg-surface-container px-3 py-2 text-sm text-on-surface">{allGroupsOpen ? "Collapse All" : "Expand All"}</button>
          </div>}
          <section aria-label="Missing preferred audio" className="space-y-2">
            <div>
              <h2 className="text-base font-semibold text-on-surface">Missing preferred audio <span className="font-normal text-on-surface-variant">({filtered.missing.length})</span></h2>
              <p className="text-xs text-on-surface-variant">Files with usable audio tags that do not include any selected preferred language.</p>
            </div>
            {filtered.missing.length ? <GroupedRows groups={filteredGroups} type={visibleData.type} section="missing" openGroups={openGroups} onToggleGroup={setGroupOpen} audioSummaries={audioSummaries} /> : <p className="text-sm text-on-surface-variant">{visibleData.complete ? "No imported files are missing the selected preferred languages." : "No loaded files are missing the selected preferred languages."}</p>}
          </section>
          <section aria-label="Unknown audio" className="space-y-2">
            <div>
              <h2 className="text-base font-semibold text-on-surface">Unknown audio <span className="font-normal text-on-surface-variant">({filtered.unknown.length})</span></h2>
              <p className="text-xs text-on-surface-variant">Files with no usable audio language metadata. These are not counted as missing preferred audio.</p>
            </div>
            {filtered.unknown.length ? <GroupedRows groups={unknownGroups} type={visibleData.type} section="unknown" openGroups={openGroups} onToggleGroup={setGroupOpen} audioSummaries={audioSummaries} /> : <p className="text-sm text-on-surface-variant">No {visibleData.complete ? "imported" : "loaded"} files have unknown audio metadata.</p>}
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

type AudioSummary = { languages: string[]; unknownAudio: boolean };

function summarizeAudioByGroup(data: Data | null): Map<string, AudioSummary> {
  const summaries = new Map<string, AudioSummary>();
  if (data?.type !== "sonarr") return summaries;
  const accumulated = new Map<string, { languages: Set<string>; unknownAudio: boolean }>();
  for (const row of data.rows) {
    const groupId = row.groupId;
    if (!groupId || !groupId.trim()) continue;
    const summary = accumulated.get(groupId) ?? { languages: new Set<string>(), unknownAudio: false };
    const known = (Array.isArray(row.languages) ? row.languages : []).filter((language) => Boolean(language) && language !== UNKNOWN_AUDIO);
    if (known.length === 0) summary.unknownAudio = true;
    for (const language of known) summary.languages.add(language);
    accumulated.set(groupId, summary);
  }
  for (const [groupId, summary] of accumulated) {
    summaries.set(groupId, {
      languages: [...summary.languages].sort((a, b) => a.localeCompare(b)),
      unknownAudio: summary.unknownAudio,
    });
  }
  return summaries;
}

function GroupedRows({ groups, type, section, openGroups, onToggleGroup, audioSummaries }: { groups: Array<[string, ArrLanguageRow[]]>; type: Data["type"]; section: "missing" | "unknown"; openGroups: Record<string, boolean>; onToggleGroup: (key: string, open: boolean) => void; audioSummaries: Map<string, AudioSummary> }) {
  return <div className="space-y-2">{groups.map(([groupId, rows]) => {
    const key = `${section}:${groupId}`;
    const isOpen = Boolean(openGroups[key]);
    const audioSummary = type === "sonarr" && rows[0]?.groupId === groupId ? audioSummaries.get(groupId) : undefined;
    return type === "sonarr" ? (
      <details key={groupId} open={isOpen} onToggle={(event) => onToggleGroup(key, event.currentTarget.open)} className="rounded-[var(--radius-card)] border border-outline-variant/30 bg-surface-container-low">
        <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-3 font-semibold text-on-surface">
          <span className="min-w-0 max-w-full break-words">{rows[0].group} <span className="text-sm font-normal text-on-surface-variant">({rows.length})</span></span>
          <a href={rows[0].href} target="_blank" rel="noreferrer" className="min-w-0 max-w-full break-words text-xs font-medium text-primary hover:underline" onClick={(event) => event.stopPropagation()}>Open in Sonarr</a>
          {!isOpen && audioSummary && (
            <span className="flex basis-full min-w-0 flex-wrap items-center gap-1.5 font-normal" title="Audio language tags found across the indexed files for this series">
              <span className="text-xs text-on-surface-variant">Audio across episodes</span>
              {audioSummary.languages.map((language) => (
                <span key={language} className="min-w-0 max-w-full break-words rounded-full border border-outline-variant/40 px-2 py-0.5 text-xs text-on-surface-variant">{language}</span>
              ))}
              {audioSummary.unknownAudio && (
                <span className="min-w-0 max-w-full break-words rounded-full border border-outline-variant/40 px-2 py-0.5 text-xs text-on-surface-variant">Unknown audio</span>
              )}
            </span>
          )}
        </summary>
        <div className="divide-y divide-outline-variant/20 border-t border-outline-variant/20">{rows.map((row) => <Row key={row.id} row={row} />)}</div>
      </details>
    ) : rows.map((row) => <article key={row.id} className="rounded-[var(--radius-card)] border border-outline-variant/30 bg-surface-container-low"><Row row={row} /></article>);
  })}</div>;
}

function Row({ row }: { row: ArrLanguageRow }) {
  return <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"><a href={row.href} target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">{row.title}</a><div className="flex flex-wrap gap-1.5">{row.languages.map((language) => <span key={language} className="rounded-full border border-outline-variant/40 px-2 py-0.5 text-xs text-on-surface-variant">{language}</span>)}</div></div>;
}
