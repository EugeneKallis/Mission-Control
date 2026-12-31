import { afterEach, describe, expect, test } from "bun:test";
import { lstat, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { unlinkBrokenLeaf } from "./bl-finder-leaf";

let dir = "";
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); dir = ""; });

describe("unlinkBrokenLeaf", () => {
  test("unlinks only the exact regular leaf", async () => {
    dir = await mkdtemp(join(tmpdir(), "bl-leaf-"));
    const path = join(dir, "file");
    await writeFile(path, "x");
    await unlinkBrokenLeaf(path, async () => true, async () => ({ ok: false, error: "no packets emitted in first 5s" }));
    await expect(lstat(path)).rejects.toThrow();
  });

  test("accepts an exact path-bound ffprobe I/O error", async () => {
    dir = await mkdtemp(join(tmpdir(), "bl-leaf-"));
    const path = join(dir, "file");
    await writeFile(path, "x");
    await unlinkBrokenLeaf(path, async () => true, async () => ({ ok: false, error: `${path}: Input/output error\r\n` }));
    await expect(lstat(path)).rejects.toThrow();
  });

  test("rejects fake-path and mixed transient ffprobe errors", async () => {
    dir = await mkdtemp(join(tmpdir(), "bl-leaf-"));
    const path = join(dir, "file");
    await writeFile(path, "x");
    for (const error of [
      `${path}.other: Input/output error`,
      `${path}: Input/output error\n${path}: Connection timed out`,
    ]) {
      await expect(unlinkBrokenLeaf(path, async () => true, async () => ({ ok: false, error }))).rejects.toThrow();
      expect((await lstat(path)).isFile()).toBe(true);
    }
  });

  test("fails closed when verification is inconclusive", async () => {
    dir = await mkdtemp(join(tmpdir(), "bl-leaf-"));
    const path = join(dir, "file");
    await writeFile(path, "x");
    await expect(unlinkBrokenLeaf(path, async () => false, async () => ({ ok: false }))).rejects.toThrow();
    expect((await lstat(path)).isFile()).toBe(true);
  });

  test("rejects a symlink parent alias", async () => {
    dir = await mkdtemp(join(tmpdir(), "bl-leaf-"));
    const actual = join(dir, "actual");
    await (await import("node:fs/promises")).mkdir(actual);
    await symlink(actual, join(dir, "alias"));
    await writeFile(join(actual, "file"), "x");
    await expect(unlinkBrokenLeaf(join(dir, "alias", "file"), async () => true, async () => ({ ok: false }))).rejects.toThrow();
  });

  test("rejects replacement during final verification", async () => {
    dir = await mkdtemp(join(tmpdir(), "bl-leaf-"));
    const path = join(dir, "file");
    await writeFile(path, "old");
    let first = true;
    await expect(unlinkBrokenLeaf(path, async () => {
      if (first) { first = false; await rm(path); await writeFile(path, "replacement"); }
      return true;
    }, async () => ({ ok: false, error: "no packets emitted in first 5s" }))).rejects.toThrow();
    expect((await lstat(path)).isFile()).toBe(true);
  });
});
