import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { isAllowedBlFinderRequest, isAuthorizedBlFinderFile, isStrictZurgDescendant, validateBlFinderPath } from "./bl-finder-security";

let fixtureDir = "";
afterEach(async () => { if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true }); });

describe("BL Finder host and origin boundary", () => {
  test("allows the explicit direct-LAN authorities without credentials", () => {
    expect(isAllowedBlFinderRequest(new NextRequest("http://192.168.1.110:3000/api/bl-finder"))).toBe(true);
    expect(isAllowedBlFinderRequest(new NextRequest("http://scripts.lan:3000/api/bl-finder"))).toBe(true);
  });

  test("rejects unapproved hosts and ignores forwarded identity claims", () => {
    expect(isAllowedBlFinderRequest(new NextRequest("http://localhost:3000/api/bl-finder", { headers: { "x-forwarded-for": "192.168.1.110" } }))).toBe(false);
  });

  test("requires an exact same-origin Origin for mutations", () => {
    const url = "http://192.168.1.110:3000/api/bl-finder/trigger-scan";
    const sameOriginMutation = new NextRequest(url, { method: "POST" });
    sameOriginMutation.headers.set("origin", "http://192.168.1.110:3000");
    expect(isAllowedBlFinderRequest(sameOriginMutation)).toBe(true);
    expect(isAllowedBlFinderRequest(new NextRequest(url, { method: "POST" }))).toBe(false);
    const mismatchedMutation = new NextRequest(url, { method: "POST" });
    mismatchedMutation.headers.set("origin", "http://scripts.lan:3000");
    expect(isAllowedBlFinderRequest(mismatchedMutation)).toBe(false);
    const mismatchedRead = new NextRequest("http://192.168.1.110:3000/api");
    mismatchedRead.headers.set("origin", "http://scripts.lan:3000");
    expect(isAllowedBlFinderRequest(mismatchedRead)).toBe(false);
  });

  test("rejects bad fetch-site values and allows explicitly configured exact authorities", () => {
    const previous = process.env.BL_FINDER_ALLOWED_AUTHORITIES;
    try {
      const crossSite = new NextRequest("http://192.168.1.110:3000/api");
      crossSite.headers.set("sec-fetch-site", "cross-site");
      expect(isAllowedBlFinderRequest(crossSite)).toBe(false);
      const sameSite = new NextRequest("http://192.168.1.110:3000/api");
      sameSite.headers.set("sec-fetch-site", "same-site");
      expect(isAllowedBlFinderRequest(sameSite)).toBe(false);
      process.env.BL_FINDER_ALLOWED_AUTHORITIES = "mc.lan:3000";
      expect(isAllowedBlFinderRequest(new NextRequest("http://mc.lan:3000/api"))).toBe(true);
      expect(isAllowedBlFinderRequest(new NextRequest("http://sub.mc.lan:3000/api"))).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.BL_FINDER_ALLOWED_AUTHORITIES;
      else process.env.BL_FINDER_ALLOWED_AUTHORITIES = previous;
    }
  });

  test("accepts only descendants on the identified Zurg mount", () => {
    const mountInfo = "42 1 0:9 / /mnt/zurg rw - fuse.rclone zurg-magic: rw\n";
    expect(isStrictZurgDescendant("/mnt/zurg/special", mountInfo)).toBe(true);
    expect(isStrictZurgDescendant("/mnt/zurg", mountInfo)).toBe(false);
    expect(isStrictZurgDescendant("/mnt/zurg/../media", mountInfo)).toBe(false);
    expect(isStrictZurgDescendant("/mnt/zurg/special/nested", `${mountInfo}43 1 0:10 / /mnt/zurg/special/nested rw - ext4 /dev/test rw\n`)).toBe(false);
    expect(isStrictZurgDescendant("/mnt/zurg/special", `${mountInfo}43 1 0:10 / /mnt/zurg/special/nested rw - ext4 /dev/test rw\n`)).toBe(false);
    expect(isStrictZurgDescendant("/mnt/zurg/special", `${mountInfo}43 1 0:11 / /mnt/zurg rw - ext4 /dev/other rw\n`)).toBe(false);
    const escaped = String.raw`44 1 0:9 / /mnt/zurg\040folder rw - fuse.rclone zurg-magic: rw` + "\n";
    expect(isStrictZurgDescendant("/mnt/zurg folder/special", escaped, "/mnt/zurg folder")).toBe(true);
    expect(isStrictZurgDescendant("/mnt/zurg/special", "42 1 0:9 / /mnt/zurg rw - fuse.rclone other: rw\n")).toBe(false);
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
    const auth = { mountInfo, mountRoot: mount };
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
    expect(await validateBlFinderPath(scan, mountInfo, mount)).toBe(scan);
    await symlink(outside, join(mount, "alias"));
    await expect(validateBlFinderPath(join(mount, "alias"), mountInfo, mount)).rejects.toThrow();
    await expect(validateBlFinderPath(mount, mountInfo, mount)).rejects.toThrow();
  });
});
