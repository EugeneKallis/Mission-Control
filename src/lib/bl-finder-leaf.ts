import { lstat, realpath, unlink } from "node:fs/promises";
import { dirname } from "node:path";

export class LeafProbeRefusedError extends Error {
  constructor(readonly probeError: string | undefined) {
    super("File recovered or ffprobe could not confirm it is broken");
  }
}

/** Remove one exact regular leaf after checking that its parent and leaf stayed put. */
export async function unlinkBrokenLeaf(
  path: string,
  stillBroken: () => Promise<boolean>,
  probe: () => Promise<{ ok: boolean; error?: string }>,
  allowRepeatTimeout = false,
): Promise<void> {
  const parentPath = dirname(path);
  const parent = await lstat(parentPath);
  if (!parent.isDirectory() || parent.isSymbolicLink() || await realpath(parentPath) !== parentPath) throw new Error("Parent is not a canonical directory");
  const leaf = await lstat(path);
  if (!leaf.isFile() || leaf.isSymbolicLink()) throw new Error("Leaf is not a regular file");
  const same = async () => {
    const currentParent = await lstat(parentPath);
    const currentLeaf = await lstat(path);
    return currentParent.isDirectory() && !currentParent.isSymbolicLink() && currentParent.dev === parent.dev && currentParent.ino === parent.ino &&
      currentLeaf.isFile() && !currentLeaf.isSymbolicLink() && currentLeaf.dev === leaf.dev && currentLeaf.ino === leaf.ino && currentLeaf.size === leaf.size && currentLeaf.mtimeMs === leaf.mtimeMs &&
      await realpath(parentPath) === parentPath;
  };
  if (!(await stillBroken()) || !(await same())) throw new Error("Leaf changed or could not be verified");
  const result = await probe();
  const ioError = result.error?.replaceAll("\r\n", "\n").replace(/\n$/, "") === `${path}: Input/output error`;
  if (!(await same()) || !(await stillBroken()) || !(await same())) throw new Error("Leaf changed, recovered, or could not be verified");
  if (result.ok || (result.error !== "no packets emitted in first 5s" && !ioError && !(allowRepeatTimeout && result.error === "timeout after 10s"))) {
    throw new LeafProbeRefusedError(result.error);
  }
  await unlink(path);
}
