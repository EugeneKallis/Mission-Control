import { describe, expect, test } from "bun:test";
import { defaultSidebarLayout, NAV_BY_KEY } from "./nav-registry";

describe("Arr Language navigation", () => {
  test("appears next to Arr Drift in the default layout and is customizable", () => {
    const items = defaultSidebarLayout().groups.flatMap((group) => group.items);
    expect(items.indexOf("arr-language")).toBe(items.indexOf("arr-drift") + 1);
    expect(NAV_BY_KEY["arr-language"]).toMatchObject({ label: "Arr Language", href: "/arr-language" });
  });
});
