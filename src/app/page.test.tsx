import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { fireEvent, render, screen, waitFor, within } from "@/test-utils/render";
import { defaultSidebarLayout } from "@/lib/nav-registry";
mock.module("next/link", () => ({ default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => <a href={href} {...props}>{children}</a> }));
mock.module("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: mock(), replace: mock() }), useSearchParams: () => new URLSearchParams() }));

let connected = false;
let liveLines = ["fixture output"];
const originalFetch = globalThis.fetch;
const fetchMock = mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

mock.module("@/components/toast-provider", () => ({ ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>, useToast: () => ({ showToast: mock() }) }));
mock.module("@/hooks/use-live-stream", () => ({
  useLiveStream: () => ({ lines: liveLines, isConnected: connected, clearLines: mock(), containerRef: { current: null }, handleScroll: mock(), setIsAutoScroll: mock() }),
}));

const { default: Home } = await import("./page");

const macroGroups = [{ group: { id: 1, name: "Utilities", ord: 0 }, macros: [{ id: 42, name: "Cleanup", description: "Remove stale files", groupName: "Utilities", ord: 0, commands: "[]" }] }];

beforeEach(() => {
  connected = true;
  liveLines = ["fixture output"];
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const layout = defaultSidebarLayout();
  layout.groups = layout.groups.map((group) => ({ ...group, items: group.items.filter((item) => item !== "history") }));
  layout.hidden = ["history"];
  layout.customizations.chat = { icon: "settings", color: "rose" };
  fetchMock.mockImplementation(async (input, init) => {
    if (String(input) === "/api/macros") return new Response(JSON.stringify(macroGroups), { status: 200 });
    if (String(input) === "/api/sidebar/layout") return new Response(JSON.stringify(layout), { status: 200 });
    if (String(input) === "/api/run/42" && init?.method === "POST") return new Response(JSON.stringify({ ok: true }), { status: 200 });
    return new Response("{}", { status: 200 });
  });
});


test("starts on Dashboard with organized macro and page cards", async () => {
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  await waitFor(() => expect(within(dashboard).getByRole("button", { name: /Cleanup/ })).toBeInTheDocument());
  expect(screen.getByRole("tab", { name: "Dashboard" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "Dashboard" })).toHaveAttribute("tabindex", "0");
  expect(screen.getByRole("tab", { name: "Terminal" })).toHaveAttribute("tabindex", "-1");
  expect(document.getElementById("home-panel-dashboard")).not.toHaveAttribute("hidden");
  expect(document.getElementById("home-panel-terminal")).toHaveAttribute("hidden");
  expect(within(dashboard).getByText("Utilities")).toBeInTheDocument();
  expect(within(dashboard).getAllByRole("link", { name: /History/ })).toHaveLength(1);
  expect(within(dashboard).getAllByRole("link", { name: /Navigation/ })).toHaveLength(1);
  for (const label of ["Pi Agent", "Pi Settings", "Scheduled Tasks"]) {
    const shortcut = within(dashboard).getByRole("link", { name: new RegExp(label) });
    expect(shortcut.parentElement?.className).toContain("grid-cols-1");
    expect(shortcut.querySelector("span.min-w-0.flex-1")?.className).not.toContain("truncate");
  }
  expect(screen.getByRole("tab", { name: "Dashboard" }).className).toContain("bg-primary/15");
});
test("uses navbar icon and color customizations on page cards", async () => {
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  await waitFor(() => expect(within(dashboard).getByText("Pi Agent")).toBeInTheDocument());
  const link = within(dashboard).getByText("Pi Agent").closest("a");
  const icon = link?.querySelector(".material-symbols-outlined");
  expect(icon?.textContent).toBe("settings");
  expect(icon?.parentElement?.className).toContain("text-rose-500");
});

test("keeps the terminal panel as a constrained flex column for scrolling", () => {
  render(<Home />);
  const terminal = document.getElementById("home-panel-terminal")!;
  expect(terminal.classList.contains("flex")).toBe(true);
  expect(terminal.className).toContain("flex-col");
  expect(terminal.className).toContain("min-h-0");
  expect(terminal.querySelector(".overflow-y-auto")).not.toBeNull();
});

test("supports keyboard tab movement and one-click macro transition", async () => {
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  await waitFor(() => expect(within(dashboard).getByRole("button", { name: /Cleanup/ })).toBeInTheDocument());
  const dashboardTab = screen.getByRole("tab", { name: "Dashboard" });
  fireEvent.keyDown(dashboardTab, { key: "ArrowRight" });
  const terminalTab = screen.getByRole("tab", { name: "Terminal" });
  expect(terminalTab).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect((document.activeElement as HTMLElement | null)?.id).toBe("home-tab-terminal"));
  fireEvent.keyDown(terminalTab, { key: "ArrowLeft" });
  expect(dashboardTab.getAttribute("aria-selected")).toBe("true");
  fireEvent.click(within(dashboard).getByRole("button", { name: /Cleanup/ }));
  await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => input === "/api/run/42")).toHaveLength(1));
  expect(terminalTab).toHaveAttribute("aria-selected", "true");
  expect(within(dashboard).getByText("Cleanup")).toBeInTheDocument();
  fireEvent.click(dashboardTab);
});

test("shows macro load failure and retries without losing prior data", async () => {
  fetchMock.mockImplementation(async (input) => String(input) === "/api/macros" ? new Response("bad", { status: 500 }) : new Response("{}", { status: 200 }));
  render(<Home />);
  await waitFor(() => expect(screen.getByText("Unable to load macros.")).toBeInTheDocument());
  fetchMock.mockImplementation(async (input) => String(input) === "/api/macros" ? new Response(JSON.stringify(macroGroups), { status: 200 }) : new Response("{}", { status: 200 }));
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  const dashboard = document.getElementById("home-panel-dashboard")!;
  await waitFor(() => expect(within(dashboard).getByRole("button", { name: /Cleanup/ })).toBeInTheDocument());
});


test("shows pinned macros first in sidebar order without duplicate cards and runs them in the terminal", async () => {
  const groups = [
    { group: { id: 1, name: "Utilities", ord: 0 }, macros: [
      { ...macroGroups[0].macros[0], isPinned: true },
      { ...macroGroups[0].macros[0], id: 43, name: "Unpinned utility", isPinned: false },
    ] },
    { group: { id: 2, name: "Maintenance", ord: 1 }, macros: [
      { ...macroGroups[0].macros[0], id: 44, name: "Another pinned action", isPinned: true },
    ] },
  ];
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => String(input) === "/api/macros"
    ? Response.json(groups) : fallback(input, init));
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  await waitFor(() => expect(within(dashboard).getByRole("region", { name: "Pinned macros" })).toBeInTheDocument());
  const pinned = within(dashboard).getByRole("region", { name: "Pinned macros" });
  expect(within(pinned).getAllByRole("button").map((button) => button.textContent)).toEqual([
    "terminalCleanupRemove stale filesplay_arrow",
    "terminalAnother pinned actionRemove stale filesplay_arrow",
  ]);
  expect(within(dashboard).getAllByRole("button")).toHaveLength(3);
  expect(within(pinned).queryByText("Unpinned utility")).toBeNull();
  expect(within(dashboard).queryByText("Maintenance")).toBeNull();
  expect(within(dashboard).getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Pinned shortcuts", "Macros", "Pages"]);
  fireEvent.click(within(pinned).getByRole("button", { name: /Cleanup/ }));
  expect(fetchMock.mock.calls.filter(([input, init]) => input === "/api/run/42" && init?.method === "POST")).toHaveLength(1);
  expect(screen.getByRole("tab", { name: "Terminal" })).toHaveAttribute("aria-selected", "true");
});


test("updates dashboard pins after a successful sidebar pin change", async () => {
  let isPinned = false;
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    if (String(input) === "/api/macros/42" && init?.method === "PUT") {
      isPinned = JSON.parse(init.body as string).isPinned;
      return Response.json({ isPinned });
    }
    if (String(input) === "/api/macros") return Response.json([{ ...macroGroups[0], macros: [{ ...macroGroups[0].macros[0], isPinned }] }]);
    return fallback(input, init);
  });
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  const sidebar = document.querySelector("aside")!;
  await waitFor(() => expect(within(sidebar).getByRole("button", { name: "Pin Cleanup" })).toBeInTheDocument());
  fireEvent.click(within(sidebar).getByRole("button", { name: "Pin Cleanup" }));
  await waitFor(() => expect(within(dashboard).getByRole("region", { name: "Pinned macros" })).toBeInTheDocument());
  fireEvent.click(within(sidebar).getByRole("button", { name: "Unpin Cleanup" }));
  await waitFor(() => expect(within(dashboard).queryByRole("region", { name: "Pinned macros" })).toBeNull());
  expect(within(dashboard).getAllByRole("button", { name: /Cleanup/ })).toHaveLength(1);
}, 15000);


for (const [label, groups] of [
  ["empty", []],
  ["empty groups", [{ ...macroGroups[0], macros: [] }]],
  ["unpinned", macroGroups],
  ["all pinned", [{ ...macroGroups[0], macros: [{ ...macroGroups[0].macros[0], isPinned: true }] }]],
] as const) {
  test(`handles ${label} macro lists without duplicate or empty pin groups`, async () => {
    const fallback = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => String(input) === "/api/macros" ? Response.json(groups) : fallback(input, init));
    render(<Home />);
    const dashboard = document.getElementById("home-panel-dashboard")!;
    await waitFor(() => expect(within(dashboard).queryByText("Loading macros…")).toBeNull());
    expect(within(dashboard).queryByRole("region", { name: "Pinned macros" }) !== null).toBe(label === "all pinned");
    expect(within(dashboard).queryAllByRole("button", { name: /Cleanup/ })).toHaveLength(label === "unpinned" || label === "all pinned" ? 1 : 0);
    expect(within(dashboard).queryByText("No macros configured.") !== null).toBe(label === "empty" || label === "empty groups");
    if (label === "all pinned") expect(within(dashboard).queryByText("Utilities")).toBeNull();
  });
}

test("does not display or run pinned macros from a denied list response", async () => {
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => String(input) === "/api/macros"
    ? Response.json([{ ...macroGroups[0], macros: [{ ...macroGroups[0].macros[0], isPinned: true }] }], { status: 403 })
    : fallback(input, init));
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  await waitFor(() => expect(within(dashboard).getByText("Unable to load macros.")).toBeInTheDocument());
  expect(within(dashboard).queryByRole("region", { name: "Pinned macros" })).toBeNull();
  expect(within(dashboard).queryByRole("button", { name: /Cleanup/ })).toBeNull();
  expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith("/api/run/"))).toBe(false);
});
