import { describe, expect, test } from "bun:test";
import { WORKER_REGISTRY } from "./worker-timer-scheduler";
import { sanitizeSummary, run, markerEnabled } from "@/workers/plex-bad-shuffle";

describe("default scraper image health timer", () => {
  test("registers its independent daily 03:15 worker", () => {
    expect(WORKER_REGISTRY["scraper-image-health"]).toEqual({
      path: "src/workers/scraper-image-health.ts",
      description: "Checks saved scraper previews and removes confirmed broken-image rows",
      defaultCron: "15 3 * * *",
    });
  });
});

describe("Plex bad shuffle worker", () => {
  test("registers a disabled-by-default 30 minute preset", () => {
    expect(WORKER_REGISTRY["plex-bad-shuffle"]).toEqual({
      path: "src/workers/plex-bad-shuffle.ts",
      description: "Checks exact-file Plex shuffle candidates (disabled until separately provisioned)",
      defaultCron: "*/30 * * * *",
    });
    expect(WORKER_REGISTRY["plex-bad-shuffle"].path).not.toContain("runner");
  });

  test("fails closed until separately provisioned", async () => {
    const prior = process.env.PLEX_BAD_SHUFFLE_ENABLED;
    delete process.env.PLEX_BAD_SHUFFLE_ENABLED;
    try {
      expect(await run()).toBe('{"ok":false,"stage":"not_provisioned"}');
    } finally {
      if (prior === undefined) delete process.env.PLEX_BAD_SHUFFLE_ENABLED;
      else process.env.PLEX_BAD_SHUFFLE_ENABLED = prior;
    }
  });

  test("accepts only root-owned private one-byte enable markers", async () => {
    const fs = await import("node:fs/promises");
    const dir = await fs.mkdtemp("/tmp/plex-shuffle-marker-");
    const path = `${dir}/enabled`;
    try {
      await fs.writeFile(path, "1\n", { mode: 0o600 });
      expect(await markerEnabled(path)).toBe(process.getuid?.() === 0);
      await fs.chmod(path, 0o644);
      expect(await markerEnabled(path)).toBe(false);
      await fs.chmod(path, 0o600);
      await fs.writeFile(path, "1\nextra");
      expect(await markerEnabled(path)).toBe(false);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });

  test("allows safe aggregates, optional collection id, and caps apply batches at ten", () => {
    const fields = ["raw_broken", "confirmed", "recoverable", "healthy", "unknown", "labelled", "changed", "excluded", "collection_items", "pending", "total"];
    const safe = Object.fromEntries(fields.map((key) => [key, key === "changed" ? 1 : 2]));
    const parsed = JSON.parse(sanitizeSummary(JSON.stringify({ ok: true, ...safe, changed: 10, collection_id: 42, title: "private", path: "/private" })));
    expect(parsed.changed).toBe(10);
    expect(parsed.collection_id).toBe(42);
    expect(parsed.title).toBeUndefined();
    expect(parsed.path).toBeUndefined();
    expect(sanitizeSummary(JSON.stringify({ ok: true, ...safe, changed: 11 }))).toContain("invalid_summary");
    expect(sanitizeSummary(JSON.stringify({ ok: true, ...safe, collection_id: 0 }))).toContain("invalid_summary");
    expect(sanitizeSummary("not json")).toContain("invalid_summary");
  });
});
