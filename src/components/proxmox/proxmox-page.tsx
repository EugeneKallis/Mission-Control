"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NodeCard, matchNodeQuery, type GuestRestartRequest } from "./node-card";
import { EndpointSettings } from "./endpoint-settings";
import { PveThresholdsModal } from "./pve-thresholds-modal";
import { DEFAULT_PVE_THRESHOLDS, buildThresholds, countPveAlerts, nodeHasBreach, type PveThresholds } from "@/lib/pve-alerts";
import { useToast } from "@/components/toast-provider";
import type { PveClusterStatus, PveNodeDetail, PveEndpointConfig, PveRawNodeSnapshot } from "./proxmox-types";

const LXC_PINS_KEY = "mission-control:lxc-pins:v1";
function readLxcPins(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(LXC_PINS_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((pin): pin is string => typeof pin === "string") : [];
  } catch {
    return [];
  }
}

/** Convert a raw API node snapshot to the UI detail shape */
function detailFromApi(node: PveRawNodeSnapshot): PveNodeDetail {
  return {
    node: {
      node: node.node,
      status: node.status,
      cpu: node.cpu,
      maxcpu: node.maxcpu,
      mem: node.mem,
      maxmem: node.maxmem,
      disk: node.disk,
      maxdisk: node.maxdisk,
      uptime: node.uptime,
    },
    vms: (node.vms || []).map((vm) => ({ ...vm, type: "vm" as const })),
    containers: (node.containers || []).map((ct) => ({ ...ct, type: "lxc" as const })),
    storage: (node.storage || []).map((s) => ({
      storage: s.storage,
      type: s.type,
      total: s.total ?? 0,
      used: s.used ?? 0,
      avail: s.avail ?? 0,
    })),
  };
}

function EndpointStatusPill({ online }: { online: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold rounded-full ${
      online ? "bg-success/20 text-success" : "bg-error/20 text-error"
    }`}>
      <span className={`w-1.5 h-1.5 rounded-full ${online ? "bg-success" : "bg-error"}`} />
      {online ? "Online" : "Offline"}
    </span>
  );
}

export function ProxmoxPage() {
  const toast = useToast();
  const [status, setStatus] = useState<PveClusterStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [restartStates, setRestartStates] = useState<Record<string, { state: "running" | "success" | "failed" | "unknown"; historyId?: number; guestName: string }>>({});
  const activeRestarts = useRef(new Map<string, AbortController>());
  const ambiguousRestarts = useRef(new Set<string>());
  const mounted = useRef(false);
  const [endpoints, setEndpoints] = useState<PveEndpointConfig[]>([]);
  const [configOpen, setConfigOpen] = useState(false);
  const [thresholdsOpen, setThresholdsOpen] = useState(false);
  const [thresholds, setThresholds] = useState<PveThresholds>(DEFAULT_PVE_THRESHOLDS);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [lxcPins, setLxcPins] = useState<string[]>(() => readLxcPins());
  const [breachOnly, setBreachOnly] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/pve/status");
      if (!res.ok) {
        if (res.status === 500) throw new Error("Server error");
        const err = await res.json().catch(() => ({ error: "Unknown error" }));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const json: PveClusterStatus = await res.json();
      setStatus(json);
      setLastUpdated(json.fetchedAt ? new Date(json.fetchedAt).toLocaleString() : null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchEndpoints = useCallback(async () => {
    try {
      const res = await fetch("/api/pve/endpoints");
      if (res.ok) {
        setEndpoints(await res.json());
      }
    } catch {
      // non-critical
    }
  }, []);

  const fetchThresholds = useCallback(async () => {
    try {
      const res = await fetch("/api/pve/thresholds");
      if (res.ok) {
        const data = (await res.json()) as { config?: PveThresholds };
        setThresholds(buildThresholds(data.config));
      }
    } catch {
      // non-critical
    }
  }, []);

  // Fetch on mount
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; activeRestarts.current.forEach((controller) => controller.abort()); activeRestarts.current.clear(); };
  }, []);

  useEffect(() => {
    fetchStatus();
    fetchEndpoints();
    fetchThresholds();
  }, [fetchStatus, fetchEndpoints, fetchThresholds]);

  const updateLxcPins = useCallback((next: string[]) => {
    setLxcPins(next);
    try { localStorage.setItem(LXC_PINS_KEY, JSON.stringify(next)); } catch { /* storage may be blocked */ }
  }, []);

  // Poll status every 30s
  useEffect(() => {
    const interval = setInterval(fetchStatus, 30_000);
    return () => clearInterval(interval);
  }, [fetchStatus]);

  // ── Render helpers ──────────────────────────────────────────────────────

  const hasEndpoints = status && status.endpoints.length > 0;
  const totalVMs = hasEndpoints
    ? status.endpoints.reduce(
        (sum, ep) => sum + ep.nodes.reduce((s, n) => s + n.vms.length, 0), 0
      )
    : 0;
  const totalLXC = hasEndpoints
    ? status.endpoints.reduce(
        (sum, ep) => sum + ep.nodes.reduce((s, n) => s + n.containers.length, 0), 0
      )
    : 0;
  const totalEndpoints = hasEndpoints ? status.endpoints.length : endpoints.length;
  const pinnedLxc = useMemo(() => (status?.endpoints ?? []).flatMap((ep) => ep.nodes.flatMap((node) =>
    node.containers.filter((guest) => lxcPins.includes(`${ep.id}:${guest.vmid}`))
      .map((guest) => ({ ep, node, guest, endpointName: endpoints.find((item) => item.id === ep.id)?.name ?? ep.name })),
  )), [status, endpoints, lxcPins]);

  const toggleLxcPin = useCallback((endpointId: number, vmid: number) => {
    const id = `${endpointId}:${vmid}`;
    updateLxcPins(lxcPins.includes(id) ? lxcPins.filter((pin) => pin !== id) : [...lxcPins, id]);
  }, [lxcPins, updateLxcPins]);
  const breachCount = hasEndpoints ? countPveAlerts(status.endpoints, thresholds).count : 0;
  const showBreachFilter = hasEndpoints && breachCount > 0;

  // Global type-to-search: when focus is outside an editable field, printable
  // keystrokes are redirected to the live search input so the user can start
  // filtering without first clicking the box.
  useEffect(() => {
    if (!hasEndpoints) return;
    const input = searchInputRef.current;
    if (!input) return;
    let rafId: number | null = null;

    const isEditable = (el: Element | null): boolean => {
      if (!el || !(el instanceof HTMLElement)) return false;
      const tag = el.tagName.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return true;
      if (el.isContentEditable) return true;
      return false;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore modifier shortcuts and function keys.
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key.length !== 1) return;
      // Don't pull focus out of a modal or away from another editable field.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (isEditable(document.activeElement)) return;
      input.focus();
      e.preventDefault();
      const value = input.value;
      const start = input.selectionStart ?? value.length;
      const end = input.selectionEnd ?? value.length;
      const next = value.slice(0, start) + e.key + value.slice(end);
      setQuery(next);
      // Restore caret after the inserted character on next frame.
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        input.setSelectionRange(start + 1, start + 1);
        rafId = null;
      });
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [hasEndpoints]);

  const handleRefresh = useCallback(() => {
    fetchStatus();
    fetchEndpoints();
    fetchThresholds();
  }, [fetchStatus, fetchEndpoints, fetchThresholds]);

  const handleRestartGuest = useCallback(async (endpointId: number, endpointName: string, guest: GuestRestartRequest) => {
    const key = `${endpointId}:${guest.type}:${guest.vmid}`;
    if (activeRestarts.current.has(key) || ambiguousRestarts.current.has(key)) return;
    const guestType = guest.type === "vm" ? "VM" : "LXC container";
    if (!window.confirm(`Restart ${guestType} ${guest.name} (ID ${guest.vmid}) on endpoint ${endpointName}, node ${guest.node}?`)) return;
    const controller = new AbortController();
    activeRestarts.current.set(key, controller);
    let startAttempted = false;
    let historyId: number | undefined;
    setRestartStates((current) => ({ ...current, [key]: { state: "running", guestName: guest.name } }));
    setActionError(null);

    try {
      const res = await fetch("/api/pve/guests/restart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpointId,
          node: guest.node,
          vmid: guest.vmid,
          type: guest.type,
        }),
      });
      if (!mounted.current) return;
      const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      if (typeof body.macroId !== "number" || !Number.isSafeInteger(body.macroId) || body.macroId <= 0) throw new Error("Invalid macro ID");
      if (!mounted.current) return;
      if (activeRestarts.current.get(key) !== controller || controller.signal.aborted) return;
      startAttempted = true;
      const start = await fetch(`/api/run/${body.macroId}?history=1`, { method: "POST", signal: controller.signal });
      if (!mounted.current || activeRestarts.current.get(key) !== controller || controller.signal.aborted) return;
      const started = await start.json().catch(() => ({ error: `HTTP ${start.status}` }));
      if (!start.ok || typeof started.historyId !== "number" || !Number.isSafeInteger(started.historyId) || started.historyId <= 0) throw new Error(started.error || "Invalid history ID");
      historyId = started.historyId;
      setRestartStates((current) => ({ ...current, [key]: { state: "running", historyId, guestName: guest.name } }));
      const deadline = Date.now() + 120_000;
      const trackingSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
      let terminal: "success" | "failed" | null = null;
      while (Date.now() < deadline && !trackingSignal.aborted) {
        if (!mounted.current || activeRestarts.current.get(key) !== controller || trackingSignal.aborted) return;
        try {
          const historyRes = await fetch(`/api/history/${historyId}`, { signal: trackingSignal });
          if (!historyRes.ok) throw new Error("History unavailable");
          const history = await historyRes.json();
          if (typeof history.id !== "number" || !Number.isSafeInteger(history.id) || history.id !== historyId) throw new Error("History ID mismatch");
          if (["success", "completed"].includes(history.status)) { terminal = "success"; break; }
          if (["failed", "error"].includes(history.status)) { terminal = "failed"; break; }
        } catch { /* retry until the bounded tracking window expires */ }
        if (!terminal && !trackingSignal.aborted) await new Promise<void>((resolve) => setTimeout(resolve, Math.min(1500, Math.max(0, deadline - Date.now()))));
      }
      const result = terminal ?? "unknown";
      if (mounted.current) {
        if (result === "unknown") ambiguousRestarts.current.add(key);
        else ambiguousRestarts.current.delete(key);
        setRestartStates((current) => ({ ...current, [key]: { state: result, historyId, guestName: guest.name } }));
        toast?.showToast(terminal === "success" ? `${guestType} ${guest.name} restarted` : terminal === "failed" ? `Restart failed for ${guest.name}` : `Restart status unknown for ${guest.name}`, terminal === "success" ? "success" : "error");
        if (terminal) void fetchStatus();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (startAttempted) {
        ambiguousRestarts.current.add(key);
        if (mounted.current) setRestartStates((current) => ({ ...current, [key]: { state: "unknown", historyId, guestName: guest.name } }));
      } else {
        if (mounted.current) setRestartStates((current) => { const next = { ...current }; delete next[key]; return next; });
      }
      if (mounted.current && !ambiguousRestarts.current.has(key)) setActionError(message);
      toast?.showToast(ambiguousRestarts.current.has(key) ? `Restart outcome unknown for ${guest.name}` : `Unable to prepare restart: ${message}`, "error");
    } finally {
      activeRestarts.current.delete(key);
      if (mounted.current && activeRestarts.current.get(key) === controller) setRestartStates((current) => current[key]?.state === "running" ? { ...current, [key]: { state: startAttempted ? "unknown" : "failed", historyId, guestName: guest.name } } : current);
    }
  }, [fetchStatus, toast]);

  // ── Search filtering (client-side) ──────────────────────────────────────

  const queryActive = query.trim().length > 0;

  /**
   * Sections visible under the current query and breach-only filter. Empty
   * query → everything. Otherwise a node is kept if it (or its guests/storage)
   * matches. In breach-only mode only nodes with at least one breaching resource
   * are shown. Endpoint sections are kept if their header matches or ≥1 node
   * survives.
   */
  const sections = useMemo(() => {
    if (!status) return [];
    const q = query.trim().toLowerCase();
    const includes = (value: string) => value.toLowerCase().includes(q);
    return status.endpoints
      .map((ep, ei) => {
        const endpointName = endpoints.find((e) => e.apiUrl === ep.apiUrl)?.name ?? ep.apiUrl;
        const nodeDetails = ep.nodes.map(detailFromApi);
        const filtered = breachOnly
          ? nodeDetails.filter((nd) => nodeHasBreach(nd, thresholds))
          : nodeDetails;
        if (!q) {
          return { ep, ei, endpointName, nodeDetails: filtered, endpointMatches: true };
        }
        const endpointMatches = includes(ep.name) || includes(ep.apiUrl) || includes(endpointName);
        const matching = filtered.filter((nd) => {
          const m = matchNodeQuery(q, nd);
          return endpointMatches || m.node || m.vms || m.containers || m.storage;
        });
        return { ep, ei, endpointName, nodeDetails: matching, endpointMatches };
      })
      .filter((s) => s.endpointMatches || s.nodeDetails.length > 0);
  }, [status, endpoints, query, breachOnly, thresholds]);

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 md:px-6 py-5 border-b border-outline-variant/50 bg-surface-low/40 shrink-0">
        <div>
          <h1 className="text-xl font-bold font-display text-on-surface">Proxmox VE</h1>
          <p className="text-xs text-on-surface-variant mt-0.5">
            {hasEndpoints
              ? `${totalEndpoints} endpoint${totalEndpoints !== 1 ? "s" : ""} · ${totalVMs} VM${totalVMs !== 1 ? "s" : ""} · ${totalLXC} container${totalLXC !== 1 ? "s" : ""}`
              : "Virtual environment monitor"}
            {lastUpdated && <span className="ml-2 text-on-surface-variant/60">Last updated: {lastUpdated}</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-[var(--radius-button)] transition-all duration-200 bg-surface-container text-on-surface hover:bg-surface-container-high active:scale-[0.98]"
          >
            <span className="material-symbols-outlined text-sm">refresh</span>
            Refresh
          </button>
          <button
            onClick={() => setThresholdsOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-[var(--radius-button)] transition-all duration-200 bg-surface-container text-on-surface hover:bg-surface-container-high active:scale-[0.98]"
          >
            <span className="material-symbols-outlined text-sm">monitoring</span>
            Thresholds
          </button>
          <button
            onClick={() => setConfigOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-[var(--radius-button)] transition-all duration-200 bg-surface-container text-on-surface hover:bg-surface-container-high active:scale-[0.98]"
          >
            <span className="material-symbols-outlined text-sm">settings</span>
            Manage Servers
          </button>
        </div>
      </div>

      {/* Top-level live search + breach-only filter */}
      {hasEndpoints && (
        <div className="px-6 py-3 border-b border-outline-variant/30 shrink-0">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 max-w-md">
              <span aria-hidden="true" className="material-symbols-outlined text-sm absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant pointer-events-none">
                search
              </span>
              <input
                ref={searchInputRef}
                id="pve-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search nodes, VMs, containers, storage…"
                aria-label="Search Proxmox"
                autoFocus
                className="w-full bg-surface-container-high border border-outline-variant/50 pl-9 pr-9 py-2 text-sm text-on-surface transition-colors focus:border-primary focus:ring-1 focus:ring-primary/30 outline-none rounded-[var(--radius-button)]"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center rounded-full text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-colors"
                >
                  <span aria-hidden="true" className="material-symbols-outlined text-sm">close</span>
                </button>
              )}
            </div>
            {showBreachFilter && (
              <button
                type="button"
                onClick={() => setBreachOnly((prev) => !prev)}
                aria-pressed={breachOnly}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-[var(--radius-button)] transition-all duration-200 active:scale-[0.98] ${
                  breachOnly
                    ? "bg-error/20 text-error border border-error/30 hover:bg-error/30"
                    : "bg-warning/15 text-warning border border-warning/30 hover:bg-warning/25"
                }`}
                aria-label={breachOnly ? "Show all Proxmox resources" : `Show only ${breachCount} breaching resource${breachCount !== 1 ? "s" : ""}`}
              >
                <span aria-hidden="true" className="material-symbols-outlined text-sm">warning</span>
                {breachOnly ? "Show all" : `${breachCount} breach${breachCount !== 1 ? "es" : ""}`}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Surface refresh failures even when stale data remains on screen. */}
      {error && (
        <div className="mx-6 mt-4 px-4 py-3 rounded-[var(--radius-card)] text-sm text-error bg-error/10 border border-error/30 flex items-center gap-2 shrink-0">
          <span className="material-symbols-outlined text-sm">warning</span>
          <span>{status ? `Refresh failed — showing last known status. ${error}` : error}</span>
        </div>
      )}
      {actionError && <div role="alert" className="mx-6 mt-4 px-4 py-3 rounded-[var(--radius-card)] text-sm text-error bg-error/10 border border-error/30">Restart unavailable: {actionError}</div>}
      {Object.entries(restartStates).map(([key, result]) => <div key={key} role={result.state === "running" ? "status" : undefined} aria-live={result.state === "running" ? "polite" : undefined} className={`mx-6 mt-3 px-4 py-3 rounded-[var(--radius-card)] text-sm border ${result.state === "success" ? "text-success bg-success/10 border-success/30" : result.state === "running" ? "text-on-surface-variant bg-surface-container border-outline-variant/30" : "text-error bg-error/10 border-error/30"}`}>
        {result.state === "running" ? <><span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-r-transparent align-[-2px] mr-2" aria-hidden="true" />Restart running for {result.guestName}{result.historyId ? ` (history #${result.historyId})` : "…"}</> : result.state === "success" ? `${result.guestName}: restart completed` : result.state === "failed" ? `${result.guestName}: restart failed` : `${result.guestName}: restart outcome unknown; duplicate restart blocked`}
        {result.historyId && <> · <a className="underline" href={`/history/${result.historyId}`}>View history #{result.historyId}</a></>}
      </div>)}

      {/* Per-endpoint errors — shown alongside data */}
      {hasEndpoints && status.endpoints.some((ep) => !ep.online) && (
        <div className="mx-6 mt-4 space-y-2 shrink-0">
          {status.endpoints.filter((ep) => !ep.online).map((ep) => (
            <div
              key={ep.id}
              className="px-4 py-3 rounded-[var(--radius-card)] text-sm text-error bg-error/10 border border-error/30 flex items-start gap-2"
            >
              <span className="material-symbols-outlined text-sm shrink-0 mt-0.5">warning</span>
              <div>
                <span className="font-semibold">{ep.name}</span>
                {ep.error && <span>: {ep.error}</span>}
                <span className="ml-1 text-on-surface-variant/60">({ep.apiUrl})</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5 space-y-5">
        {pinnedLxc.length > 0 && (
          <section aria-labelledby="pinned-lxc-heading" className="rounded-[var(--radius-card)] border border-outline-variant/50 bg-surface/60 p-3 sm:p-4">
            <h2 id="pinned-lxc-heading" className="mb-2 text-sm font-semibold text-on-surface">Pinned LXC</h2>
            <ul className="space-y-1">
              {pinnedLxc.map(({ ep, node, guest, endpointName }) => (
                <li key={`${ep.id}:${guest.vmid}`} className="flex min-w-0 items-center gap-1 rounded-lg bg-surface-container px-2 py-1 text-xs">
                  <button type="button" onClick={() => toggleLxcPin(ep.id, guest.vmid)} aria-label={`Unpin LXC container ${guest.name} (${guest.vmid})`} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--radius-button)] text-primary transition-colors hover:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                    <span className="material-symbols-outlined text-lg" aria-hidden="true">push_pin</span>
                  </button>
                  <div className="min-w-0 flex-1 px-1">
                    <div className="truncate font-semibold text-on-surface" title={guest.name}>{guest.name}</div>
                    <div className="flex min-w-0 items-center gap-2 text-[11px] text-on-surface-variant">
                      <span className="shrink-0">VMID {guest.vmid}</span>
                      <span className="truncate">{guest.status || "Unknown"}</span>
                    </div>
                  </div>
                  {(guest.status === "running" || restartStates[`${ep.id}:lxc:${guest.vmid}`]?.state === "running") && <button type="button" disabled={restartStates[`${ep.id}:lxc:${guest.vmid}`]?.state === "running" || restartStates[`${ep.id}:lxc:${guest.vmid}`]?.state === "unknown"} onClick={() => handleRestartGuest(ep.id, endpointName, { node: node.node, vmid: guest.vmid, type: "lxc", name: guest.name })} aria-label={`Restart LXC container ${guest.name} (${guest.vmid})`} className="inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded px-2 text-primary hover:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-wait">{restartStates[`${ep.id}:lxc:${guest.vmid}`]?.state === "running" ? <><span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden="true" /><span className="sr-only">Restarting</span></> : "Restart"}</button>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {loading ? (
          <div className="flex items-center justify-center h-32 text-on-surface-variant text-sm">
            Loading cluster status...
          </div>
        ) : error && !status ? (
          <div className="flex flex-col items-center justify-center h-64 text-on-surface-variant gap-3">
            <span className="material-symbols-outlined text-5xl text-error/60">cloud_off</span>
            <p className="text-sm">Cluster status is temporarily unavailable.</p>
            <button
              onClick={fetchStatus}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-[var(--radius-button)] transition-all duration-200 bg-surface-container text-on-surface hover:bg-surface-container-high active:scale-[0.98]"
            >
              <span className="material-symbols-outlined text-sm">refresh</span>
              Retry
            </button>
          </div>
        ) : !hasEndpoints ? (
          <div className="flex flex-col items-center justify-center h-64 text-on-surface-variant gap-3">
            <span className="material-symbols-outlined text-5xl text-on-surface-variant/30">dns</span>
            <p className="text-sm">
              {endpoints.length === 0
                ? "No Proxmox endpoints configured."
                : "No endpoints are enabled. Enable at least one endpoint in Manage Servers."}
            </p>
            <button
              onClick={() => setConfigOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-[var(--radius-button)] transition-all duration-200 bg-primary/10 text-primary border border-primary/30 hover:bg-primary/20 active:scale-[0.98]"
            >
              <span className="material-symbols-outlined text-sm">add</span>
              {endpoints.length === 0 ? "Add Endpoint" : "Manage Servers"}
            </button>
          </div>
        ) : queryActive && sections.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-on-surface-variant gap-3">
            <span className="material-symbols-outlined text-5xl text-on-surface-variant/30">search_off</span>
            <p className="text-sm">
              No Proxmox resources match <span className="font-mono text-on-surface">&ldquo;{query}&rdquo;</span>.
            </p>
            <button
              onClick={() => setQuery("")}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-[var(--radius-button)] transition-all duration-200 bg-surface-container text-on-surface hover:bg-surface-container-high active:scale-[0.98]"
            >
              <span className="material-symbols-outlined text-sm">close</span>
              Clear search
            </button>
          </div>
        ) : breachOnly && sections.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-on-surface-variant gap-3">
            <span className="material-symbols-outlined text-5xl text-warning/40">warning</span>
            <p className="text-sm">No resources are currently breaching the configured thresholds.</p>
            <button
              onClick={() => setBreachOnly(false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-[var(--radius-button)] transition-all duration-200 bg-surface-container text-on-surface hover:bg-surface-container-high active:scale-[0.98]"
            >
              <span className="material-symbols-outlined text-sm">close</span>
              Show all resources
            </button>
          </div>
        ) : (
          sections.map(({ ep, ei, endpointName, nodeDetails }) => {
            return (
              <div key={`ep-${ep.id}`} className="space-y-3">
                <div className="flex items-center gap-3 px-1">
                  <h2 className="text-sm font-semibold text-on-surface font-display">{endpointName}</h2>
                  <EndpointStatusPill online={ep.online} />
                  <span className="text-[10px] text-on-surface-variant font-mono truncate max-w-[200px] sm:max-w-none">
                    {ep.apiUrl}
                  </span>
                </div>
                {nodeDetails.length === 0 ? (
                  <div className="px-4 py-6 text-center text-sm text-on-surface-variant bg-surface-container/30 rounded-[var(--radius-card)] border border-outline-variant/20">
                    <p>No nodes available on this endpoint.</p>
                  </div>
                ) : (
                  nodeDetails.map((nd) => (
                    <NodeCard
                      key={`node-${nd.node.node}-${ep.apiUrl}`}
                      node={nd}
                      endpointName={endpointName}
                      query={query}
                      thresholds={thresholds}
                      breachOnly={breachOnly}
                      onRestartGuest={(guest) => handleRestartGuest(ep.id, endpointName, guest)}
                      isRestarting={(guest) => restartStates[`${ep.id}:${guest.type}:${guest.vmid}`]?.state === "running"}
                      isRestartBlocked={(guest) => restartStates[`${ep.id}:${guest.type}:${guest.vmid}`]?.state === "unknown"}
                      pinnedLxc={lxcPins.filter((pin) => pin.startsWith(`${ep.id}:`)).map((pin) => pin.slice(`${ep.id}:`.length))}
                      onToggleLxcPin={(vmid) => toggleLxcPin(ep.id, vmid)}
                    />
                  ))
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Settings modal */}
      {configOpen && (
        <EndpointSettings
          endpoints={endpoints}
          onClose={() => setConfigOpen(false)}
          onSaved={() => {
            fetchEndpoints();
            fetchStatus();
          }}
        />
      )}

      {thresholdsOpen && (
        <PveThresholdsModal
          open={thresholdsOpen}
          onClose={() => setThresholdsOpen(false)}
          onSaved={() => fetchThresholds()}
        />
      )}
    </div>
  );
}
