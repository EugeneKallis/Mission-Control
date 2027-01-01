"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@/components/toast-provider";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { BlFinderConfigBar } from "./bl-finder-config-bar";
import { BlFinderRow } from "./bl-finder-row";
import { ClearAllResultsButton } from "./clear-all-results-button";
import type {
  BlFinderConfig,
  BlFinderStatus,
  BlFinderRow as BlFinderRowType,
} from "./bl-finder-types";

/**
 * BL Finder — auto-populated list of media-file readability checks.
 *
 * The page polls /api/bl-finder (rows) and /api/bl-finder/status
 * (worker heartbeat) every 5s while visible. Config at the top bar
 * writes through to /api/bl-finder/config (PUT); the worker reads
 * the same row on its next tick, so edits take effect within
 * `intervalSec` without a restart.
 */
export function BlFinderPage() {
  const toast = useToast();
  const blFinderFetch = useCallback((url: string, init: RequestInit = {}) => fetch(url, { ...init, cache: "no-store" }), []);

  const [rows, setRows] = useState<BlFinderRowType[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [status, setStatus] = useState<BlFinderStatus | null>(null);
  const [config, setConfig] = useState<BlFinderConfig | null>(null);
  const [pathUnavailable, setPathUnavailable] = useState(false);
  const [mediaDirs, setMediaDirs] = useState<string[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [logEntries, setLogEntries] = useState<{ t: number; level: string; msg: string }[]>([]);

  const [statusFilter, setStatusFilter] = useState<string>("");
  const [mediaDirFilter, setMediaDirFilter] = useState<string>("");
  const toggleStatusFilter = (nextStatus: string) => {
    setStatusFilter((current) => current === nextStatus ? "" : nextStatus);
  };
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [recheckQueued, setRecheckQueued] = useState(false);
  const recheckRequestedAtRef = useRef<number | null>(null);

  const [deleteCandidate, setDeleteCandidate] = useState<BlFinderRowType | null>(null);
  const [timeoutDeleteCandidate, setTimeoutDeleteCandidate] = useState<BlFinderRowType | null>(null);
  const [singleDeleteSending, setSingleDeleteSending] = useState(false);
  const singleDeleteInFlight = useRef(false);
  const [deleteAllOpen, setDeleteAllOpen] = useState(false);
  const [deletingAll, setDeletingAll] = useState(false);

  // ── Fetchers (ref-stable for the polling effect) ────────────────────
  const autoFilterApplied = useRef(false);
  const fetchRowsRef = useRef<() => Promise<void>>(async () => {});
  const fetchRows = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set("status", statusFilter);
      if (mediaDirFilter) params.set("mediaDir", mediaDirFilter);
      if (search) params.set("search", search);
      const res = await blFinderFetch(`/api/bl-finder?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        rows: BlFinderRowType[];
        total: number;
        counts: Record<string, number>;
      };
      // Sort checking rows to the top so currently-scanned files are always visible.
      const sorted = [...data.rows].sort((a, b) => {
        if (a.status === "checking" && b.status !== "checking") return -1;
        if (b.status === "checking" && a.status !== "checking") return 1;
        return 0;
      });
      setRows(sorted);
      setTotal(data.total);
      setCounts(data.counts);
    } catch (err) {
      console.error("Failed to fetch bl-finder rows:", err);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, mediaDirFilter, search, blFinderFetch]);
  useEffect(() => { fetchRowsRef.current = fetchRows; }, [fetchRows]);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await blFinderFetch("/api/bl-finder/status");
      if (!res.ok) return;
      const data = (await res.json()) as BlFinderStatus;
      const requestedAt = recheckRequestedAtRef.current;
      const recheckFinished = requestedAt !== null && !data.running && data.lastPassAt !== null && data.setAt >= requestedAt;
      const recheckTimedOut = requestedAt !== null && Date.now() - requestedAt > 120_000;
      if (recheckFinished || recheckTimedOut) {
        recheckRequestedAtRef.current = null;
        setRecheckQueued(false);
      }
      setStatus(data);
    } catch { /* ignore */ }
  }, [blFinderFetch]);

  const fetchConfig = useCallback(async () => {
    try {
      const res = await blFinderFetch("/api/bl-finder/config");
      if (!res.ok) return;
      const data = (await res.json()) as {
        config: BlFinderConfig;
        defaults: BlFinderConfig;
        pathAvailability?: { available: boolean };
      };
      setConfig(data.config);
      setPathUnavailable(data.pathAvailability?.available === false);
    } catch { /* ignore */ }
  }, [blFinderFetch]);

  const fetchLog = useCallback(async () => {
    try {
      const res = await blFinderFetch("/api/bl-finder/log?n=100");
      if (!res.ok) return;
      const data = (await res.json()) as { entries: { t: number; level: string; msg: string }[] };
      setLogEntries(data.entries);
    } catch { /* ignore */ }
  }, [blFinderFetch]);

  // Derive the media-dir filter list from the row set so the dropdown
  // reflects what's actually in the DB.
  useEffect(() => {
    const set = new Set<string>();
    for (const r of rows) if (r.mediaDir) set.add(r.mediaDir);
    setMediaDirs(Array.from(set).sort());
  }, [rows]);

  // ── Initial load ────────────────────────────────────────────────────
  useEffect(() => {
    void fetchRows();
    void fetchStatus();
    void fetchConfig();
  }, [fetchRows, fetchStatus, fetchConfig]);

  // Auto-apply "broken" filter on first render when broken items exist.
  // Once the user touches the filter, this never fires again.
  useEffect(() => {
    if (autoFilterApplied.current) return;
    if (counts.broken && counts.broken > 0) {
      setStatusFilter("broken");
      autoFilterApplied.current = true;
    } else if (!loading && counts.broken === 0) {
      // No broken items — mark as applied so future poll bumps don't override.
      autoFilterApplied.current = true;
    }
  }, [counts.broken, loading]);

  // Fetch log when the panel is opened.
  useEffect(() => {
    if (showLog) void fetchLog();
  }, [showLog, fetchLog]);

  // ── Re-fetch rows when filters change ───────────────────────────────
  useEffect(() => {
    void fetchRowsRef.current();
  }, [statusFilter, mediaDirFilter, search]);

  // ── Polling (2s while worker is running, 5s idle) ───────────────────
  useEffect(() => {
    const interval = status?.running ? 2000 : recheckQueued ? 1000 : 5000;
    let cancelled = false;
    const tick = async () => {
      if (document.hidden) return;
      await Promise.all([fetchRowsRef.current(), fetchStatus()]);
    };
    const rowsId = setInterval(() => { void tick(); }, interval);
    const onVis = () => { if (!document.hidden) void tick(); };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      clearInterval(rowsId);
      document.removeEventListener("visibilitychange", onVis);
      void cancelled;
    };
  }, [fetchStatus, recheckQueued, status?.running]);

  // Poll log every 3s when panel is open.
  useEffect(() => {
    if (!showLog) return;
    const id = setInterval(() => { void fetchLog(); }, 3000);
    return () => clearInterval(id);
  }, [showLog, fetchLog]);

  // ── Actions ─────────────────────────────────────────────────────────
  const recheckAll = useCallback(async () => {
    recheckRequestedAtRef.current = Date.now();
    try {
      const res = await blFinderFetch("/api/bl-finder/recheck", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: statusFilter || undefined,
          mediaDir: mediaDirFilter || undefined,
          search: search || undefined,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { updated: number };
      if (data.updated > 0) {
        setRecheckQueued(true);
        // The worker is woken by the API, but this makes the UI poll at
        // 1s immediately instead of waiting for the idle 5s interval.
        setStatus((current) => current ? { ...current, running: true } : current);
      } else {
        recheckRequestedAtRef.current = null;
      }
      toast.showToast(`Recheck queued for ${data.updated} file(s)`, "success");
      await fetchRows();
    } catch (err) {
      recheckRequestedAtRef.current = null;
      setRecheckQueued(false);
      toast.showToast("Failed to queue recheck", "error");
    }
  }, [statusFilter, mediaDirFilter, search, toast, fetchRows, blFinderFetch]);

  const triggerScan = useCallback(async () => {
    try {
      const res = await blFinderFetch("/api/bl-finder/trigger-scan", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { updated: number };
      toast.showToast(`Discovery queued for ${data.updated} file(s)`, "success");
      await fetchRows();
    } catch (err) {
      toast.showToast("Failed to trigger scan", "error");
    }
  }, [toast, fetchRows, blFinderFetch]);

  const deleteAll = useCallback(async () => {
    setDeletingAll(true);
    try {
      const body: Record<string, string> = {};
      if (mediaDirFilter) body.mediaDir = mediaDirFilter;
      if (search) body.search = search;
      const res = await blFinderFetch("/api/bl-finder/delete-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        deleted: number;
        total: number;
        results: { filePath: string; deleted: boolean; error?: string }[];
      };
      const errors = data.results.filter((r) => !r.deleted);
      if (errors.length === 0) {
        toast.showToast(
          `Removed ${data.deleted} broken file${data.deleted === 1 ? "" : "s"}`,
          "success",
        );
      } else {
        const firstErr = errors[0]?.error ?? "unknown";
        toast.showToast(
          `Removed ${data.deleted}/${data.total} — ${errors.length} skipped or failed: ${firstErr}`,
          "error",
        );
        console.warn("Delete-all failures:", errors);
      }
      setDeleteAllOpen(false);
      void fetchRows();
    } catch (err) {
      toast.showToast("Delete-all failed", "error");
      void fetchRows();
    } finally {
      setDeletingAll(false);
    }
  }, [mediaDirFilter, toast, fetchRows, blFinderFetch]);

  const recheckOne = useCallback(async (id: number) => {
    const existing = rows.find((row) => row.id === id);
    if (existing && existing.status !== "checking") {
      setRows((current) => current.map((row) => row.id === id ? { ...row, status: "checking" } : row));
      setCounts((current) => ({
        ...current,
        [existing.status]: Math.max(0, (current[existing.status] ?? 0) - 1),
        checking: (current.checking ?? 0) + 1,
      }));
    }
    try {
      const res = await blFinderFetch(`/api/bl-finder/recheck/${id}`, { method: "POST" });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? `HTTP ${res.status}`);
      }
      toast.showToast("Rechecked", "success");
      await fetchRows();
    } catch (err) {
      toast.showToast(
        err instanceof Error ? err.message : "Recheck failed",
        "error",
      );
    }
  }, [rows, toast, fetchRows, blFinderFetch]);

  const ignoreOne = useCallback(async (id: number) => {
    try {
      const res = await blFinderFetch(`/api/bl-finder/ignore/${id}`, { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { isIgnored: boolean };
      toast.showToast(data.isIgnored ? "Ignored" : "Un-ignored", "success");
      await fetchRows();
    } catch (err) {
      toast.showToast("Failed to toggle ignore", "error");
    }
  }, [toast, fetchRows, blFinderFetch]);

  const deleteOne = useCallback(async (row: BlFinderRowType, deleteAnyway = false) => {
    if (singleDeleteInFlight.current) return;
    singleDeleteInFlight.current = true;
    setSingleDeleteSending(true);
    const shortPath = row.filePath.split("/").pop() ?? row.id.toString();

    // Optimistically remove the row from the visible list immediately.
    setRows((prev) => prev.filter((r) => r.id !== row.id));
    setDeleteCandidate(null);

    try {
      const res = await blFinderFetch(`/api/bl-finder/delete/${row.id}`, {
        method: "POST",
        ...(deleteAnyway ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deleteAnyway: true, filePath: row.filePath, errorMessage: row.errorMessage }),
        } : {}),
      });
      const data = await res.json().catch(() => ({})) as { code?: string; error?: string };
      if (!res.ok) {
        if (!deleteAnyway && data.code === "repeat_timeout_confirmation_required") {
          setTimeoutDeleteCandidate(row);
          void fetchRows();
          return;
        }
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setTimeoutDeleteCandidate(null);
      toast.showToast(`Removed ${shortPath}`, "success");
      // Re-fetch in the background to sync with the server.
      void fetchRows();
    } catch (err) {
      toast.showToast(
        err instanceof Error ? err.message : "Delete failed",
        "error",
      );
      // Restore the row by re-fetching so optimistically-removed rows
      // that failed come back.
      void fetchRows();
    } finally {
      singleDeleteInFlight.current = false;
      setSingleDeleteSending(false);
    }
  }, [toast, fetchRows, blFinderFetch]);

  // ── Derived ─────────────────────────────────────────────────────────
  const lastPassDisplay = useMemo(() => {
    if (config && !config.enabled) return "paused";
    if (!status?.lastPassAt) return "never";
    const ms = Date.now() - status.lastPassAt;
    if (ms < 60_000) return `${Math.floor(ms / 1000)}s ago`;
    if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ago`;
    return `${Math.floor(ms / 3_600_000)}h ago`;
  }, [config?.enabled, status?.lastPassAt]);

  /** Format a unix ms timestamp for the log. */
  const formatLogTime = useCallback((t: number) => {
    const d = new Date(t);
    return d.toLocaleTimeString("en-US", { hour12: false });
  }, []);

  return (
    <div
      className="w-full min-w-0 max-w-[1400px] mx-auto relative flex flex-col h-full overflow-y-auto overflow-x-hidden"
    >
      {/* ── Header ──────────────────────────────────────────────── */}
      <div className="pt-5 pb-2 flex-shrink-0">
        <div className="flex items-center justify-between mb-4 px-4">
          <div>
            <h1
              className="text-2xl font-bold tracking-tight text-[var(--color-on-surface)]"
              style={{ fontFamily: "'Space Grotesk', system-ui, sans-serif" }}
            >
              BL Finder
            </h1>
            <p className="text-xs italic mt-1" style={{ color: "var(--color-on-surface-variant)" }}>
              Media file readability checks. Scans stay inside the active Zurg mount.
            </p>
          </div>
        </div>

        {/* ── Status bar ────────────────────────────────────────── */}
        {status && config && (
          <div
            className="flex flex-wrap items-start gap-x-6 gap-y-1 px-4 py-2 mb-3 text-[11px] font-mono"
            style={{
              background: "#1A1919",
              border: "1px solid var(--color-border)",
              color: "var(--color-on-surface-variant)",
            }}
          >
            {/* Worker state */}
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              {status.running ? (
                <>
                  <span className="inline-block w-2 h-2 rounded-full bg-[var(--color-primary-fixed)] animate-pulse" />
                  <span style={{ color: "var(--color-primary-fixed)" }}>Checking…</span>
                </>
              ) : config.enabled ? (
                <>
                  <span className="inline-block w-2 h-2 rounded-full bg-[var(--color-primary-fixed)]" />
                  <span style={{ color: "var(--color-primary-fixed)" }}>Enabled</span>
                  <span className="text-[10px]">(idle)</span>
                </>
              ) : (
                <>
                  <span className="inline-block w-2 h-2 rounded-full" style={{ background: "#6B5B5B" }} />
                  <span style={{ color: "#6B5B5B" }}>Disabled</span>
                </>
              )}
            </span>

            {/* Media root */}
            <span className="inline-flex items-center gap-1 min-w-0 max-w-full">
              <span className="material-symbols-outlined text-[12px] shrink-0">folder</span>
              <span
                className="truncate"
                title={config.scanPath}
              >
                Scanning: {config.scanPath}
              </span>
            </span>

            {/* DB totals */}
            <span className="flex flex-wrap items-center gap-x-1 gap-y-0.5 min-w-0">
              <span className="material-symbols-outlined text-[12px]">database</span>
              <button
                type="button"
                onClick={() => setStatusFilter("")}
                className="cursor-pointer hover:underline focus-visible:outline focus-visible:outline-1"
                aria-pressed={!statusFilter}
                title="Show all statuses"
              >
                {total.toLocaleString()} total
              </button>
              {([
                ["broken", "#FFB4AB"],
                ["pending", "var(--color-on-surface-variant)"],
                ["checking", "var(--color-primary-fixed)"],
                ["ok", "rgba(86, 255, 167, 0.7)"],
              ] as const).map(([value, color]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => toggleStatusFilter(value)}
                  className="cursor-pointer hover:underline focus-visible:outline focus-visible:outline-1"
                  style={{ color }}
                  aria-pressed={statusFilter === value}
                  title={`Filter by ${value}`}
                >
                  · {(counts[value] ?? 0).toLocaleString()} {value}
                </button>
              ))}
            </span>

            {/* Last pass */}
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span className="material-symbols-outlined text-[12px]">schedule</span>
              <span>pass: {lastPassDisplay}</span>
              {status.processed > 0 && (
                <span>
                  · {status.ok} ok / {status.broken} broken
                </span>
              )}
            </span>

            {/* Error if any */}
            {status.error && (
              <span className="inline-flex items-center gap-1 whitespace-nowrap" style={{ color: "#FFB4AB" }}>
                <span className="material-symbols-outlined text-[12px]">error</span>
                <span>{status.error}</span>
              </span>
            )}
            {/* Log toggle */}
            <button
              type="button"
              onClick={() => setShowLog((v) => !v)}
              className="inline-flex items-center gap-1 whitespace-nowrap ml-auto cursor-pointer hover:text-[var(--color-on-surface)] transition-colors"
              style={{ color: showLog ? "var(--color-primary-fixed)" : "var(--color-on-surface-variant)" }}
            >
              <span className="material-symbols-outlined text-[12px]">
                {showLog ? "expand_less" : "article"}
              </span>
              <span className="text-[10px] uppercase tracking-wider font-semibold">
                {showLog ? "Hide log" : "Log" + (logEntries.length > 0 ? " (" + logEntries.length + ")" : "")}
              </span>
            </button>
          </div>
          )}

          {showLog && (
            <div
              className="mt-2 px-3 py-2 max-h-[240px] overflow-y-auto"
              style={{
                background: "#151515",
                border: "1px solid var(--color-border)",
              }}
            >
              {logEntries.length === 0 ? (
                <p className="text-[11px] italic" style={{ color: "#5A6B5E" }}>
                  No log entries yet.
                </p>
              ) : (
                <div className="space-y-0.5">
                  {logEntries.map((e, i) => (
                    <div
                      key={i}
                      className="flex items-start gap-2 text-[11px] font-mono leading-relaxed"
                      style={{ color: e.level === "error" ? "#FFB4AB" : e.level === "warn" ? "#FFD680" : "var(--color-on-surface-variant)" }}
                    >
                      <span className="shrink-0" style={{ color: "#5A6B5E" }}>
                        {formatLogTime(e.t)}
                      </span>
                      <span className="shrink-0 text-[10px] uppercase tracking-wider" style={{ opacity: 0.6 }}>
                        [{e.level}]
                      </span>
                      <span className="break-all">{e.msg}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

        {/* ── Config bar ────────────────────────────────────────── */}
        {config && (
          <>
            {pathUnavailable && <div role="alert" className="mx-4 mb-2 px-3 py-2 text-xs" style={{ color: "#FFD680", border: "1px solid #8A6D2F" }}>The saved scan path is unavailable or invalid. Set a valid path under the active Zurg mount to resume scanning.</div>}
            <BlFinderConfigBar config={config} onSaved={(c) => { setConfig(c); setPathUnavailable(false); }} blFinderFetch={blFinderFetch} />
          </>
        )}

        {/* ── Filters + actions ─────────────────────────────────── */}
        <div
          className="flex flex-wrap items-center gap-2 px-4 pb-3"
          style={{ borderBottom: "1px solid var(--color-border)" }}
        >
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2 py-1.5 text-xs rounded-none"
            style={{ background: "var(--color-surface-container)", color: "var(--color-on-surface)", border: "1px solid var(--color-border)" }}
          >
            <option value="">All statuses</option>
            <option value="pending">Pending</option>
            <option value="checking">Checking</option>
            <option value="ok">OK</option>
            <option value="broken">Broken</option>
          </select>
          <select
            value={mediaDirFilter}
            onChange={(e) => setMediaDirFilter(e.target.value)}
            className="px-2 py-1.5 text-xs rounded-none"
            style={{ background: "var(--color-surface-container)", color: "var(--color-on-surface)", border: "1px solid var(--color-border)" }}
          >
            <option value="">All media dirs</option>
            {mediaDirs.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setSearch(searchInput);
            }}
            className="flex items-center gap-1"
          >
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search path…"
              className="px-2 py-1.5 text-xs rounded-none w-48"
              style={{ background: "var(--color-surface-container)", color: "var(--color-on-surface)", border: "1px solid var(--color-border)" }}
            />
          </form>

          <div className="flex-1" />

          {/* Status counts */}
          {(["pending", "checking", "ok", "broken"] as const).map((s) => (
            <button
              key={s}
              type="button"
              className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-mono rounded-none cursor-pointer"
              style={{
                background: "var(--color-surface-container)",
                color: statusFilter === s ? "var(--color-on-surface)" : "var(--color-on-surface-variant)",
                border: "1px solid var(--color-border)",
              }}
              onClick={() => toggleStatusFilter(s)}
              aria-pressed={statusFilter === s}
            >
              {s}: {counts[s] ?? 0}
            </button>
          ))}

          <button
            onClick={() => void triggerScan()}
            className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-none"
            style={{
              background: "var(--color-surface-container)",
              color: "var(--color-on-surface)",
              border: "1px solid var(--color-border)",
            }}
          >
            <span className="material-symbols-outlined text-sm">refresh</span>
            Discover
          </button>
          <button
            onClick={() => void recheckAll()}
            className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-none"
            style={{
              background: "linear-gradient(135deg, var(--color-success), var(--color-primary))",
              color: "#002110",
            }}
          >
            <span className="material-symbols-outlined text-sm">restart_alt</span>
            Recheck all
          </button>
          {(counts.broken ?? 0) > 0 && (
            <button
              onClick={() => setDeleteAllOpen(true)}
              className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-none"
              style={{
                background: "#3D1F1F",
                color: "#FFB4AB",
                border: "1px solid rgba(255, 180, 171, 0.25)",
              }}
            >
              <span className="material-symbols-outlined text-sm">delete_sweep</span>
              Delete broken{mediaDirFilter ? ` in "${mediaDirFilter}" (${counts.broken ?? 0})` : ` (${counts.broken ?? 0})`}
            </button>
          )}
          <ClearAllResultsButton
            disabled={!config || config.enabled || !status || status.running || (counts.checking ?? 0) > 0}
            blFinderFetch={blFinderFetch}
            onFinished={fetchRows}
          />
        </div>
      </div>

      {/* ── Rows ──────────────────────────────────────────────────── */}
      <div className="px-4 py-3">
        {loading ? (
          <p className="text-center py-12 italic" style={{ color: "var(--color-on-surface-variant)" }}>Loading…</p>
        ) : rows.length === 0 ? (
          <p className="text-center py-12 italic" style={{ color: "var(--color-on-surface-variant)" }}>
            {statusFilter || mediaDirFilter || search
              ? "No files match the current filters."
              : "No files yet. Click 'Discover' to walk the media dirs, or wait for the next worker tick."}
          </p>
        ) : (
          <div className="space-y-2">
            {rows.map((r) => (
              <BlFinderRow
                key={r.id}
                row={r}
                onRecheck={(id) => void recheckOne(id)}
                onIgnore={(id) => void ignoreOne(id)}
                onDelete={(row) => setDeleteCandidate(row)}
              />
            ))}
          </div>
        )}
        {total > rows.length && (
          <p className="text-center text-xs italic mt-4" style={{ color: "var(--color-on-surface-variant)" }}>
            Showing {rows.length} of {total}
          </p>
        )}
      </div>

      <ConfirmDialog
        open={deleteCandidate !== null}
        onClose={() => setDeleteCandidate(null)}
        onConfirm={() => { if (deleteCandidate) void deleteOne(deleteCandidate); }}
        title="Delete broken file?"
        icon="delete"
        confirmLabel="Delete"
        variant="danger"
      >
        <div className="space-y-2 text-sm text-on-surface-variant">
          <p>
            This permanently removes the exact listed broken file and its database row. Local Zurg files are removed; virtual Zurg entries are hidden when unlinked. No directory or torrent is removed.
          </p>
          {deleteCandidate && (
            <pre
              className="text-[11px] font-mono p-2 rounded-none overflow-x-auto"
              style={{ background: "#1A1919", color: "#FFB4AB" }}
            >
              {deleteCandidate.filePath}
            </pre>
          )}
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={timeoutDeleteCandidate !== null}
        onClose={() => setTimeoutDeleteCandidate(null)}
        onConfirm={() => { if (timeoutDeleteCandidate) void deleteOne(timeoutDeleteCandidate, true); }}
        title="Delete Anyway?"
        icon="warning"
        confirmLabel={singleDeleteSending ? "Deleting…" : "Delete Anyway"}
        variant="danger"
      >
        <div className="space-y-2 text-sm text-on-surface-variant">
          <p>A repeat ffprobe timeout is not proof that this file is broken. If you continue, the exact listed local Zurg file will be permanently removed. This cannot be undone.</p>
          {timeoutDeleteCandidate && <pre className="text-[11px] font-mono p-2 rounded-none overflow-x-auto" style={{ background: "#1A1919", color: "#FFB4AB" }}>{timeoutDeleteCandidate.filePath}</pre>}
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={deleteAllOpen}
        onClose={() => setDeleteAllOpen(false)}
        onConfirm={() => void deleteAll()}
        title="Delete broken files?"
        icon="delete_sweep"
        confirmLabel={deletingAll ? "Deleting…" : "Delete broken"}
        variant="danger"
      >
        <div className="space-y-3 text-sm">
          <p style={{ color: "#FFB4AB" }}>
            This permanently removes exact listed broken files and their database rows
            {mediaDirFilter ? ` in "${mediaDirFilter}"` : " across all media directories"}.
            Local Zurg files are removed; virtual Zurg entries are hidden when unlinked. No directories or torrents are removed.
          </p>
          <p className="text-xs italic" style={{ color: "var(--color-on-surface-variant)" }}>
            Files that are not currently broken (status "ok", "pending",
            or "checking") are skipped. Ignored rows are also skipped.
          </p>

        </div>
      </ConfirmDialog>
    </div>
  );
}
