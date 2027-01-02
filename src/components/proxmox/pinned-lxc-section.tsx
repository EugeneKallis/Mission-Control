"use client";

import type { GuestRestartRequest, RestartState } from "./use-guest-restart";

export type PinnedLxcRow = {
  endpointId: number;
  endpointName: string;
  node: string;
  vmid: number;
  name: string;
  status: string;
};

export function PinnedLxcSection({
  rows,
  restartStates,
  onUnpin,
  onRestart,
  allowRestart = true,
  showOutcome = true,
}: {
  rows: PinnedLxcRow[];
  restartStates: Record<string, RestartState>;
  onUnpin: (endpointId: number, vmid: number) => void;
  onRestart: (endpointId: number, endpointName: string, guest: GuestRestartRequest) => void;
  allowRestart?: boolean;
  showOutcome?: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="pinned-lxc-heading" className="rounded-[var(--radius-card)] border border-outline-variant/50 bg-surface/60 p-3 sm:p-4">
      <h2 id="pinned-lxc-heading" className="mb-3 text-base font-semibold text-on-surface">Pinned LXC</h2>
      <ul className="space-y-2">
        {rows.map((row) => {
          const key = `${row.endpointId}:lxc:${row.vmid}`;
          const restart = restartStates[key];
          return <li key={`${row.endpointId}:${row.vmid}`} className="flex min-w-0 items-center gap-2 rounded-lg bg-surface-container px-2 py-2">
            <button type="button" onClick={() => onUnpin(row.endpointId, row.vmid)} aria-label={`Unpin LXC container ${row.name} (${row.vmid})`} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--radius-button)] text-primary transition-colors hover:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
              <span className="material-symbols-outlined text-lg" aria-hidden="true">push_pin</span>
            </button>
            <div className="min-w-0 flex-1 px-1">
              <div className="break-words text-base font-semibold text-on-surface" title={row.name}>{row.name}</div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-on-surface">
                <span className="break-words">VMID {row.vmid}</span>
                <span className="break-words">{row.status || "Unknown"}</span>
              </div>
            </div>
            {(row.status === "running" || restart?.state === "running") && <button type="button" disabled={!allowRestart || restart?.state === "running" || restart?.state === "unknown"} onClick={() => onRestart(row.endpointId, row.endpointName, { node: row.node, vmid: row.vmid, type: "lxc", name: row.name })} aria-label={`Restart LXC container ${row.name} (${row.vmid})`} className="inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-[var(--radius-button)] border border-outline-variant bg-surface px-2 text-sm font-semibold text-primary hover:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-wait">{restart?.state === "running" ? <><span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden="true" /><span className="sr-only">Restarting</span></> : "Restart"}</button>}
          </li>;
        })}
      </ul>
      {showOutcome && rows.map((row) => {
        const result = restartStates[`${row.endpointId}:lxc:${row.vmid}`];
        if (!result || result.state === "running") return null;
        return <p key={`${row.endpointId}:${row.vmid}:result`} className={result.state === "success" ? "mt-2 text-sm text-success" : "mt-2 text-sm text-error"}>
          {result.state === "success" ? `${result.guestName}: restart completed` : result.state === "failed" ? `${result.guestName}: restart failed` : `${result.guestName}: restart outcome unknown; duplicate restart blocked`}
          {result.historyId && <> · <a className="underline" href={`/history/${result.historyId}`}>View history #{result.historyId}</a></>}
        </p>;
      })}
    </section>
  );
}
