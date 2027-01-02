"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { useToast } from "@/components/toast-provider";

export type GuestRestartRequest = { node: string; vmid: number; type: "vm" | "lxc"; name: string };
export type RestartState = { state: "running" | "success" | "failed" | "unknown"; historyId?: number; guestName: string };

export function useGuestRestartController(refreshStatus: () => void, toast: ReturnType<typeof useToast>) {
  const [actionError, setActionError] = useState<string | null>(null);
  const [restartStates, setRestartStates] = useState<Record<string, RestartState>>({});
  const activeRestarts = useRef(new Map<string, AbortController>());
  const ambiguousRestarts = useRef(new Set<string>());
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeRestarts.current.forEach((controller) => controller.abort());
      activeRestarts.current.clear();
    };
  }, []);

  const restartGuest = useCallback(async (endpointId: number, endpointName: string, guest: GuestRestartRequest) => {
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
        body: JSON.stringify({ endpointId, node: guest.node, vmid: guest.vmid, type: guest.type }),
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
        if (terminal) void refreshStatus();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (startAttempted) {
        ambiguousRestarts.current.add(key);
        if (mounted.current) setRestartStates((current) => ({ ...current, [key]: { state: "unknown", historyId, guestName: guest.name } }));
      } else if (mounted.current) {
        setRestartStates((current) => { const next = { ...current }; delete next[key]; return next; });
      }
      if (mounted.current && !ambiguousRestarts.current.has(key)) setActionError(message);
      toast?.showToast(ambiguousRestarts.current.has(key) ? `Restart outcome unknown for ${guest.name}` : `Unable to prepare restart: ${message}`, "error");
    } finally {
      activeRestarts.current.delete(key);
      if (mounted.current && activeRestarts.current.get(key) === controller) setRestartStates((current) => current[key]?.state === "running" ? { ...current, [key]: { state: startAttempted ? "unknown" : "failed", historyId, guestName: guest.name } } : current);
    }
  }, [refreshStatus, toast]);

  return { actionError, restartStates, restartGuest };
}
