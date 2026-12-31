"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/toast-provider";

export function ClearAllResultsButton({ disabled, blFinderFetch, onFinished }: {
  disabled: boolean;
  blFinderFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onFinished: () => Promise<void> | void;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

  const clear = async () => {
    setClearing(true);
    try {
      const response = await blFinderFetch("/api/bl-finder/clear-results", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmed: true }),
      });
      const data = await response.json().catch(() => ({})) as { cleared?: number; error?: string };
      if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
      toast.showToast(`Cleared ${data.cleared ?? 0} saved BL Finder results. Enable scanning later to rediscover files.`, "success");
    } catch (error) {
      toast.showToast(error instanceof Error ? error.message : "Could not clear BL Finder results", "error");
    } finally {
      setClearing(false);
      await onFinished();
    }
  };

  return <>
    <button
      type="button"
      disabled={disabled || clearing}
      onClick={() => setOpen(true)}
      title={disabled ? "Disable BL Finder and wait for checks to finish before clearing results" : "Clear saved BL Finder results only"}
      className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-none disabled:cursor-not-allowed disabled:opacity-50"
      style={{ background: "var(--color-surface-container)", color: "var(--color-on-surface)", border: "1px solid var(--color-border)" }}
    >
      <span className="material-symbols-outlined text-sm">delete_sweep</span>
      Clear All Results
    </button>
    <ConfirmDialog
      open={open}
      onClose={() => setOpen(false)}
      onConfirm={() => void clear()}
      title="Clear All Results?"
      icon="delete_sweep"
      confirmLabel={clearing ? "Clearing…" : "Clear All Results"}
      variant="danger"
    >
      <div className="space-y-2 text-sm text-on-surface-variant">
        <p>This removes every saved BL Finder result, including ignored and stale results, across all filters and old paths.</p>
        <p><strong>Media files and symlinks will not be changed.</strong> Scanning must be enabled later to rediscover files.</p>
      </div>
    </ConfirmDialog>
  </>;
}
