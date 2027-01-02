export const LXC_PINS_KEY = "mission-control:lxc-pins:v1";

export function readLxcPins(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(LXC_PINS_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((pin): pin is string => typeof pin === "string") : [];
  } catch {
    return [];
  }
}

export function writeLxcPins(pins: string[]) {
  try { localStorage.setItem(LXC_PINS_KEY, JSON.stringify(pins)); } catch { /* storage may be blocked */ }
}
