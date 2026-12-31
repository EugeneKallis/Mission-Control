import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { findTrustedZurgMountRoot, isAllowedBlFinderRequest, isAuthorizedBlFinderFile, isStrictZurgDescendant, validateBlFinderPath } from "./bl-finder-security";

let fixtureDir = "";
afterEach(async () => { if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true }); });

function boundaryRequest(url: string, method: string, headers: Record<string, string> = {}) {
  const request = new NextRequest(url, { method });
  for (const [name, value] of Object.entries(headers)) request.headers.set(name, value);
  return request;
}

describe("BL Finder host and origin boundary", () => {
  test("uses the approved Host when Next supplies an internal request URL", () => {
    const request = boundaryRequest("http://next-internal:3000/api/bl-finder/trigger-scan", "POST", {
      host: "192.168.1.110:3000", origin: "http://192.168.1.110:3000",
    });
    expect(isAllowedBlFinderRequest(request)).toBe(true);
  });

  test("allows the explicit direct-LAN authorities without credentials", () => {
    expect(isAllowedBlFinderRequest(boundaryRequest("http://next-internal/api/bl-finder", "GET", { host: "192.168.1.110:3000" }))).toBe(true);
    expect(isAllowedBlFinderRequest(boundaryRequest("http://next-internal/api/bl-finder", "GET", { host: "scripts.lan:3000" }))).toBe(true);
  });

  test("rejects unapproved hosts and ignores forwarded identity claims", () => {
    expect(isAllowedBlFinderRequest(boundaryRequest("http://next-internal/api/bl-finder", "GET", { host: "evil.lan:3000", "x-forwarded-for": "192.168.1.110" }))).toBe(false);
    expect(isAllowedBlFinderRequest(boundaryRequest("http://next-internal/api/bl-finder", "GET", { host: "192.168.1.110:3000/path" }))).toBe(false);
  });

  test("requires an exact same-origin Origin for mutations", () => {
    const url = "http://next-internal:3000/api/bl-finder/trigger-scan";
    const host = "192.168.1.110:3000";
    expect(isAllowedBlFinderRequest(boundaryRequest(url, "POST", { host, origin: `http://${host}` }))).toBe(true);
    expect(isAllowedBlFinderRequest(boundaryRequest(url, "POST", { host }))).toBe(false);
    expect(isAllowedBlFinderRequest(boundaryRequest(url, "POST", { host, origin: "http://scripts.lan:3000" }))).toBe(false);
    expect(isAllowedBlFinderRequest(boundaryRequest(url, "GET", { host, origin: "http://scripts.lan:3000" }))).toBe(false);
  });

  test("rejects bad fetch-site values and allows explicitly configured exact authorities", () => {
    const previous = process.env.BL_FINDER_ALLOWED_AUTHORITIES;
    try {
      const host = "192.168.1.110:3000";
      const crossSite = boundaryRequest("http://next-internal/api", "GET", { host, "sec-fetch-site": "cross-site" });
      expect(isAllowedBlFinderRequest(crossSite)).toBe(false);
      const sameSite = boundaryRequest("http://next-internal/api", "GET", { host, "sec-fetch-site": "same-site" });
      expect(isAllowedBlFinderRequest(sameSite)).toBe(false);
      process.env.BL_FINDER_ALLOWED_AUTHORITIES = "mc.lan:3000";
      expect(isAllowedBlFinderRequest(boundaryRequest("http://next-internal/api", "GET", { host: "mc.lan:3000" }))).toBe(true);
      expect(isAllowedBlFinderRequest(boundaryRequest("http://next-internal/api", "GET", { host: "sub.mc.lan:3000" }))).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.BL_FINDER_ALLOWED_AUTHORITIES;
      else process.env.BL_FINDER_ALLOWED_AUTHORITIES = previous;
    }
  });

  test("accepts only descendants on the identified Zurg mount", () => {
    const root = join(tmpdir(), "fixture-zurg");
    const scan = join(root, "special");
    const mountInfo = `42 1 0:9 / ${root} rw - fuse.rclone zurg-magic: rw\n`;
    expect(isStrictZurgDescendant(scan, mountInfo, root)).toBe(true);
    expect(isStrictZurgDescendant(root, mountInfo, root)).toBe(false);
    expect(isStrictZurgDescendant(join(root, "..", "outside"), mountInfo, root)).toBe(false);
    const nested = join(scan, "nested");
    expect(isStrictZurgDescendant(nested, `${mountInfo}43 1 0:10 / ${nested} rw - ext4 /dev/test rw\n`, root)).toBe(false);
    expect(isStrictZurgDescendant(scan, `${mountInfo}43 1 0:10 / ${nested} rw - ext4 /dev/test rw\n`, root)).toBe(false);
    expect(isStrictZurgDescendant(scan, `${mountInfo}43 1 0:11 / ${root} rw - ext4 /dev/other rw\n`, root)).toBe(false);
    const escapedRoot = `${root} folder`;
    const escaped = `44 1 0:9 / ${escapedRoot.replaceAll(" ", String.raw`\040`)} rw - fuse.rclone zurg-magic: rw\n`;
    expect(isStrictZurgDescendant(join(escapedRoot, "special"), escaped, escapedRoot)).toBe(true);
    expect(isStrictZurgDescendant(scan, `42 1 0:9 / ${root} rw - fuse.rclone other: rw\n`, root)).toBe(false);
  });

  test("accepts in-mount file links and rejects links and directory aliases outside it", async () => {
    fixtureDir = await mkdtemp(join(tmpdir(), "bl-finder-mount-"));
    const mount = join(fixtureDir, "zurg");
    const scan = join(mount, "special");
    const outside = join(fixtureDir, "outside");
    await mkdir(scan, { recursive: true });
    await mkdir(outside);
    await writeFile(join(scan, "inside.mkv"), "fixture");
    await writeFile(join(outside, "outside.mkv"), "fixture");
    await symlink(join(mount, "special", "inside.mkv"), join(scan, "inside-link.mkv"));
    await symlink(join(outside, "outside.mkv"), join(scan, "outside-link.mkv"));
    await symlink(outside, join(scan, "dir-alias"));
    await symlink(join(mount, "other", "same-mount.mkv"), join(scan, "outside-active.mkv"));
    await mkdir(join(mount, "other"));
    await writeFile(join(mount, "other", "same-mount.mkv"), "fixture");
    await symlink(join(scan, "missing.mkv"), join(scan, "dangling.mkv"));
    const mountInfo = `42 1 0:9 / ${mount} rw - fuse.rclone zurg-magic: rw\n`;
    const auth = { mountInfo, trustedAnchor: scan };
    expect(await isAuthorizedBlFinderFile(join(scan, "inside.mkv"), scan, auth)).toBe(true);
    expect(await isAuthorizedBlFinderFile(join(scan, "inside-link.mkv"), scan, auth)).toBe(true);
    expect(await isAuthorizedBlFinderFile(join(scan, "outside-active.mkv"), scan, auth)).toBe(false);
    expect(await isAuthorizedBlFinderFile(join(scan, "dangling.mkv"), scan, auth)).toBe(false);
    expect(await isAuthorizedBlFinderFile(join(scan, "outside-link.mkv"), scan, auth)).toBe(false);
    expect(await isAuthorizedBlFinderFile(join(scan, "dir-alias", "outside.mkv"), scan, auth)).toBe(false);
    expect(await isAuthorizedBlFinderFile(join(scan, "..", "outside", "outside.mkv"), scan, auth)).toBe(false);
  });

  test("validates scan directories through a fake mount and rejects directory symlinks", async () => {
    fixtureDir = await mkdtemp(join(tmpdir(), "bl-finder-path-"));
    const mount = join(fixtureDir, "mount");
    const scan = join(mount, "special");
    const outside = join(fixtureDir, "outside");
    await mkdir(scan, { recursive: true });
    await mkdir(outside);
    const mountInfo = `42 1 0:9 / ${mount} rw - fuse.rclone zurg-magic: rw\n`;
    expect(findTrustedZurgMountRoot(scan, mountInfo)).toBe(mount);
    expect(await validateBlFinderPath(scan, mountInfo, scan)).toBe(scan);
    await expect(validateBlFinderPath(scan, `42 1 0:9 / ${mount} rw - fuse.rclone other: rw\n`, scan)).rejects.toThrow();
    await expect(validateBlFinderPath(scan, `${mountInfo}43 1 0:10 / ${scan} rw - ext4 /dev/nested rw\n`, scan)).rejects.toThrow();
    await symlink(outside, join(mount, "alias"));
    await expect(validateBlFinderPath(join(mount, "alias"), mountInfo, scan)).rejects.toThrow();
    await expect(validateBlFinderPath(mount, mountInfo, scan)).rejects.toThrow();
  });
});
