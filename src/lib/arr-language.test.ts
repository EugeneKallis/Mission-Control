import { describe, expect, test } from "bun:test";
import { filterLanguageRows, normalizeAudioLanguages, safeArrHref } from "./arr-language";

describe("Arr language metadata", () => {
  test("normalizes empty and multilingual audio tags without losing actual values", () => {
    expect(normalizeAudioLanguages(undefined)).toEqual(["Unknown"]);
    expect(normalizeAudioLanguages("eng/eng/spa")).toEqual(["English", "Spanish"]);
    expect(normalizeAudioLanguages("fre/eng;jpn,deu|ger;und;zxx")).toEqual(["French", "English", "Japanese", "German", "Unknown"]);
  });

  test("uses exact OR matching and keeps untagged rows under Unknown", () => {
    const rows = [
      { id: "1", title: "One", group: "Show", href: "/series/one", languages: ["English", "Japanese"] },
      { id: "2", title: "Two", group: "Show", href: "/series/two", languages: ["Unknown"] },
    ];
    expect(filterLanguageRows(rows, ["Japanese"]).map((row) => row.id)).toEqual(["1"]);
    expect(filterLanguageRows(rows, ["Unknown"]).map((row) => row.id)).toEqual(["2"]);
    expect(filterLanguageRows(rows, []).map((row) => row.id)).toEqual([]);
  });

  test("preserves configured base paths and strips credentials from links", () => {
    expect(safeArrHref("https://user:secret@example.test/sonarr/base/?apiKey=secret#frag", "/series/show")).toBe("https://example.test/sonarr/base/series/show");
  });

  test("maps malformed language metadata to Unknown", () => {
    expect(normalizeAudioLanguages("not-a-language-tag")).toEqual(["Unknown"]);
  });
});
