import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { fireEvent, render, screen, waitFor, within } from "@/test-utils/render";
import { defaultSidebarLayout } from "@/lib/nav-registry";
mock.module("next/link", () => ({ default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => <a href={href} {...props}>{children}</a> }));
mock.module("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: mock(), replace: mock() }), useSearchParams: () => new URLSearchParams() }));

let connected = false;
let liveLines = ["fixture output"];
const originalFetch = globalThis.fetch;
const fetchMock = mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
let globalPins: { type: "lxc"; endpointId: number; vmid: number }[] = [];

mock.module("@/components/toast-provider", () => ({ ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>, useToast: () => ({ showToast: mock() }) }));
mock.module("@/hooks/use-live-stream", () => ({
  useLiveStream: () => ({ lines: liveLines, isConnected: connected, clearLines: mock(), containerRef: { current: null }, handleScroll: mock(), setIsAutoScroll: mock() }),
}));

const { default: Home } = await import("./page");

const macroGroups = [{ group: { id: 1, name: "Utilities", ord: 0 }, macros: [{ id: 42, name: "Cleanup", description: "Remove stale files", groupName: "Utilities", ord: 0, commands: "[]", isPinned: true }] }];

beforeEach(() => {
  globalPins = [];
  connected = true;
  liveLines = ["fixture output"];
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const layout = defaultSidebarLayout();
  layout.groups = layout.groups.map((group) => ({ ...group, items: group.items.filter((item) => item !== "history") }));
  layout.hidden = ["history"];
  layout.customizations.chat = { icon: "settings", color: "rose" };
  fetchMock.mockImplementation(async (input, init) => {
    if (String(input) === "/api/pve/pins") return Response.json({ pins: globalPins });
    if (String(input) === "/api/macros") return new Response(JSON.stringify(macroGroups), { status: 200 });
    if (String(input) === "/api/sidebar/layout") return new Response(JSON.stringify(layout), { status: 200 });
    if (String(input) === "/api/run/42" && init?.method === "POST") return new Response(JSON.stringify({ ok: true }), { status: 200 });
    return new Response("{}", { status: 200 });
  });
});


test("starts on Dashboard with only pinned macro shortcuts", async () => {
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  await waitFor(() => expect(within(dashboard).getByRole("button", { name: /Cleanup/ })).toBeInTheDocument());
  expect(screen.getByRole("tab", { name: "Dashboard" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "Dashboard" })).toHaveAttribute("tabindex", "0");
  expect(screen.getByRole("tab", { name: "Terminal" })).toHaveAttribute("tabindex", "-1");
  expect(document.getElementById("home-panel-dashboard")).not.toHaveAttribute("hidden");
  expect(document.getElementById("home-panel-terminal")).toHaveAttribute("hidden");
  expect(within(dashboard).getByRole("region", { name: "Pinned macros" })).toBeInTheDocument();
  expect(within(dashboard).queryByRole("heading", { name: "Pages" })).toBeNull();
  expect(within(dashboard).queryByText("Utilities")).toBeNull();
});

test("does not load or display sidebar page customization cards", async () => {
  render(<Home />);
  await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input) === "/api/macros")).toBe(true));
  expect(document.getElementById("home-panel-dashboard")?.querySelectorAll("a")).toHaveLength(0);
});

test("shows only pinned macros and pinned LXC, with no page grid or unpinned macro groups", async () => {
  const groups = [{ ...macroGroups[0], macros: [
    { ...macroGroups[0].macros[0], isPinned: true },
    { ...macroGroups[0].macros[0], id: 43, name: "Unpinned utility", isPinned: false },
  ] }];
  globalPins = [{ type: "lxc", endpointId: 1, vmid: 200 }];
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => String(input) === "/api/macros"
    ? Response.json(groups)
    : String(input) === "/api/pve/status"
      ? Response.json({ endpoints: [{ id: 1, name: "Main Cluster", online: true, apiUrl: "https://pve.test", nodes: [{ node: "pve-1", status: "online", vms: [], containers: [{ vmid: 200, name: "nginx-ct", status: "running" }], storage: [] }] }], fetchedAt: "2027-01-01T00:00:00.000Z" })
      : fallback(input, init));
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  await waitFor(() => expect(within(dashboard).getByRole("region", { name: "Pinned LXC" })).toBeInTheDocument());
  expect(within(dashboard).getByRole("button", { name: /Cleanup/ })).toBeInTheDocument();
  expect(within(dashboard).getByText("nginx-ct", { exact: true })).toBeInTheDocument();
  expect(within(dashboard).queryByText("Unpinned utility")).toBeNull();
  expect(within(dashboard).queryByRole("heading", { name: "Pages" })).toBeNull();
  expect(within(dashboard).queryByText("Utilities")).toBeNull();
  expect(fetchMock.mock.calls.some(([input]) => String(input) === "/api/pve/status")).toBe(true);
});

test("does not poll Proxmox inventory when the shared API has no LXC pins", async () => {
  render(<Home />);
  await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input) === "/api/macros")).toBe(true));
  expect(fetchMock.mock.calls.some(([input]) => String(input) === "/api/pve/status")).toBe(false);
});

test("does not import pre-existing browser pins", async () => {
  localStorage.setItem("mission-control:lxc-pins:v1", JSON.stringify(["1:200"]));
  render(<Home />);
  await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input) === "/api/pve/pins")).toBe(true));
  expect(fetchMock.mock.calls.some(([input]) => String(input) === "/api/pve/status")).toBe(false);
  expect(screen.queryByText("nginx-ct", { exact: true })).toBeNull();
});

test("does not offer actions for stale pins or stopped containers", async () => {
  globalPins = [{ type: "lxc", endpointId: 1, vmid: 200 }, { type: "lxc", endpointId: 1, vmid: 999 }];
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => String(input) === "/api/pve/status"
    ? Response.json({ endpoints: [{ id: 1, name: "Main Cluster", online: true, apiUrl: "https://pve.test", nodes: [{ node: "pve-1", status: "online", vms: [], containers: [{ vmid: 200, name: "stopped-ct", status: "stopped" }], storage: [] }] }], fetchedAt: "2027-01-01T00:00:00.000Z" })
    : fallback(input, init));
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  await waitFor(() => expect(within(dashboard).getByText("stopped-ct", { exact: true })).toBeInTheDocument());
  expect(within(dashboard).queryByText("No pinned LXC containers found.")).toBeNull();
  expect(within(dashboard).queryByRole("button", { name: /Restart/ })).toBeNull();
  expect(fetchMock.mock.calls.some(([input]) => String(input) === "/api/pve/guests/restart")).toBe(false);
});

test("shares LXC restart confirmation, exact payload, and History result on Home", async () => {
  globalPins = [{ type: "lxc", endpointId: 1, vmid: 200 }];
  const confirm = mock(() => true);
  window.confirm = confirm;
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path === "/api/pve/status") return Response.json({ endpoints: [{ id: 1, name: "Main Cluster", online: true, apiUrl: "https://pve.test", nodes: [{ node: "pve-1", status: "online", vms: [], containers: [{ vmid: 200, name: "nginx-ct", status: "running" }], storage: [] }] }], fetchedAt: "2027-01-01T00:00:00.000Z" });
    if (path === "/api/pve/guests/restart") return Response.json({ macroId: 42 });
    if (path === "/api/run/42?history=1") return Response.json({ historyId: 77 });
    if (path === "/api/history/77") return Response.json({ id: 77, status: "success" });
    return fallback(input, init);
  });
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  await waitFor(() => expect(within(dashboard).getByRole("button", { name: "Restart LXC container nginx-ct (200)" })).toBeInTheDocument());
  fireEvent.click(within(dashboard).getByRole("button", { name: "Restart LXC container nginx-ct (200)" }));
  await waitFor(() => expect(within(dashboard).getByRole("link", { name: "View history #77" })).toBeInTheDocument());
  expect(confirm).toHaveBeenCalledWith("Restart LXC container nginx-ct (ID 200) on endpoint Main Cluster, node pve-1?");
  expect(fetchMock).toHaveBeenCalledWith("/api/pve/guests/restart", expect.objectContaining({
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpointId: 1, node: "pve-1", vmid: 200, type: "lxc" }),
  }));
  expect(fetchMock).toHaveBeenCalledWith("/api/run/42?history=1", expect.objectContaining({ method: "POST" }));
});


test("disables Home restart after inventory refresh fails while preserving the History link", async () => {
  globalPins = [{ type: "lxc", endpointId: 1, vmid: 200 }];
  window.confirm = mock(() => true);
  let statusCalls = 0;
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path === "/api/pve/status") {
      statusCalls += 1;
      return statusCalls === 1
        ? Response.json({ endpoints: [{ id: 1, name: "Main Cluster", online: true, apiUrl: "https://pve.test", nodes: [{ node: "pve-1", status: "online", vms: [], containers: [{ vmid: 200, name: "nginx-ct", status: "running" }], storage: [] }] }], fetchedAt: "2027-01-01T00:00:00.000Z" })
        : new Response("unavailable", { status: 503 });
    }
    if (path === "/api/pve/guests/restart") return Response.json({ macroId: 42 });
    if (path === "/api/run/42?history=1") return Response.json({ historyId: 77 });
    if (path === "/api/history/77") return Response.json({ id: 77, status: "success" });
    return fallback(input, init);
  });
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  const restart = await waitFor(() => within(dashboard).getByRole("button", { name: "Restart LXC container nginx-ct (200)" }));
  fireEvent.click(restart);
  await waitFor(() => expect(within(dashboard).getByText("Unable to load pinned LXC containers.")).toBeInTheDocument());
  expect(within(dashboard).getByText("nginx-ct", { exact: true })).toBeInTheDocument();
  expect(within(dashboard).getByRole("button", { name: "Unpin LXC container nginx-ct (200)" })).toBeEnabled();
  expect(within(dashboard).getByRole("button", { name: "Restart LXC container nginx-ct (200)" })).toBeDisabled();
  expect(within(dashboard).getByRole("link", { name: "View history #77" })).toHaveAttribute("href", "/history/77");
  expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/pve/guests/restart")).toHaveLength(1);
});

test("shows macro failure independently of the shared pin state", async () => {
  globalPins = [{ type: "lxc", endpointId: 1, vmid: 200 }];
  fetchMock.mockImplementation(async (input) => String(input) === "/api/macros"
    ? new Response("bad", { status: 500 })
    : String(input) === "/api/pve/status" ? new Response("bad", { status: 503 })
      : String(input) === "/api/pve/pins" ? Response.json({ pins: globalPins }) : new Response("{}", { status: 200 }));
  render(<Home />);
  const dashboard = document.getElementById("home-panel-dashboard")!;
  await waitFor(() => expect(within(dashboard).getByText("Unable to load macros.")).toBeInTheDocument());
  expect(within(dashboard).getByText("No pinned LXC containers found. Pin containers in Proxmox to add them here.")).toBeInTheDocument();
  expect(within(dashboard).queryByRole("button", { name: /Restart/ })).toBeNull();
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
  expect(within(dashboard).getAllByRole("button")).toHaveLength(2);
  expect(within(pinned).queryByText("Unpinned utility")).toBeNull();
  expect(within(dashboard).queryByText("Maintenance")).toBeNull();
  expect(within(dashboard).getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Pinned shortcuts"]);
  fireEvent.click(within(pinned).getByRole("button", { name: /Cleanup/ }));
  expect(fetchMock.mock.calls.filter(([input, init]) => input === "/api/run/42" && init?.method === "POST")).toHaveLength(1);
  expect(screen.getByRole("tab", { name: "Terminal" })).toHaveAttribute("aria-selected", "true");
});


test("updates dashboard pins after a successful sidebar pin change", async () => {
  const unpinnedGroups = [{ ...macroGroups[0], macros: [{ ...macroGroups[0].macros[0], isPinned: false }] }];
  let isPinned = false;
  const fallback = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    if (String(input) === "/api/macros/42" && init?.method === "PUT") {
      isPinned = JSON.parse(init.body as string).isPinned;
      return Response.json({ isPinned });
    }
    if (String(input) === "/api/macros") return Response.json([{ ...macroGroups[0], macros: [{ ...unpinnedGroups[0].macros[0], isPinned }] }]);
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
  expect(within(dashboard).queryAllByRole("button", { name: /Cleanup/ })).toHaveLength(0);
  expect(within(dashboard).getByText(/No pinned macros/)).toBeInTheDocument();
}, 15000);


for (const [label, groups] of [
  ["empty", []],
  ["empty groups", [{ ...macroGroups[0], macros: [] }]],
  ["unpinned", [{ ...macroGroups[0], macros: [{ ...macroGroups[0].macros[0], isPinned: false }] }]],
  ["all pinned", [{ ...macroGroups[0], macros: [{ ...macroGroups[0].macros[0], isPinned: true }] }]],
] as const) {
  test(`handles ${label} macro lists without duplicate or empty pin groups`, async () => {
    const fallback = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => String(input) === "/api/macros" ? Response.json(groups) : fallback(input, init));
    render(<Home />);
    const dashboard = document.getElementById("home-panel-dashboard")!;
    await waitFor(() => expect(within(dashboard).queryByText("Loading macros…")).toBeNull());
    expect(within(dashboard).queryByRole("region", { name: "Pinned macros" }) !== null).toBe(label === "all pinned");
    expect(within(dashboard).queryAllByRole("button", { name: /Cleanup/ })).toHaveLength(label === "all pinned" ? 1 : 0);
    expect(within(dashboard).queryByText(/No pinned macros/) !== null).toBe(label !== "all pinned");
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
