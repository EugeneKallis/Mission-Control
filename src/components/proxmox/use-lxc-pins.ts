"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Pin = { type: "lxc"; endpointId: number; vmid: number };

export function useLxcPins() {
  const [pins, setPins] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const pinsRef = useRef(pins);
  const revision = useRef(0);
  const request = useRef(0);
  const pending = useRef(new Set<string>());
  pinsRef.current = pins;

  const refresh = useCallback(async () => {
    const id = ++request.current;
    const startRevision = revision.current;
    setLoading(true);
    try {
      const response = await fetch("/api/pve/pins", { cache: "no-store" });
      const data: unknown = await response.json();
      if (!response.ok || !data || typeof data !== "object" || !Array.isArray((data as { pins?: unknown }).pins)) throw new Error("Invalid LXC pin response");
      const next = ((data as { pins: Pin[] }).pins).map((pin) => {
        if (pin?.type !== "lxc" || !Number.isSafeInteger(pin.endpointId) || !Number.isSafeInteger(pin.vmid)) throw new Error("Invalid LXC pin response");
        return `${pin.endpointId}:${pin.vmid}`;
      });
      if (request.current === id && revision.current === startRevision) {
        pinsRef.current = next;
        setPins(next);
        setLoaded(true);
        setError(null);
      }
    } catch {
      if (request.current === id && revision.current === startRevision) setError("Unable to load Proxmox pins.");
    } finally {
      if (request.current === id) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    const interval = setInterval(() => { void refresh(); }, 30_000);
    return () => { window.removeEventListener("focus", onFocus); clearInterval(interval); request.current++; };
  }, [refresh]);

  const toggle = useCallback(async (endpointId: number, vmid: number) => {
    const key = `${endpointId}:${vmid}`;
    if (!loaded || pending.current.has(key)) return;
    pending.current.add(key);
    const pinned = !pinsRef.current.includes(key);
    revision.current++;
    setWriteError(null);
    try {
      const response = await fetch("/api/pve/pins", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "lxc", endpointId, vmid, pinned }),
      });
      if (!response.ok) throw new Error("Pin update failed");
      const next = pinned ? [...pinsRef.current, key] : pinsRef.current.filter((pin) => pin !== key);
      pinsRef.current = next;
      setPins(next);
    } catch {
      setWriteError("Unable to save Proxmox pin. Try again.");
    } finally {
      revision.current++;
      pending.current.delete(key);
    }
  }, [loaded]);

  return { pins, loaded, loading, error, writeError, refresh, toggle };
}
