import { getSetting, updateSetting } from "@/lib/db/queries";
import { defaultSidebarLayout, NAV_BY_KEY, NAV_COLORS, NAV_ENTRIES, NAV_ICONS, type NavCustomization, type SidebarLayout } from "@/lib/nav-registry";

export const SIDEBAR_LAYOUT_KEY = "sidebar:layout";

const configurableKeys = new Set(NAV_ENTRIES.filter((entry) => !entry.fixed).map((entry) => entry.key));

export function normalizeSidebarLayout(input: unknown): SidebarLayout {
  if (!input || typeof input !== "object") throw new Error("Layout must be an object");
  const value = input as Record<string, unknown>;
  if (!Array.isArray(value.groups) || value.groups.length === 0) throw new Error("groups must be a non-empty array");
  if (!Array.isArray(value.hidden) || value.hidden.some((key) => typeof key !== "string")) throw new Error("hidden must be an array of strings");
  if (value.customizations !== undefined && (!value.customizations || typeof value.customizations !== "object" || Array.isArray(value.customizations))) throw new Error("customizations must be an object");
  const groupIds = new Set<string>();
  const seen = new Set<string>();
  const groups = value.groups.map((raw, index) => {
    if (!raw || typeof raw !== "object") throw new Error(`groups[${index}] must be an object`);
    const group = raw as Record<string, unknown>;
    const id = typeof group.id === "string" ? group.id.trim() : "";
    const name = typeof group.name === "string" ? group.name.trim() : "";
    if (!id || groupIds.has(id)) throw new Error("group ids must be unique non-empty strings");
    if (!name) throw new Error("group names must be non-empty");
    const defaultCollapsed =
      typeof group.defaultCollapsed === "boolean" ? group.defaultCollapsed :
      typeof group.collapsed === "boolean" ? group.collapsed : undefined;
    if (typeof defaultCollapsed !== "boolean") throw new Error(`group ${id} defaultCollapsed must be boolean`);
    if (group.hidden !== undefined && typeof group.hidden !== "boolean") throw new Error(`group ${id} hidden must be boolean`);
    if (!Array.isArray(group.items) || group.items.some((key) => typeof key !== "string")) throw new Error(`group ${id} items must be strings`);
    groupIds.add(id);
    const items = group.items.map((key) => key.trim());
    for (const key of items) {
      if (!configurableKeys.has(key) || !NAV_BY_KEY[key]) throw new Error(`Unknown or fixed navigation key: ${key}`);
      if (seen.has(key)) throw new Error(`Navigation key appears more than once: ${key}`);
      seen.add(key);
    }
    return { id, name, defaultCollapsed, ...(group.hidden === undefined ? {} : { hidden: group.hidden }), items };
  });

  const hidden = value.hidden.map((key) => key.trim());
  for (const key of hidden) {
    if (!configurableKeys.has(key) || !NAV_BY_KEY[key]) throw new Error(`Unknown or fixed navigation key: ${key}`);
    if (seen.has(key)) throw new Error(`Navigation key appears more than once: ${key}`);
    seen.add(key);
  }
  for (const key of configurableKeys) if (!seen.has(key)) throw new Error(`Missing navigation key: ${key}`);
  const customizations: Record<string, NavCustomization> = {};
  for (const [key, raw] of Object.entries((value.customizations ?? {}) as Record<string, unknown>)) {
    if (!NAV_BY_KEY[key]) throw new Error(`Unknown customization key: ${key}`);
    if (!raw || typeof raw !== "object") throw new Error(`Customization ${key} must be an object`);
    const customization = raw as Record<string, unknown>;
    const icon = typeof customization.icon === "string" ? customization.icon.trim() : "";
    const color = typeof customization.color === "string" ? customization.color.trim() : "";
    if (!NAV_ICONS.includes(icon as typeof NAV_ICONS[number]) || !NAV_COLORS.includes(color as typeof NAV_COLORS[number])) throw new Error(`Invalid customization for ${key}`);
    customizations[key] = { icon, color };
  }
  if (!groupIds.has("ungrouped")) groups.push({ id: "ungrouped", name: "Ungrouped", defaultCollapsed: false, items: [] });
  return { groups, hidden, customizations };
}

function addLegacyArrLanguage(input: unknown): unknown {
  if (!input || typeof input !== "object") return input;
  const value = input as Record<string, unknown>;
  if (!Array.isArray(value.groups) || !Array.isArray(value.hidden)) return input;
  const seen = new Set<string>();
  for (const group of value.groups) {
    if (group && typeof group === "object" && Array.isArray((group as Record<string, unknown>).items)) {
      for (const key of (group as { items: unknown[] }).items) if (typeof key === "string") seen.add(key);
    }
  }
  for (const key of value.hidden) if (typeof key === "string") seen.add(key);
  const missing = [...configurableKeys].filter((key) => !seen.has(key));
  if (missing.length !== 1 || missing[0] !== "arr-language") return input;

  const groups: Array<Record<string, unknown>> = (value.groups as Array<Record<string, unknown>>).map((group) => ({ ...group, items: Array.isArray(group.items) ? [...group.items] : group.items }));
  const hidden = [...value.hidden];
  const driftGroup = groups.find((group) => Array.isArray(group.items) && group.items.includes("arr-drift"));
  if (driftGroup) {
    const items = driftGroup.items as unknown[];
    items.splice(items.indexOf("arr-drift") + 1, 0, "arr-language");
  } else if (hidden.includes("arr-drift")) {
    hidden.splice(hidden.indexOf("arr-drift") + 1, 0, "arr-language");
  } else {
    const group = groups.find((item) => item.id === "monitoring") ?? groups.find((item) => item.id === "ungrouped");
    if (!group || !Array.isArray(group.items)) return input;
    (group.items as unknown[]).push("arr-language");
  }
  return { ...value, groups, hidden };
}

export async function getSidebarLayout(): Promise<SidebarLayout> {
  const stored = await getSetting(SIDEBAR_LAYOUT_KEY);
  if (!stored) return defaultSidebarLayout();
  try {
    return normalizeSidebarLayout(addLegacyArrLanguage(JSON.parse(stored)));
  } catch {
    return defaultSidebarLayout();
  }
}

export async function saveSidebarLayout(layout: SidebarLayout): Promise<SidebarLayout> {
  const normalized = normalizeSidebarLayout(layout);
  await updateSetting(SIDEBAR_LAYOUT_KEY, JSON.stringify(normalized));
  return normalized;
}
