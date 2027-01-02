import { describe, expect, test } from "bun:test";
import { filterLanguageRows, normalizeAudioLanguages, safeArrHref } from "./arr-language";

describe("Arr language metadata", () => {
  test("normalizes empty and multilingual audio tags without losing actual values", () => {
    expect(normalizeAudioLanguages(undefined)).toEqual(["Unknown"]);
    expect(normalizeAudioLanguages("eng/eng/spa")).toEqual(["English", "Spanish"]);
    expect(normalizeAudioLanguages("fre/eng;jpn,deu|ger;und;zxx")).toEqual(["French", "English", "Japanese", "German", "Unknown"]);
  });

  test("excludes preferred audio, reports missing known tags, and separates unknown rows", () => {
    const rows = [
      { id: "1", title: "One", group: "Show", href: "/series/one", languages: ["English", "Japanese"] },
      { id: "2", title: "Two", group: "Show", href: "/series/two", languages: ["Unknown"] },
      { id: "3", title: "Three", group: "Show", href: "/series/three", languages: ["French", "German"] },
      { id: "4", title: "Four", group: "Show", href: "/series/four", languages: ["Korean", "Unknown"] },
      { id: "5", title: "Five", group: "Show", href: "/series/five", languages: [] },
    ];
    expect(filterLanguageRows(rows, ["Japanese"])).toEqual({
      missing: [rows[2], rows[3]],
      unknown: [rows[1], rows[4]],
    });
    expect(filterLanguageRows(rows, ["English"])).toEqual({
      missing: [rows[2], rows[3]],
      unknown: [rows[1], rows[4]],
    });
    expect(filterLanguageRows(rows, [])).toEqual({ missing: [], unknown: [] });
    expect(filterLanguageRows(rows, ["Unknown"])).toEqual({ missing: [], unknown: [] });
  });

  test("preserves configured base paths and strips credentials from links", () => {
    expect(safeArrHref("https://user:secret@example.test/sonarr/base/?apiKey=secret#frag", "/series/show")).toBe("https://example.test/sonarr/base/series/show");
  });

  test("maps malformed language metadata to Unknown", () => {
    expect(normalizeAudioLanguages("not-a-language-tag")).toEqual(["Unknown"]);
  });

  test("does not treat a generic multilingual tag as an identified language", () => {
    expect(normalizeAudioLanguages("mul/und")).toEqual(["Unknown"]);
  });
});
