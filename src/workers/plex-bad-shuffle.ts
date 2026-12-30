/**
 * Mission Control entry point for the separately provisioned exact-file curator.
 * No guest credentials, remote shell, mounts, or admin APIs are used here.
 */
import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";

const RUNNER = "/usr/local/libexec/mission-control/plex-bad-shuffle/curate.py";
const PYTHON = "/usr/bin/python3";
const TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT = 16_384;
const ENABLE_MARKER = "/etc/mission-control/plex-bad-shuffle/enabled";
const WRITE_MARKER = "/etc/mission-control/plex-bad-shuffle/write-enabled";

export async function markerEnabled(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    if (info.uid !== 0 || (info.mode & 0o077) !== 0 || !info.isFile() || info.size > 8) return false;
    return (await readFile(path, "utf8")) === "1\n";
  } catch { return false; }
}

export function sanitizeSummary(raw: string): string {
  try {
    const value = JSON.parse(raw.trim());
    if (!value || typeof value !== "object" || value.ok !== true) throw new Error();
    const fields = ["raw_broken", "confirmed", "recoverable", "healthy", "unknown", "labelled", "changed", "excluded", "collection_items", "pending", "total"];
    const summary: Record<string, number | boolean | string> = { ok: true };
    for (const field of fields) {
      if (!Number.isSafeInteger(value[field]) || value[field] < 0) throw new Error();
      summary[field] = value[field];
    }
    if (typeof summary.changed !== "number" || summary.changed > 10) throw new Error();
    if (value.collection_id !== undefined) {
      if (!Number.isSafeInteger(value.collection_id) || value.collection_id <= 0) throw new Error();
      summary.collection_id = value.collection_id;
    }
    return JSON.stringify(summary);
  } catch {
    return JSON.stringify({ ok: false, stage: "invalid_summary" });
  }
}

export async function run(): Promise<string> {
  if (process.env.PLEX_BAD_SHUFFLE_ENABLED !== "1" && !(await markerEnabled(ENABLE_MARKER))) return JSON.stringify({ ok: false, stage: "not_provisioned" });
  const writeEnabled = process.env.PLEX_BAD_SHUFFLE_WRITE_ENABLED === "1" || (await markerEnabled(WRITE_MARKER));
  return new Promise((resolve) => {
    const mode = writeEnabled ? "--apply" : "--dry-run";
    const child = spawn(PYTHON, [RUNNER, mode], {
      cwd: "/",
      env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", NODE_ENV: "production" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    let overflow = false;
    let settled = false;
    const finish = (value: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(JSON.stringify({ ok: false, stage: "timeout" }));
    }, TIMEOUT_MS);
    child.stdout?.on("data", (data: Buffer) => {
      if (stdout.length + data.length > MAX_OUTPUT) { overflow = true; child.kill("SIGKILL"); return; }
      stdout += data.toString("utf8");
    });
    child.on("error", () => finish(JSON.stringify({ ok: false, stage: "runner_unavailable" })));
    child.on("close", (code) => finish(code === 0 && !overflow ? sanitizeSummary(stdout) : JSON.stringify({ ok: false, stage: overflow ? "output_limit" : "runner_failed" })));
  });
}

if (import.meta.main) {
  const output = await run();
  process.stdout.write(`${output}\n`);
  if (JSON.parse(output).ok !== true) process.exitCode = 1;
}
