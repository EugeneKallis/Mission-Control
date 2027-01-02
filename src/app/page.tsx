"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { useLiveStream } from "@/hooks/use-live-stream";
import { useToast } from "@/components/toast-provider";
import { PinnedLxcSection } from "@/components/proxmox/pinned-lxc-section";
import { useLxcPins } from "@/components/proxmox/use-lxc-pins";
import { useGuestRestartController } from "@/components/proxmox/use-guest-restart";
import type { PveClusterStatus } from "@/components/proxmox/proxmox-types";
import type { GroupWithMacros, Macro } from "@/types";

type ActiveView = "dashboard" | "terminal";

const tabIds: Record<ActiveView, string> = { dashboard: "home-tab-dashboard", terminal: "home-tab-terminal" };
const panelIds: Record<ActiveView, string> = { dashboard: "home-panel-dashboard", terminal: "home-panel-terminal" };

function cardClass() {
  return "group flex min-h-11 min-w-0 items-center gap-3 rounded-[var(--radius-card)] border border-outline-variant/50 bg-surface/70 px-3 py-2.5 text-left transition-colors duration-200 hover:border-primary/60 hover:bg-surface-container/70 active:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";
}

function MacroCard({ macro, onRun }: { macro: Macro; onRun: (id: number) => void }) {
  return (
    <button type="button" onClick={() => onRun(macro.id)} className={`${cardClass()} w-full`}>
      <span className="flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-button)] bg-primary/10 text-primary">
        <span className="material-symbols-outlined text-lg">terminal</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-on-surface">{macro.name}</span>
        {macro.description && <span className="mt-0.5 block truncate text-xs text-on-surface-variant">{macro.description}</span>}
      </span>
      <span className="material-symbols-outlined shrink-0 text-lg text-primary/70">play_arrow</span>
    </button>
  );
}

export default function Home() {
  const { lines, isConnected, clearLines, containerRef, handleScroll, setIsAutoScroll } = useLiveStream();
  const toast = useToast();
  const [activeView, setActiveView] = useState<ActiveView>("dashboard");
  const [groupedMacros, setGroupedMacros] = useState<GroupWithMacros[]>([]);
  const [macroLoading, setMacroLoading] = useState(true);
  const [macroError, setMacroError] = useState(false);
  const { pins: lxcPins, loaded: pinsLoaded, error: pinsError, writeError: pinsWriteError, refresh: refreshPins, toggle: toggleLxcPin } = useLxcPins();
  const [pveStatus, setPveStatus] = useState<PveClusterStatus | null>(null);
  const [pveLoading, setPveLoading] = useState(false);
  const [pveError, setPveError] = useState(false);
  const tabRefs = useRef<Record<ActiveView, HTMLButtonElement | null>>({ dashboard: null, terminal: null });

  const loadMacros = useCallback(async () => {
    setMacroLoading(true);
    setMacroError(false);
    try {
      const response = await fetch("/api/macros");
      const data: unknown = await response.json();
      if (!response.ok || !Array.isArray(data)) throw new Error("Invalid macro response");
      setGroupedMacros(data as GroupWithMacros[]);
    } catch {
      setMacroError(true);
    } finally {
      setMacroLoading(false);
    }
  }, []);

  useEffect(() => {
    const refresh = () => { void loadMacros(); };
    refresh();
    window.addEventListener("macros:updated", refresh);
    return () => window.removeEventListener("macros:updated", refresh);
  }, [loadMacros]);

  const loadPveStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/pve/status");
      const data: unknown = await response.json();
      if (!response.ok || typeof data !== "object" || data === null || !Array.isArray((data as PveClusterStatus).endpoints)) throw new Error("Invalid Proxmox response");
      setPveStatus(data as PveClusterStatus);
      setPveError(false);
    } catch {
      setPveError(true);
    } finally {
      setPveLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!pinsLoaded || lxcPins.length === 0) {
      if (!pinsLoaded) return;
      setPveStatus(null);
      setPveError(false);
      setPveLoading(false);
      return;
    }
    setPveLoading(true);
    void loadPveStatus();
    const interval = setInterval(() => { void loadPveStatus(); }, 30_000);
    return () => clearInterval(interval);
  }, [pinsLoaded, lxcPins.length > 0, loadPveStatus]);

  const runMacro = useCallback((macroId: number) => {
    setActiveView("terminal");
    fetch(`/api/run/${macroId}`, { method: "POST" }).catch(() => {});
    toast?.showToast("Running macro…", "info");
  }, [toast]);
  const { actionError, restartStates, restartGuest } = useGuestRestartController(loadPveStatus, toast);

  useEffect(() => {
    const handler = (event: Event) => runMacro((event as CustomEvent<{ macroId: number }>).detail.macroId);
    window.addEventListener("macro:run", handler);
    return () => window.removeEventListener("macro:run", handler);
  }, [runMacro]);
  const deepLinkRan = useRef(false);

  useEffect(() => {
    if (deepLinkRan.current || !isConnected) return;
    const id = new URLSearchParams(window.location.search).get("run_macro");
    if (!id) return;
    deepLinkRan.current = true;
    runMacro(Number(id));
    const url = new URL(window.location.href);
    url.searchParams.delete("run_macro");
    window.history.replaceState({}, "", url.toString());
  }, [isConnected, runMacro]);

  useEffect(() => { if (activeView === "terminal") setIsAutoScroll(true); }, [activeView, setIsAutoScroll]);

  const selectView = useCallback((view: ActiveView, focus = false) => {
    setActiveView(view);
    if (focus) requestAnimationFrame(() => tabRefs.current[view]?.focus());
  }, []);
  const moveTab = (event: KeyboardEvent<HTMLButtonElement>, current: ActiveView) => {
    const order: ActiveView[] = ["dashboard", "terminal"];
    let index = order.indexOf(current);
    if (event.key === "ArrowRight" || event.key === "ArrowDown") index = (index + 1) % order.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") index = (index + order.length - 1) % order.length;
    else if (event.key === "Home") index = 0;
    else if (event.key === "End") index = order.length - 1;
    else return;
    event.preventDefault();
    selectView(order[index], true);
  };

  const handleClear = useCallback(() => { clearLines(); toast?.showToast("Buffer cleared", "info"); }, [clearLines, toast]);
  const handleExport = useCallback(() => {
    const url = URL.createObjectURL(new Blob([lines.join("")], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `mission-control-log-${Date.now()}.txt`; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    toast?.showToast("Logs exported", "info");
  }, [lines, toast]);

  const pinnedMacros = groupedMacros.flatMap((group) => group.macros).filter((macro) => macro.isPinned);
  const pinnedLxc = useMemo(() => (pveStatus?.endpoints ?? []).flatMap((endpoint) => endpoint.nodes.flatMap((node) =>
    node.containers.filter((guest) => lxcPins.includes(`${endpoint.id}:${guest.vmid}`))
      .map((guest) => ({ endpointId: endpoint.id, endpointName: endpoint.name, node: node.node, vmid: guest.vmid, name: guest.name, status: guest.status })),
  )), [pveStatus, lxcPins]);

  return (
    <AppShell noScroll>
      <div className="flex min-h-0 flex-1 flex-col">
        <header className="shrink-0 border-b border-outline-variant/50 bg-surface-low/40 px-4 py-4 sm:flex sm:items-center sm:justify-between sm:px-6">
          <div><h1 className="font-display text-xl font-semibold text-on-surface">Dashboard</h1><p className="mt-1 text-xs text-on-surface-variant">Your pinned macros and Proxmox containers.</p></div>
          <div role="tablist" aria-label="Home views" className="mt-3 grid w-full grid-cols-2 rounded-[var(--radius-button)] border border-outline-variant/50 bg-surface-container/60 p-1 sm:mt-0 sm:w-auto sm:min-w-56">
            {(["dashboard", "terminal"] as ActiveView[]).map((view) => (
              <button key={view} ref={(node) => { tabRefs.current[view] = node; }} id={tabIds[view]} type="button" role="tab" aria-selected={activeView === view} aria-controls={panelIds[view]} tabIndex={activeView === view ? 0 : -1} onClick={() => selectView(view)} onKeyDown={(event) => moveTab(event, view)} className={`min-h-11 rounded-[var(--radius-button)] px-4 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${activeView === view ? "bg-primary/15 text-on-surface ring-1 ring-inset ring-primary/40" : "text-on-surface-variant hover:bg-surface/60 hover:text-on-surface"}`}>{view === "dashboard" ? "Dashboard" : "Terminal"}</button>
            ))}
          </div>
        </header>

        <section id={panelIds.dashboard} role="tabpanel" aria-labelledby={tabIds.dashboard} hidden={activeView !== "dashboard"} className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 lg:p-7">
          <div className="mx-auto max-w-7xl space-y-5">
            {!macroLoading && !macroError && pinnedMacros.length > 0 && (
              <section aria-label="Pinned macros">
                <h2 className="mb-3 border-b border-primary/25 pb-2 font-display text-base font-semibold text-primary">Pinned shortcuts</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{pinnedMacros.map((macro) => <MacroCard key={macro.id} macro={macro} onRun={runMacro} />)}</div>
              </section>
            )}
            <section aria-label="Pinned LXC containers">
              {!pinsLoaded && !pinsError && <p role="status" className="text-xs text-on-surface-variant">Loading pinned LXC containers…</p>}
              {pinsError && <p role="alert" className="text-xs text-error">{pinsError}</p>}
              {pinsError && <Button type="button" onClick={() => void refreshPins()}>Retry pin loading</Button>}
              {pinsWriteError && <p role="alert" className="text-xs text-error">{pinsWriteError}</p>}
              {pveLoading && <p className="text-xs text-on-surface-variant">Loading pinned LXC containers…</p>}
              {pveError && <div className="flex items-center gap-3 text-xs text-error">Unable to load pinned LXC containers.<Button type="button" onClick={() => { setPveLoading(true); void loadPveStatus(); }}>Retry</Button></div>}
              {!pveLoading && !pveError && lxcPins.length > 0 && pinnedLxc.length === 0 && <p className="text-xs text-on-surface-variant">No pinned LXC containers found. Pin containers in Proxmox to add them here.</p>}
              <PinnedLxcSection rows={pinnedLxc} restartStates={restartStates} onUnpin={toggleLxcPin} onRestart={restartGuest} allowRestart={!pveLoading && !pveError} showOutcome={false} />
              {actionError && <p role="alert" className="mt-2 text-xs text-error">Restart unavailable: {actionError}</p>}
              {Object.entries(restartStates).map(([key, result]) => <p key={key} role={result.state === "running" ? "status" : undefined} aria-live={result.state === "running" ? "polite" : undefined} className={`mt-2 text-xs ${result.state === "success" ? "text-success" : result.state === "running" ? "text-on-surface-variant" : "text-error"}`}>
                {result.state === "running" ? `Restart running for ${result.guestName}${result.historyId ? ` (history #${result.historyId})` : "…"}` : result.state === "success" ? `${result.guestName}: restart completed` : result.state === "failed" ? `${result.guestName}: restart failed` : `${result.guestName}: restart outcome unknown; duplicate restart blocked`}
                {result.historyId && <> · <a className="underline" href={`/history/${result.historyId}`}>View history #{result.historyId}</a></>}
              </p>)}
            </section>
            {!macroLoading && macroError && <div className="flex items-center gap-3 text-xs text-error">Unable to load macros.<Button type="button" onClick={() => void loadMacros()}>Retry</Button></div>}
            {!macroLoading && !macroError && pinnedMacros.length === 0 && <EmptyState icon="push_pin" message="No pinned macros. Pin macros in the sidebar to add them here." />}
            {!macroLoading && !macroError && pinnedMacros.length === 0 && lxcPins.length === 0 && <p className="-mt-5 text-center text-xs text-on-surface-variant">Pin LXC containers in Proxmox to add them to your dashboard.</p>}
          </div>
        </section>

        <section id={panelIds.terminal} role="tabpanel" aria-labelledby={tabIds.terminal} hidden={activeView !== "terminal"} className="flex min-h-0 flex-1 flex-col">
          <div ref={containerRef} onScroll={handleScroll} className="min-h-0 min-w-0 flex-1 overflow-y-auto p-5 font-mono text-sm leading-relaxed terminal-scanline terminal-glow" style={{ background: "var(--terminal-bg)", color: "var(--terminal-fg)" }} tabIndex={0}>
            {lines.length === 0 ? <div className="flex flex-col gap-1.5 text-on-surface-variant italic"><span>Mission Control v0.1.0 — Terminal ready.</span><span className="text-on-surface-variant/80">Select a macro from the Dashboard or sidebar to start.</span></div> : lines.map((line, i) => <div key={i} className="whitespace-pre-wrap break-words" style={{ animation: "fade-up 0.12s ease-out both" }}>{line}</div>)}
          </div>
          <div className="flex shrink-0 items-center gap-3 border-t border-outline-variant/30 bg-surface px-4 py-2.5"><button onClick={handleClear} className="flex min-h-9 items-center justify-center gap-1.5 rounded-[var(--radius-button)] px-3 py-2 text-xs font-medium text-on-surface-variant hover:bg-surface-container hover:text-on-surface"><span className="material-symbols-outlined text-base">delete</span>Clear</button><button onClick={handleExport} className="flex min-h-9 items-center justify-center gap-1.5 rounded-[var(--radius-button)] px-3 py-2 text-xs font-medium text-on-surface-variant hover:bg-surface-container hover:text-on-surface"><span className="material-symbols-outlined text-base">download</span>Export</button></div>
        </section>
      </div>
    </AppShell>
  );
}
