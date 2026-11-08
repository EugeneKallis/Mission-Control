/**
 * Tests for scripts/media/special-cleaner.ts
 *
 * The script's I/O surface (readdir, lstat, rm) is exercised by the
 * live cleanup run on the server. The pure logic is the size
 * threshold:
 *   - mbToBytes is just a unit conversion
 *   - isSmallFile encodes the policy "0 < size < cutoff" (zero-byte
 *     files are skipped, the threshold is exclusive)
 *   - DEFAULT_THRESHOLD_MB is the default operator-facing value
 *
 * Pin those, and a future tweak to the threshold or the inclusive
 * bound will fail loudly instead of silently nuking / not nuking files.
 */

import { describe, expect, test } from "bun:test";
import {
  DEFAULT_THRESHOLD_MB,
  isSmallFile,
  mbToBytes,
} from "./special-cleaner";

describe("DEFAULT_THRESHOLD_MB", () => {
  test("is 75 MB (matches the Go original)", () => {
    expect(DEFAULT_THRESHOLD_MB).toBe(75);
  });
});

describe("mbToBytes", () => {
  test("converts 0 MB to 0 bytes", () => {
    expect(mbToBytes(0)).toBe(0);
  });

  test("converts the default 75 MB", () => {
    expect(mbToBytes(DEFAULT_THRESHOLD_MB)).toBe(75 * 1024 * 1024);
  });

  test("converts 1 MB exactly", () => {
    expect(mbToBytes(1)).toBe(1024 * 1024);
  });

  test("handles negative values (still produces bytes)", () => {
    // The script never passes a negative threshold in practice; the
    // helper is just math. Document the behavior so a future caller
    // who passes a bad value gets a deterministic answer.
    expect(mbToBytes(-1)).toBe(-1024 * 1024);
  });

  test("handles large thresholds without overflow", () => {
    // 1 TB in MB = 1024 * 1024; result should be > 0.
    expect(mbToBytes(1024 * 1024)).toBeGreaterThan(0);
  });
});

describe("isSmallFile", () => {
  const cutoff = mbToBytes(75); // 75 MB

  test("zero-byte files are NOT small (skipped by the sweeper)", () => {
    expect(isSmallFile(0, cutoff)).toBe(false);
  });

  test("files strictly below the cutoff are small", () => {
    expect(isSmallFile(1, cutoff)).toBe(true);
    expect(isSmallFile(1024, cutoff)).toBe(true);
    expect(isSmallFile(cutoff - 1, cutoff)).toBe(true);
  });

  test("files at exactly the cutoff are NOT small (threshold is exclusive)", () => {
    expect(isSmallFile(cutoff, cutoff)).toBe(false);
  });

  test("files above the cutoff are NOT small", () => {
    expect(isSmallFile(cutoff + 1, cutoff)).toBe(false);
    expect(isSmallFile(2 * cutoff, cutoff)).toBe(false);
  });

  test("negative sizes are NOT small (defensive)", () => {
    expect(isSmallFile(-1, cutoff)).toBe(false);
  });

  test("works with a custom cutoff", () => {
    // 1 MB cutoff: 512 KB is small, 1 MB is not, 2 MB is not.
    const oneMb = 1024 * 1024;
    expect(isSmallFile(512 * 1024, oneMb)).toBe(true);
    expect(isSmallFile(oneMb, oneMb)).toBe(false);
    expect(isSmallFile(2 * oneMb, oneMb)).toBe(false);
  });
});

// Exercise the actual CLI with an isolated filesystem and configuration.
import { mkdtemp, mkdir, writeFile, rm, access } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

for (const live of [false, true]) {
  test(`${live ? "live" : "dry"} run reports files, folders, and totals`, async () => {
    const root = await mkdtemp(join(tmpdir(), "special-cleaner-"));
    try {
      const file = join(root, "small.txt");
      const empty = join(root, "empty");
      await writeFile(file, "hello");
      await writeFile(join(root, "keep.txt"), "");
      await mkdir(empty);
      const proc = Bun.spawn([
        process.execPath, "scripts/media/special-cleaner.ts",
        ...(live ? ["--run"] : []),
      ], {
        env: { ...process.env, SPECIAL_MEDIA_PATH: root },
        stdout: "pipe", stderr: "pipe",
      });
      const output = await new Response(proc.stdout).text();
      const stderr = await new Response(proc.stderr).text();
      expect(await proc.exited).toBe(0);
      expect(stderr).toBe("");
      expect(output).toContain("Scanning for small files...");
      expect(output).toContain("Checking for empty folders...");
      expect(output).toContain(live ? `Deleted file: ${file} (` : `would remove: ${file} (`);
      expect(output).toContain(live ? `Deleted empty folder: ${empty}` : `would remove empty dir: ${empty}`);
      expect(output).toMatch(new RegExp(`Files deleted:\\s+${live ? 1 : 0}`));
      expect(output).toMatch(new RegExp(`Folders deleted:\\s+${live ? 1 : 0}`));
      expect(output).toMatch(/Failed removals:\s+0/);
      await access(join(root, "keep.txt"));
      if (live) {
        expect(await access(file).then(() => true, () => false)).toBe(false);
        expect(await access(empty).then(() => true, () => false)).toBe(false);
      } else {
        await access(file);
        await access(empty);
        expect(output).not.toContain("Deleted file:");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
