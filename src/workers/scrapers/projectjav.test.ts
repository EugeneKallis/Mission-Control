/**
 * Unit tests for src/workers/scrapers/projectjav.ts
 *
 * Covers parsing and pagination with hand-crafted HTML fixtures. The
 * site uses a `.video-item` selector with a `.name a` (title + page
 * URL), `.img-area img` (with data-srcset), a `.badge-secondary` tag
 * list, and a file table with magnet + size + seeds + leechers.
 */

import { afterEach, describe, expect, mock, test } from "bun:test";
import { parseProjectJAVListing, runProjectJAVScrape } from "./projectjav";

describe("parseProjectJAVListing", () => {
  test("returns an empty array when there are no video items", () => {
    expect(parseProjectJAVListing("<html><body>nope</body></html>")).toEqual([]);
  });

  test("parses a full item with all fields", () => {
    const html = `<html><body>
      <div class="video-item">
        <div class="name"><a href="/video/abc-123/">Some Scene Title</a></div>
        <div class="img-area">
          <img data-srcset="https://cdn.example.com/abc-1x.jpg 1x, https://cdn.example.com/abc-2x.jpg 2x" />
        </div>
        <span class="badge-secondary"><a>Big Tits</a></span>
        <span class="badge-secondary"><a>POV</a></span>
        <table>
          <tr>
            <td><a href="magnet:?xt=urn:btih:DEADBEEF">magnet</a></td>
            <td>1.2gb</td>
            <td>S: 100</td>
            <td>L: 5</td>
          </tr>
        </table>
      </div>
    </body></html>`;

    const items = parseProjectJAVListing(html);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Some Scene Title");
    expect(items[0].pageURL).toBe("https://projectjav.com/video/abc-123/");
    expect(items[0].image).toBe("https://cdn.example.com/abc-2x.jpg");
    expect(items[0].tags).toEqual(["Big Tits", "POV"]);
    expect(items[0].files).toHaveLength(1);
    expect(items[0].files[0].magnet).toBe("magnet:?xt=urn:btih:DEADBEEF");
    expect(items[0].files[0].fileSize).toBe("1.2gb");
    expect(items[0].files[0].seeds).toBe(100);
    expect(items[0].files[0].leechers).toBe(5);
  });

  test("decodes ProjectJAV's double-escaped magnet separators without URL-decoding values", () => {
    const magnet = "magnet:?xt=urn:btih:29ca1178bf03028c80462970c39841bc350d3072"
      + "&dn=Scene%20%26%20Title%26amp%3B&tr=udp%3A%2F%2Ftracker.example%3A80%2Fannounce";

    for (const href of [magnet, magnet.replaceAll("&", "&amp;"), magnet.replaceAll("&", "&amp;amp;")]) {
      const html = `<div class="video-item">
        <div class="name"><a href="/video/example/">Example</a></div>
        <table><tr><td><a href="${href}">magnet</a></td></tr></table>
      </div>`;
      const parsed = parseProjectJAVListing(html)[0].files[0].magnet;
      expect(parsed).toBe(magnet);
      expect([...new URL(parsed).searchParams.keys()]).toEqual(["xt", "dn", "tr"]);
    }
  });

  test("keeps an absolute page URL untouched", () => {
    const html = `<div class="video-item">
      <div class="name"><a href="https://other.example.com/v/1">X</a></div>
      <div class="img-area"><img src="https://cdn.example.com/x.jpg" /></div>
      <table>
        <tr>
          <td><a href="magnet:?xt=urn:btih:AAAA">m</a></td>
          <td>500mb</td><td>S: 1</td><td>L: 0</td>
        </tr>
      </table>
    </div>`;
    const items = parseProjectJAVListing(html);
    expect(items[0].pageURL).toBe("https://other.example.com/v/1");
  });

  test("skips placeholder nocover images", () => {
    const html = `<div class="video-item">
      <div class="name"><a href="/v/x">Hidden</a></div>
      <div class="img-area"><img src="https://cdn.example.com/images/nocover.jpeg" /></div>
    </div>`;
    expect(parseProjectJAVListing(html)).toEqual([]);
  });

  test("falls back to data-src / src when data-srcset is missing", () => {
    const html = `<div class="video-item">
      <div class="name"><a href="/v/x">X</a></div>
      <div class="img-area"><img data-src="https://cdn.example.com/data-src.jpg" /></div>
      <table>
        <tr>
          <td><a href="magnet:?xt=urn:btih:AAAA">m</a></td>
          <td>500mb</td><td>S: 1</td><td>L: 0</td>
        </tr>
      </table>
    </div>`;
    expect(parseProjectJAVListing(html)[0].image).toBe("https://cdn.example.com/data-src.jpg");

    const html2 = `<div class="video-item">
      <div class="name"><a href="/v/x">X</a></div>
      <div class="img-area"><img src="https://cdn.example.com/src.jpg" /></div>
      <table>
        <tr>
          <td><a href="magnet:?xt=urn:btih:AAAA">m</a></td>
          <td>500mb</td><td>S: 1</td><td>L: 0</td>
        </tr>
      </table>
    </div>`;
    expect(parseProjectJAVListing(html2)[0].image).toBe("https://cdn.example.com/src.jpg");
  });

  test("skips items missing the page URL", () => {
    const html = `<div class="video-item">
      <div class="name"><span>No Link</span></div>
      <div class="img-area"><img src="https://cdn.example.com/x.jpg" /></div>
    </div>`;
    expect(parseProjectJAVListing(html)).toEqual([]);
  });

  test("skips items with no magnet files", () => {
    const html = `<div class="video-item">
      <div class="name"><a href="/v/x">X</a></div>
      <div class="img-area"><img src="https://cdn.example.com/x.jpg" /></div>
      <table><tr><td>no magnet</td></tr></table>
    </div>`;
    expect(parseProjectJAVListing(html)).toEqual([]);
  });

  test("parses multiple files in a single item", () => {
    const html = `<div class="video-item">
      <div class="name"><a href="/v/x">X</a></div>
      <div class="img-area"><img src="https://cdn.example.com/x.jpg" /></div>
      <table>
        <tr>
          <td><a href="magnet:?xt=urn:btih:1111">m</a></td>
          <td>1gb</td><td>S: 1</td><td>L: 0</td>
        </tr>
        <tr>
          <td><a href="magnet:?xt=urn:btih:2222">m</a></td>
          <td>500mb</td><td>S: 5</td><td>L: 1</td>
        </tr>
      </table>
    </div>`;
    const items = parseProjectJAVListing(html);
    expect(items[0].files).toHaveLength(2);
    expect(items[0].files[0].magnet).toBe("magnet:?xt=urn:btih:1111");
    expect(items[0].files[1].magnet).toBe("magnet:?xt=urn:btih:2222");
  });

  test("seeds / leechers parser drops 's:' and 'l:' prefixes", () => {
    const html = `<div class="video-item">
      <div class="name"><a href="/v/x">X</a></div>
      <div class="img-area"><img src="https://cdn.example.com/x.jpg" /></div>
      <table>
        <tr>
          <td><a href="magnet:?xt=urn:btih:1111">m</a></td>
          <td>1gb</td><td>s: 42</td><td>l: 7</td>
        </tr>
      </table>
    </div>`;
    const items = parseProjectJAVListing(html);
    expect(items[0].files[0].seeds).toBe(42);
    expect(items[0].files[0].leechers).toBe(7);
  });

  test("seeds / leechers with non-numeric text default to 0", () => {
    const html = `<div class="video-item">
      <div class="name"><a href="/v/x">X</a></div>
      <div class="img-area"><img src="https://cdn.example.com/x.jpg" /></div>
      <table>
        <tr>
          <td><a href="magnet:?xt=urn:btih:1111">m</a></td>
          <td>1gb</td><td>--</td><td>n/a</td>
        </tr>
      </table>
    </div>`;
    const items = parseProjectJAVListing(html);
    expect(items[0].files[0].seeds).toBe(0);
    expect(items[0].files[0].leechers).toBe(0);
  });

  test("title whitespace is collapsed (multi-line name -> single space)", () => {
    const html = `<div class="video-item">
      <div class="name"><a href="/v/x">
        Multi
        Line
        Title
      </a></div>
      <div class="img-area"><img src="https://cdn.example.com/x.jpg" /></div>
      <table>
        <tr>
          <td><a href="magnet:?xt=urn:btih:1111">m</a></td>
          <td>1gb</td><td>S: 1</td><td>L: 0</td>
        </tr>
      </table>
    </div>`;
    const items = parseProjectJAVListing(html);
    expect(items[0].title).toBe("Multi Line Title");
  });
});

describe("runProjectJAVScrape", () => {
  const originalFetch = globalThis.fetch;
  const scrapeResultExists = mock(async (_uniqueKey: string) => false);
  const createScrapeResult = mock(async (_result: { title: string; tags: string }) => {});

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function listing(title: string, tag: string) {
    return `<div class="video-item">
      <div class="name"><a href="/video/${title}/">${title}</a></div>
      <span class="badge-secondary"><a>${tag}</a></span>
      <table><tr><td><a href="magnet:?xt=urn:btih:${title}">magnet</a></td></tr></table>
    </div>`;
  }

  function listingWithTags(title: string, tags: string[]) {
    return `<div class="video-item">
      <div class="name"><a href="/video/${title}/">${title}</a></div>
      ${tags.map((tag) => `<span class="badge-secondary"><a>${tag}</a></span>`).join("")}
      <table><tr><td><a href="magnet:?xt=urn:btih:${title}">magnet</a></td></tr></table>
    </div>`;
  }

  test("skips whole Image Video tags and scans past an excluded-only page", async () => {
    mock.module("@/lib/db/queries", () => ({ scrapeResultExists, createScrapeResult }));
    scrapeResultExists.mockClear();
    createScrapeResult.mockClear();
    const fetchPage = mock(async () => new Response("<div class='video-item'></div>"))
      .mockResolvedValueOnce(new Response(listing("AAAA", " Image Video ")))
      .mockResolvedValueOnce(new Response(
        listing("BBBB", " iMaGe ViDeO ") + listing("CCCC", "Image Video Preview"),
      ));
    globalThis.fetch = fetchPage as unknown as typeof fetch;

    expect(await runProjectJAVScrape()).toEqual({ pages: 2, inserted: 1 });
    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(scrapeResultExists.mock.calls).toEqual([["magnet:?xt=urn:btih:CCCC|"]]);
    expect(createScrapeResult).toHaveBeenCalledTimes(1);
    expect(createScrapeResult).toHaveBeenCalledWith(expect.objectContaining({
      title: "CCCC",
      tags: "Image Video Preview",
    }));
  });

  test("skips exact Urination tags across mixed-case trimmed multi-tag listings", async () => {
    mock.module("@/lib/db/queries", () => ({ scrapeResultExists, createScrapeResult }));
    scrapeResultExists.mockClear();
    createScrapeResult.mockClear();
    const fetchPage = mock(async () => new Response("<div class='video-item'></div>"))
      .mockResolvedValueOnce(new Response(
        listingWithTags("DROP", ["ordinary", "  uRiNaTiOn  "])
          + listingWithTags("LONG", ["Urination Video"])
          + listing("TITLE", "ordinary"),
      ));
    globalThis.fetch = fetchPage as unknown as typeof fetch;

    expect(await runProjectJAVScrape()).toEqual({ pages: 1, inserted: 2 });
    expect(scrapeResultExists.mock.calls).toEqual([
      ["magnet:?xt=urn:btih:LONG|"],
      ["magnet:?xt=urn:btih:TITLE|"],
    ]);
    expect(createScrapeResult).toHaveBeenCalledTimes(2);
  });

  test("skips exact Breast Milk tags across mixed-case trimmed multi-tag listings", async () => {
    mock.module("@/lib/db/queries", () => ({ scrapeResultExists, createScrapeResult }));
    scrapeResultExists.mockClear();
    createScrapeResult.mockClear();
    const fetchPage = mock(async () => new Response("<div class='video-item'></div>"))
      .mockResolvedValueOnce(new Response(
        listingWithTags("DROP", ["ordinary", "  bReAsT mIlK  "])
          + listingWithTags("LONG", ["Breast Milk Video"])
          + listing("TITLE", "ordinary"),
      ));
    globalThis.fetch = fetchPage as unknown as typeof fetch;

    expect(await runProjectJAVScrape()).toEqual({ pages: 1, inserted: 2 });
    expect(scrapeResultExists.mock.calls).toEqual([
      ["magnet:?xt=urn:btih:LONG|"],
      ["magnet:?xt=urn:btih:TITLE|"],
    ]);
    expect(createScrapeResult).toHaveBeenCalledTimes(2);
  });

  test("skips VR tag variants before DB lookups and continues pagination", async () => {
    mock.module("@/lib/db/queries", () => ({ scrapeResultExists, createScrapeResult }));
    scrapeResultExists.mockClear();
    createScrapeResult.mockClear();
    const fetchPage = mock(async () => new Response("<div class='video-item'></div>"))
      .mockResolvedValueOnce(new Response(
        listing("VR1", "VR")
          + listingWithTags("VR2", ["ordinary", "VR Video"])
          + listing("VR3", "3D VR")
          + listing("VR4", "VR180")
          + listing("VR5", "VR-180")
          + listing("VR6", "Virtual Reality")
          + listing("VR7", "Image Video")
          + listing("VR8", "Image Video Preview"),
      ))
      .mockResolvedValueOnce(new Response(
        listing("VR9", "8kVr")
          + listing("OK1", "AVR")
          + listing("OK2", "Image Video Preview")
          + listing("OK3", "ordinary"),
      ));
    globalThis.fetch = fetchPage as unknown as typeof fetch;

    expect(await runProjectJAVScrape()).toEqual({ pages: 2, inserted: 4 });
    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(scrapeResultExists.mock.calls).toEqual([
      ["magnet:?xt=urn:btih:VR8|"],
      ["magnet:?xt=urn:btih:OK1|"],
      ["magnet:?xt=urn:btih:OK2|"],
      ["magnet:?xt=urn:btih:OK3|"],
    ]);
    expect(createScrapeResult).toHaveBeenCalledTimes(4);
  });

  test("stops at an empty or unparseable page", async () => {
    for (const html of ["", "<div class='video-item'></div>"]) {
      const fetchPage = mock(async () => new Response(html));
      globalThis.fetch = fetchPage as unknown as typeof fetch;

      expect(await runProjectJAVScrape()).toEqual({ pages: 0, inserted: 0 });
      expect(fetchPage).toHaveBeenCalledTimes(1);
    }
  });
});
