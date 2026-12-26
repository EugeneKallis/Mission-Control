import { describe, expect, test } from "bun:test";
import {
  classifyProbeResponse,
  isAllowedPreviewUrl,
  isAllowedPreviewRedirect,
  isConfirmedBroken,
  nextBrokenConfirmation,
  selectScraperPreviews,
  shouldRetryProjectjavForbidden,
} from "./scraper-image-health";

describe("scraper image previews", () => {
  test("removes badge assets before selecting the displayed preview slots", () => {
    expect(selectScraperPreviews("pornrips", "https://x/torrent.png,https://img3.pixhost.cc/a.jpg,https://x/k2s.png,https://img3.pixhost.cc/b.jpg,https://img3.pixhost.cc/c.jpg"))
      .toEqual(["https://img3.pixhost.cc/a.jpg", "https://img3.pixhost.cc/b.jpg"]);
    expect(selectScraperPreviews("projectjav", "https://x/k2s.png,https://images.projectjav.com/a.webp,https://images.projectjav.com/b.webp"))
      .toEqual(["https://images.projectjav.com/a.webp"]);
  });
});

describe("image probe classification and cleanup confirmation", () => {
  test("classifies definitive image failures and leaves auth, throttling, and non-images inconclusive", () => {
    const image = new URL("https://img3.pixhost.cc/a.jpg");
    expect(classifyProbeResponse(404, "image/jpeg", image)).toBe("broken");
    expect(classifyProbeResponse(410, "image/jpeg", image)).toBe("broken");
    expect(classifyProbeResponse(403, "text/html", image)).toBe("inconclusive");
    expect(classifyProbeResponse(429, "text/html", image)).toBe("inconclusive");
    expect(classifyProbeResponse(200, "text/html", image)).toBe("inconclusive");
    expect(classifyProbeResponse(200, "image/png", new URL("https://pixhost.cc/image/removed.png"))).toBe("broken");
    expect(classifyProbeResponse(200, "image/png", new URL("http://pixhost.cc/image/removed.png"))).toBe("inconclusive");
    expect(classifyProbeResponse(200, "image/webp", new URL("https://images.projectjav.com/a.webp"))).toBe("healthy");
  });

  test("allows only exact HTTPS source destinations and the known PixHost placeholder", () => {
    const allowed = (source: "projectjav" | "pornrips", value: string) => isAllowedPreviewUrl(source, new URL(value));
    expect(allowed("projectjav", "https://images.projectjav.com/a.webp")).toBe(true);
    expect(allowed("projectjav", "https://evil.example/a.webp")).toBe(false);
    expect(allowed("projectjav", "https://images.projectjav.com.evil/a.webp")).toBe(false);
    expect(allowed("projectjav", "http://images.projectjav.com/a.webp")).toBe(false);
    expect(allowed("projectjav", "https://user@images.projectjav.com/a.webp")).toBe(false);
    expect(allowed("pornrips", "https://img3.pixhost.cc/a.jpg")).toBe(true);
    expect(allowed("pornrips", "https://pixhost.cc/image/removed.png")).toBe(false);
    expect(allowed("pornrips", "https://pixhost.cc/other.png")).toBe(false);
  });

  test("classifies the exact removed PixHost redirect as broken and other redirects as inconclusive", () => {
    const initial = new URL("https://img3.pixhost.cc/a.jpg");
    const removed = new URL("https://pixhost.cc/image/removed.png");
    const other = new URL("https://pixhost.cc/image/other.png");
    expect(isAllowedPreviewRedirect("pornrips", initial, removed)).toBe(true);
    expect(classifyProbeResponse(200, "image/png", removed)).toBe("broken");
    expect(isAllowedPreviewRedirect("pornrips", initial, other)).toBe(false);
  });

  test("retries only ProjectJAV image 403 once by policy and permits only same-host or exact removed-image redirects", () => {
    const project = new URL("https://images.projectjav.com/a.webp");
    expect(shouldRetryProjectjavForbidden("projectjav", project, 403)).toBe(true);
    expect(shouldRetryProjectjavForbidden("projectjav", project, 404)).toBe(false);
    expect(shouldRetryProjectjavForbidden("pornrips", project, 403)).toBe(false);
    expect(isAllowedPreviewRedirect("projectjav", project, new URL("https://images.projectjav.com/b.webp"))).toBe(true);
    expect(isAllowedPreviewRedirect("projectjav", project, new URL("https://evil.example/b.webp"))).toBe(false);
    const pixhost = new URL("https://img3.pixhost.cc/a.jpg");
    expect(isAllowedPreviewRedirect("pornrips", pixhost, new URL("https://pixhost.cc/image/removed.png"))).toBe(true);
    expect(isAllowedPreviewRedirect("pornrips", pixhost, new URL("https://pixhost.cc/image/other.png"))).toBe(false);
  });

  test("requires a second broken pass at least 20 hours later and resets on recovery or URL change", () => {
    const t0 = 1_000_000;
    const first = nextBrokenConfirmation(undefined, "u1", "broken", t0)!;
    expect(isConfirmedBroken(first, "u1", t0 + 20 * 60 * 60 * 1000 - 1)).toBe(false);
    expect(isConfirmedBroken(nextBrokenConfirmation(first, "u1", "broken", t0 + 20 * 60 * 60 * 1000), "u1", t0 + 20 * 60 * 60 * 1000)).toBe(true);
    expect(nextBrokenConfirmation(first, "u1", "healthy", t0 + 30 * 60 * 60 * 1000)).toBeUndefined();
    expect(nextBrokenConfirmation(first, "u1", "inconclusive", t0 + 30 * 60 * 60 * 1000)).toBeUndefined();
    const changed = nextBrokenConfirmation(first, "u2", "broken", t0 + 30 * 60 * 60 * 1000)!;
    expect(changed.firstBrokenAt).toBe(t0 + 30 * 60 * 60 * 1000);
  });
});
