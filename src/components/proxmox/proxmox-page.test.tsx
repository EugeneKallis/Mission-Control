/**
 * ProxmoxPage component tests — render states: loading, not-configured, error, happy path.
 */

import { test, expect, mock, afterEach } from "bun:test";
import { fireEvent, render, screen, userEvent, waitFor, within } from "@/test-utils/render";

mock.module("next/navigation", () => ({
  useRouter: () => ({ push: mock() }),
}));

// ── Fixtures ───────────────────────────────────────────────────────────────

const MOCK_SNAPSHOT = {
  endpoints: [
    {
      id: 1,
      name: "Main Cluster",
      apiUrl: "https://192.168.1.10:8006",
      online: true,
      nodes: [
        {
          node: "pve-1",
          status: "online",
          cpu: 0.15,
          maxcpu: 8,
          mem: 8_589_934_592,
          maxmem: 34_359_738_368,
          disk: 200_000_000_000,
          maxdisk: 500_000_000_000,
          uptime: 604800,
          vms: [
            { vmid: 100, name: "ubuntu-server", status: "running", cpu: 0.05, cpus: 4, mem: 4_294_967_296, maxmem: 8_589_934_592, disk: 0, maxdisk: 100_000_000_000, uptime: 86400 },
          ],
          containers: [
            { vmid: 200, name: "nginx-ct", status: "running", cpu: 0.01, cpus: 2, mem: 536_870_912, maxmem: 1_073_741_824, disk: 10_000_000_000, maxdisk: 30_000_000_000, uptime: 172800 },
          ],
          storage: [
            { storage: "local", type: "dir", total: 500_000_000_000, used: 300_000_000_000, avail: 200_000_000_000, active: 1, enabled: 1 },
          ],
        },
      ],
    },
  ],
  fetchedAt: new Date().toISOString(),
};

const MOCK_SNAPSHOT_OFFLINE = {
  endpoints: [
    {
      id: 1,
      name: "Offline Cluster",
      apiUrl: "https://192.168.1.99:8006",
      online: false,
      error: "Connection refused",
      nodes: [],
    },
  ],
  fetchedAt: new Date().toISOString(),
};

/** Two endpoints, three nodes — used for search-filtering tests. */
const MOCK_SEARCH_SNAPSHOT = {
  endpoints: [
    {
      id: 1,
      name: "Main Cluster",
      apiUrl: "https://192.168.1.10:8006",
      online: true,
      nodes: [
        {
          node: "pve-1",
          status: "online",
          cpu: 0.15,
          maxcpu: 8,
          mem: 8_589_934_592,
          maxmem: 34_359_738_368,
          disk: 200_000_000_000,
          maxdisk: 500_000_000_000,
          uptime: 604800,
          vms: [
            { vmid: 100, name: "ubuntu-server", status: "running", cpu: 0.05, cpus: 4, mem: 4_294_967_296, maxmem: 8_589_934_592, disk: 0, maxdisk: 100_000_000_000, uptime: 86400 },
          ],
          containers: [
            { vmid: 200, name: "nginx-ct", status: "running", cpu: 0.01, cpus: 2, mem: 536_870_912, maxmem: 1_073_741_824, disk: 10_000_000_000, maxdisk: 30_000_000_000, uptime: 172800 },
          ],
          storage: [
            { storage: "local", type: "dir", total: 500_000_000_000, used: 300_000_000_000, avail: 200_000_000_000, active: 1, enabled: 1 },
          ],
        },
        {
          node: "pve-2",
          status: "online",
          cpu: 0.1,
          maxcpu: 4,
          mem: 4_294_967_296,
          maxmem: 17_179_869_184,
          disk: 100_000_000_000,
          maxdisk: 250_000_000_000,
          uptime: 432000,
          vms: [
            { vmid: 300, name: "db-server", status: "running", cpu: 0.02, cpus: 2, mem: 2_147_483_648, maxmem: 4_294_967_296, disk: 0, maxdisk: 50_000_000_000, uptime: 86400 },
          ],
          containers: [
            { vmid: 400, name: "redis-ct", status: "running", cpu: 0.01, cpus: 1, mem: 268_435_456, maxmem: 536_870_912, disk: 5_000_000_000, maxdisk: 15_000_000_000, uptime: 86400 },
          ],
          storage: [
            { storage: "zfs-data", type: "zfspool", total: 1_000_000_000_000, used: 400_000_000_000, avail: 600_000_000_000, active: 1, enabled: 1 },
          ],
        },
      ],
    },
    {
      id: 2,
      name: "Backup Cluster",
      apiUrl: "https://192.168.1.20:8006",
      online: true,
      nodes: [
        {
          node: "bk-1",
          status: "online",
          cpu: 0.05,
          maxcpu: 2,
          mem: 2_147_483_648,
          maxmem: 8_589_934_592,
          disk: 50_000_000_000,
          maxdisk: 200_000_000_000,
          uptime: 2592000,
          vms: [],
          containers: [],
          storage: [
            { storage: "backup", type: "dir", total: 2_000_000_000_000, used: 500_000_000_000, avail: 1_500_000_000_000, active: 1, enabled: 1 },
          ],
        },
      ],
    },
  ],
  fetchedAt: new Date().toISOString(),
};

const SEARCH_ENDPOINTS = [
  { id: 1, name: "Main Cluster", apiUrl: "https://192.168.1.10:8006", apiToken: "", verifyTls: false, enabled: true, order: 0 },
  { id: 2, name: "Backup Cluster", apiUrl: "https://192.168.1.20:8006", apiToken: "", verifyTls: false, enabled: true, order: 1 },
];

/** One endpoint with two nodes: one node has breaches, the other is safe. */
const MOCK_BREACH_SNAPSHOT = {
  endpoints: [
    {
      id: 1,
      name: "Main Cluster",
      apiUrl: "https://192.168.1.10:8006",
      online: true,
      nodes: [
        {
          node: "pve-hot",
          status: "online",
          cpu: 0.15,
          maxcpu: 8,
          mem: 8_589_934_592,
          maxmem: 34_359_738_368,
          disk: 200_000_000_000,
          maxdisk: 500_000_000_000,
          uptime: 604800,
          vms: [
            { vmid: 100, name: "ubuntu-server", status: "running", cpu: 0.85, cpus: 4, mem: 4_294_967_296, maxmem: 8_589_934_592, disk: 0, maxdisk: 100_000_000_000, uptime: 86400 },
          ],
          containers: [
            { vmid: 200, name: "nginx-ct", status: "running", cpu: 0.01, cpus: 2, mem: 536_870_912, maxmem: 1_073_741_824, disk: 10_000_000_000, maxdisk: 30_000_000_000, uptime: 172800 },
          ],
          storage: [
            { storage: "local", type: "dir", total: 500_000_000_000, used: 300_000_000_000, avail: 200_000_000_000, active: 1, enabled: 1 },
          ],
        },
        {
          node: "pve-cold",
          status: "online",
          cpu: 0.05,
          maxcpu: 4,
          mem: 4_294_967_296,
          maxmem: 17_179_869_184,
          disk: 100_000_000_000,
          maxdisk: 250_000_000_000,
          uptime: 432000,
          vms: [],
          containers: [],
          storage: [
            { storage: "cold", type: "dir", total: 1_000_000_000_000, used: 100_000_000_000, avail: 900_000_000_000, active: 1, enabled: 1 },
          ],
        },
      ],
    },
  ],
  fetchedAt: new Date().toISOString(),
};

const originalFetch = globalThis.fetch;
const originalConfirm = window.confirm;

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.confirm = originalConfirm;
});

/**
 * Mock fetch routed by URL: /api/pve/status gets the snapshot, /api/pve/endpoints
 * gets endpoints list, everything else gets an empty array.
 */
const DEFAULT_ENDPOINTS = [
  { id: 1, name: "Main Cluster", apiUrl: "https://192.168.1.10:8006", apiToken: "", verifyTls: false, enabled: true, order: 0 },
];
let globalPins: { type: "lxc"; endpointId: number; vmid: number }[] = [];

function mockFetch(data: unknown, status = 200, endpoints = DEFAULT_ENDPOINTS) {
  globalPins = [];
  globalThis.fetch = mock((url: string | URL | Request) => {
    const path = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    let body: unknown;
    if (path.includes("/api/pve/status")) {
      body = data;
    } else if (path.includes("/api/pve/endpoints")) {
      body = endpoints;
    } else if (path.includes("/api/pve/thresholds")) {
      body = { config: { cpu: 80, memory: 80, storage: 80 }, defaults: { cpu: 80, memory: 80, storage: 80 } };
    } else if (path.includes("/api/pve/pins")) {
      body = { pins: globalPins };
    } else {
      body = [];
    }
    return Promise.resolve(
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
    );
  }) as unknown as typeof globalThis.fetch;
}

test("renders loading state initially", async () => {
  // Don't resolve fetch — leave it pending to keep loading state
  globalThis.fetch = mock(() => new Promise(() => {})) as unknown as typeof globalThis.fetch;

  const { ProxmoxPage } = await import("./proxmox-page");
  render(<ProxmoxPage />);
  expect(screen.getByText(/Loading.*status/)).toBeTruthy();
});

test("renders not-configured state when no endpoints exist", async () => {
  mockFetch({ endpoints: [], fetchedAt: new Date().toISOString() }, 200, []);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  // Wait for effects to run
  await new Promise((r) => setTimeout(r, 10));

  expect(screen.getByText("No Proxmox endpoints configured.")).toBeTruthy();
  expect(screen.getByText("Add Endpoint")).toBeTruthy();
});

test("renders endpoint with nodes and guests", async () => {
  mockFetch(MOCK_SNAPSHOT);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  // Node name
  expect(screen.getByText("pve-1")).toBeTruthy();

  // Endpoint name (from configured endpoints list)
  expect(screen.getByRole("heading", { name: "Main Cluster" })).toBeTruthy();

  // Summary stats in header
  expect(screen.getByText(/1 endpoint/)).toBeTruthy();
  expect(screen.getByText(/1 VM/)).toBeTruthy();
  expect(screen.getByText(/1 container/)).toBeTruthy();
});

test("identifies the endpoint and node in restart confirmation", async () => {
  mockFetch(MOCK_SNAPSHOT);
  window.confirm = mock(() => false);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Restart LXC container nginx-ct (200)" })).toBeTruthy());
  fireEvent.click(within(screen.getByRole("table", { name: /LXC containers/ })).getByRole("button", { name: "Restart LXC container nginx-ct (200)" }));

  expect(window.confirm).toHaveBeenCalledWith("Restart LXC container nginx-ct (ID 200) on endpoint Main Cluster, node pve-1?");
});

test("runs in place, tracks the exact history, and reports terminal success without treating preparation errors as refresh failures", async () => {
  mockFetch(MOCK_SNAPSHOT);
  window.confirm = mock(() => true);
  const fetchMock = mock((url: string | URL | Request, init?: RequestInit) => {
    const path = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (path.includes("/api/pve/status")) return Promise.resolve(new Response(JSON.stringify(MOCK_SNAPSHOT)));
    if (path.includes("/api/pve/endpoints")) return Promise.resolve(new Response(JSON.stringify(DEFAULT_ENDPOINTS)));
    if (path.includes("/api/pve/thresholds")) return Promise.resolve(new Response(JSON.stringify({ config: {} })));
    if (path.includes("/api/pve/guests/restart")) return Promise.resolve(new Response(JSON.stringify({ macroId: 7 })));
    if (path === "/api/run/7?history=1") return Promise.resolve(new Response(JSON.stringify({ historyId: 81 })));
    if (path === "/api/history/81") return Promise.resolve(new Response(JSON.stringify({ id: 81, status: "success" })));
    return Promise.resolve(new Response("[]"));
  });
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  const { ProxmoxPage } = await import("./proxmox-page?restart-success=" + Math.random());
  render(<ProxmoxPage />);
  const pinnedButton = await screen.findByRole("button", { name: "Restart LXC container nginx-ct (200)" });
  fireEvent.click(pinnedButton);
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/history/81")).toBe(true));
  expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/history/81")).toBe(true);
  expect(screen.getByRole("link", { name: "View history #81" }).getAttribute("href")).toBe("/history/81");
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/history/81"))).toBe(true);
  fireEvent.click(pinnedButton);
  await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/pve/guests/restart").length).toBe(2));
});

test("reports restart preparation errors separately from a dashboard refresh failure", async () => {
  mockFetch(MOCK_SNAPSHOT);
  window.confirm = mock(() => true);
  globalThis.fetch = mock((url: string | URL | Request) => {
    const path = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (path.includes("/api/pve/status")) return Promise.resolve(new Response(JSON.stringify(MOCK_SNAPSHOT)));
    if (path.includes("/api/pve/endpoints")) return Promise.resolve(new Response(JSON.stringify(DEFAULT_ENDPOINTS)));
    if (path.includes("/api/pve/thresholds")) return Promise.resolve(new Response(JSON.stringify({ config: {} })));
    if (path.includes("/api/pve/guests/restart")) return Promise.resolve(new Response(JSON.stringify({ error: "No SSH target is configured" }), { status: 409 }));
    return Promise.resolve(new Response("[]"));
  }) as unknown as typeof globalThis.fetch;
  const { ProxmoxPage } = await import("./proxmox-page?restart-error=" + Math.random());
  render(<ProxmoxPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Restart LXC container nginx-ct (200)" }));
  expect(await screen.findByText(/Restart unavailable: No SSH target/)).toBeTruthy();
  expect(screen.queryByText(/Refresh failed/)).toBeNull();
});

test("locks duplicate restart after an ambiguous start POST network failure", async () => {
  mockFetch(MOCK_SNAPSHOT);
  window.confirm = mock(() => true);
  let runCalls = 0;
  const fetchMock = mock((url: string | URL | Request) => {
    const path = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (path.includes("/api/pve/status")) return Promise.resolve(new Response(JSON.stringify(MOCK_SNAPSHOT)));
    if (path.includes("/api/pve/endpoints")) return Promise.resolve(new Response(JSON.stringify(DEFAULT_ENDPOINTS)));
    if (path.includes("/api/pve/thresholds")) return Promise.resolve(new Response(JSON.stringify({ config: {} })));
    if (path.includes("/api/pve/guests/restart")) return Promise.resolve(new Response(JSON.stringify({ macroId: 7 })));
    if (path === "/api/run/7?history=1") { runCalls++; return Promise.reject(new Error("network lost")); }
    return Promise.resolve(new Response("[]"));
  });
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  const { ProxmoxPage } = await import("./proxmox-page?restart-network=" + Math.random());
  render(<ProxmoxPage />);
  const button = await screen.findByRole("button", { name: "Restart LXC container nginx-ct (200)" });
  fireEvent.click(button);
  expect(await screen.findByText(/restart outcome unknown; duplicate restart blocked/)).toBeTruthy();
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(runCalls).toBe(1);
  expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/pve/guests/restart")).toHaveLength(1);
});

test("shows failed terminal history and permits a deliberate retry", async () => {
  mockFetch(MOCK_SNAPSHOT);
  window.confirm = mock(() => true);
  let historyId = 80;
  const fetchMock = mock((url: string | URL | Request) => {
    const path = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (path.includes("/api/pve/status")) return Promise.resolve(new Response(JSON.stringify(MOCK_SNAPSHOT)));
    if (path.includes("/api/pve/endpoints")) return Promise.resolve(new Response(JSON.stringify(DEFAULT_ENDPOINTS)));
    if (path.includes("/api/pve/thresholds")) return Promise.resolve(new Response(JSON.stringify({ config: {} })));
    if (path.includes("/api/pve/guests/restart")) return Promise.resolve(new Response(JSON.stringify({ macroId: 7 })));
    if (path === "/api/run/7?history=1") return Promise.resolve(new Response(JSON.stringify({ historyId: historyId++ })));
    if (path.startsWith("/api/history/")) return Promise.resolve(new Response(JSON.stringify({ id: Number(path.split("/").pop()), status: "failed" })));
    return Promise.resolve(new Response("[]"));
  });
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  const { ProxmoxPage } = await import("./proxmox-page?restart-terminal-failed=" + Math.random());
  render(<ProxmoxPage />);
  const button = await screen.findByRole("button", { name: "Restart LXC container nginx-ct (200)" });
  fireEvent.click(button);
  expect(await screen.findByText((_, element) => element?.textContent?.startsWith("nginx-ct: restart failed") ?? false)).toBeTruthy();
  expect(screen.getByRole("link", { name: "View history #80" }).getAttribute("href")).toBe("/history/80");
  fireEvent.click(button);
  await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/pve/guests/restart")).toHaveLength(2));
});

test("pins only LXC rows, restores pins after remount, and restarts the exact guest", async () => {
  mockFetch(MOCK_SNAPSHOT);
  window.confirm = mock(() => true);
  const fetchMock = mock((url: string | URL | Request, init?: RequestInit) => {
    const path = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (path.includes("/api/pve/pins")) {
      if (init?.method === "PUT") {
        const update = JSON.parse(String(init.body)) as { endpointId: number; vmid: number; pinned: boolean };
        globalPins = update.pinned ? [...globalPins.filter((pin) => pin.endpointId !== update.endpointId || pin.vmid !== update.vmid), { type: "lxc", endpointId: update.endpointId, vmid: update.vmid }] : globalPins.filter((pin) => pin.endpointId !== update.endpointId || pin.vmid !== update.vmid);
        return Promise.resolve(Response.json({ ...update, type: "lxc" }));
      }
      return Promise.resolve(Response.json({ pins: globalPins }));
    }
    if (path.includes("/api/pve/status")) return Promise.resolve(new Response(JSON.stringify(MOCK_SNAPSHOT)));
    if (path.includes("/api/pve/endpoints")) return Promise.resolve(new Response(JSON.stringify(DEFAULT_ENDPOINTS)));
    if (path.includes("/api/pve/thresholds")) return Promise.resolve(new Response(JSON.stringify({ config: {} })));
    if (path.includes("/api/pve/guests/restart")) return Promise.resolve(new Response(JSON.stringify({ macroId: 42 })));
    if (path === "/api/run/42?history=1") return Promise.resolve(Response.json({ historyId: 81 }));
    if (path === "/api/history/81") return Promise.resolve(Response.json({ id: 81, status: "success" }));
    return Promise.resolve(new Response("[]"));
  });
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  const { ProxmoxPage } = await import("./proxmox-page?pins=" + Math.random());

  const first = render(<ProxmoxPage />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Pin LXC container nginx-ct (200)" })).toBeTruthy());
  const pinControl = screen.getByRole("button", { name: "Pin LXC container nginx-ct (200)" });
  expect(pinControl.textContent).toBe("push_pin");
  expect(pinControl.querySelector('[aria-hidden="true"]')).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: /VMs/ }));
  expect(within(screen.getByRole("tabpanel", { name: /VMs/ })).queryByRole("button", { name: /Pin VM/ })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: /LXC/ }));
  fireEvent.click(screen.getByRole("button", { name: "Pin LXC container nginx-ct (200)" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Pinned LXC" })).toBeTruthy());
  first.unmount();

  render(<ProxmoxPage />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Pinned LXC" })).toBeTruthy());
  const pinnedSection = screen.getByRole("region", { name: "Pinned LXC" });
  expect(within(pinnedSection).getByText("nginx-ct", { exact: true })).toBeTruthy();
  expect(within(pinnedSection).getByText("VMID 200")).toBeTruthy();
  expect(within(pinnedSection).getByText("running")).toBeTruthy();
  expect(within(pinnedSection).queryByText(/Main Cluster|pve-1/)).toBeNull();
  const unpinControl = within(pinnedSection).getByRole("button", { name: "Unpin LXC container nginx-ct (200)" });
  expect(unpinControl.textContent).toBe("push_pin");
  expect(unpinControl.querySelector('[aria-hidden="true"]')).toBeTruthy();
  expect(unpinControl.parentElement?.firstElementChild).toBe(unpinControl);
  fireEvent.click(within(pinnedSection).getByRole("button", { name: "Restart LXC container nginx-ct (200)" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/pve/guests/restart", expect.objectContaining({
    method: "POST",
    body: JSON.stringify({ endpointId: 1, node: "pve-1", vmid: 200, type: "lxc" }),
  })));
  await waitFor(() => expect(screen.getByRole("link", { name: "View history #81" })).toBeTruthy());
  fireEvent.click(unpinControl);
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Pinned LXC" }) === null).toBe(true));
});

test("renders error state on fetch failure (no data)", async () => {
  mockFetch({ error: "Internal error" }, 500);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  expect(screen.getByText("Server error")).toBeTruthy();
  expect(screen.getByText("Cluster status is temporarily unavailable.")).toBeTruthy();
  expect(screen.queryByText(/No endpoints are enabled/)).toBeNull();
  expect(screen.getByText("Refresh")).toBeTruthy();
});

test("keeps stale status visible and reports a failed refresh", async () => {
  let statusCalls = 0;
  globalThis.fetch = mock((url: string | URL | Request) => {
    const path = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (path.includes("/api/pve/status")) {
      statusCalls += 1;
      if (statusCalls === 1) {
        return Promise.resolve(new Response(JSON.stringify(MOCK_SNAPSHOT), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ error: "Unavailable" }), { status: 500 }));
    }
    return Promise.resolve(new Response(JSON.stringify(DEFAULT_ENDPOINTS), { status: 200 }));
  }) as unknown as typeof globalThis.fetch;

  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());
  render(<ProxmoxPage />);

  await waitFor(() => expect(screen.getByText("pve-1")).toBeTruthy());
  fireEvent.click(screen.getByText("Refresh"));

  await waitFor(() => {
    expect(screen.getByText(/Refresh failed — showing last known status/)).toBeTruthy();
  });
  expect(screen.getByText("pve-1")).toBeTruthy();
});

test("shows online status pill for a healthy endpoint", async () => {
  mockFetch(MOCK_SNAPSHOT);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  expect(screen.getByText("Online")).toBeTruthy();
});

test("shows offline status and error detail for a failed endpoint", async () => {
  const endpoints = [
    { id: 1, name: "Offline Cluster", apiUrl: "https://192.168.1.99:8006", apiToken: "", verifyTls: false, enabled: true, order: 0 },
  ];
  mockFetch(MOCK_SNAPSHOT_OFFLINE, 200, endpoints);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  expect(screen.getByText("Offline")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Offline Cluster" })).toBeTruthy();
  expect(screen.getByText(/Connection refused/)).toBeTruthy();
});

test("shows endpoint URL next to the endpoint name", async () => {
  mockFetch(MOCK_SNAPSHOT);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  // The endpoint name should be "Main Cluster" (from endpoints list) not the raw URL
  expect(screen.getByRole("heading", { name: "Main Cluster" })).toBeTruthy();
  // The URL should also appear as metadata (in the font-mono span)
  const urlSpans = screen.getAllByText("https://192.168.1.10:8006");
  expect(urlSpans.length).toBeGreaterThanOrEqual(1);
});

test("shows last-updated timestamp", async () => {
  const snapshot = {
    ...MOCK_SNAPSHOT,
    fetchedAt: "2025-01-15T12:00:00.000Z",
  };
  mockFetch(snapshot, 200, DEFAULT_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  expect(screen.getByText(/Last updated/)).toBeTruthy();
});

test("shows no-nodes placeholder when endpoint has zero nodes", async () => {
  const snapshot = {
    endpoints: [
      {
        id: 1,
        name: "Empty Cluster",
        apiUrl: "https://192.168.1.10:8006",
        online: true,
        nodes: [],
      },
    ],
    fetchedAt: new Date().toISOString(),
  };
  const endpoints = [
    { id: 1, name: "Empty Cluster", apiUrl: "https://192.168.1.10:8006", apiToken: "", verifyTls: false, enabled: true, order: 0 },
  ];
  mockFetch(snapshot, 200, endpoints);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  expect(screen.getByText("No nodes available on this endpoint.")).toBeTruthy();
});

test("does not show not-configured empty state alongside error", async () => {
  // When there are endpoints but they failed, we should NOT show
  // "No Proxmox endpoints configured."
  const endpoints = [
    { id: 1, name: "Offline Cluster", apiUrl: "https://192.168.1.99:8006", apiToken: "", verifyTls: false, enabled: true, order: 0 },
  ];
  mockFetch(MOCK_SNAPSHOT_OFFLINE, 200, endpoints);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  expect(screen.queryByText("No Proxmox endpoints configured.")).toBeNull();
  // Should show the per-endpoint error instead
  // The heading still shows the endpoint name
  expect(screen.getByRole("heading", { name: "Offline Cluster" })).toBeTruthy();
});

// ── Live search ───────────────────────────────────────────────────────────

test("focuses the live search input automatically when data is present", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);

  const input = await screen.findByRole("searchbox", { name: "Search Proxmox" }) as HTMLInputElement;
  await waitFor(() => expect(document.activeElement).toBe(input));
});

test("filters node cards and endpoint sections by the query, auto-expanding matches", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  fireEvent.change(screen.getByRole("searchbox", { name: "Search Proxmox" }), {
    target: { value: "nginx" },
  });

  // Matching node stays, its card auto-expands on the LXC tab.
  expect(screen.getByText("pve-1")).toBeTruthy();
  expect(screen.getByRole("table", { name: "Main Cluster pve-1 LXC containers" })).toBeTruthy();
  expect(screen.getByText("nginx-ct")).toBeTruthy();

  // Non-matching node and endpoint section are hidden.
  expect(screen.queryByText("pve-2")).toBeNull();
  expect(screen.queryByRole("heading", { name: "Backup Cluster" })).toBeNull();
});

test("auto-selects the VM tab when a VM name matches", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  fireEvent.change(screen.getByRole("searchbox", { name: "Search Proxmox" }), {
    target: { value: "ubuntu" },
  });

  expect(screen.getByRole("table", { name: "Main Cluster pve-1 VMs" })).toBeTruthy();
  expect(screen.getByText("ubuntu-server")).toBeTruthy();
});

test("auto-expands nodes that match only at node or endpoint level", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  // "Main" matches only the endpoint header — every node under it still
  // auto-expands even though no individual VM/LXC/storage row matches.
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Proxmox" }), {
    target: { value: "Main" },
  });

  expect(screen.getByRole("table", { name: "Main Cluster pve-1 LXC containers" })).toBeTruthy();
  expect(screen.getByRole("table", { name: "Main Cluster pve-2 LXC containers" })).toBeTruthy();

  // A node-name-only match also auto-expands its card.
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Proxmox" }), {
    target: { value: "pve-2" },
  });

  expect(screen.queryByRole("table", { name: "Main Cluster pve-1 LXC containers" })).toBeNull();
  expect(screen.getByRole("table", { name: "Main Cluster pve-2 LXC containers" })).toBeTruthy();
});

test("matching an endpoint header keeps that endpoint with all its nodes", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  fireEvent.change(screen.getByRole("searchbox", { name: "Search Proxmox" }), {
    target: { value: "backup" },
  });

  expect(screen.getByRole("heading", { name: "Backup Cluster" })).toBeTruthy();
  expect(screen.getByText("bk-1")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Main Cluster" })).toBeNull();
});

test("shows a no-results state when nothing matches", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  fireEvent.change(screen.getByRole("searchbox", { name: "Search Proxmox" }), {
    target: { value: "zzz-nothing" },
  });

  expect(screen.getByText(/No Proxmox resources match/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Clear search" })).toBeTruthy();
});

test("clearing the search restores the full expanded dashboard", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  const input = screen.getByRole("searchbox", { name: "Search Proxmox" });
  // A card collapsed before a search must return to the expanded default once
  // the search is cleared.
  const pve1Disclosure = screen.getByRole("button", { name: /^pve-1 online/ });
  fireEvent.click(pve1Disclosure);
  expect(pve1Disclosure).toHaveAttribute("aria-expanded", "false");

  fireEvent.change(input, { target: { value: "nginx" } });
  expect(screen.queryByText("pve-2")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));

  // Everything is back and cards are expanded again.
  expect((input as HTMLInputElement).value).toBe("");
  expect(screen.getByText("pve-2")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Backup Cluster" })).toBeTruthy();
  expect(screen.getByText("nginx-ct")).toBeTruthy();
});

test("filters leaf rows inside an expanded card during a query", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  fireEvent.change(screen.getByRole("searchbox", { name: "Search Proxmox" }), {
    target: { value: "nginx" },
  });

  // The LXC tab is auto-selected and only the matching container is shown;
  // non-matching guests (VM + sibling container) are filtered out.
  expect(screen.getByRole("table", { name: "Main Cluster pve-1 LXC containers" })).toBeTruthy();
  expect(screen.getByText("nginx-ct")).toBeTruthy();
  expect(screen.queryByText("redis-ct")).toBeNull();
  expect(screen.queryByText("ubuntu-server")).toBeNull();
});

test("respects a manual tab click during an active multi-category query", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  // "running" matches VMs and containers on both nodes, so the VM tab is
  // auto-selected on each matching card.
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Proxmox" }), {
    target: { value: "running" },
  });
  expect(screen.getByRole("table", { name: "Main Cluster pve-1 VMs" })).toBeTruthy();
  expect(screen.getByText("ubuntu-server")).toBeTruthy();

  // A user click on the LXC tab is respected instead of being overridden.
  const pve1Tablist = screen.getAllByRole("tablist").find(
    (tl) => tl.getAttribute("aria-label") === "pve-1 resource views",
  )!;
  fireEvent.click(within(pve1Tablist).getByRole("tab", { name: /^LXC/ }));

  const lxcTable = screen.getByRole("table", { name: "Main Cluster pve-1 LXC containers" });
  expect(lxcTable).toBeTruthy();
  expect(screen.getByText("nginx-ct")).toBeTruthy();
  // The matching VM still exists in the hidden VMs panel, so scope the
  // assertion to the active table.
  expect(within(lxcTable).queryByText("ubuntu-server")).toBeNull();
});

test("shows an empty-in-tab state when the selected tab has no matching rows", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  fireEvent.change(screen.getByRole("searchbox", { name: "Search Proxmox" }), {
    target: { value: "nginx" },
  });
  fireEvent.click(screen.getByRole("tab", { name: /^VMs/ }));

  expect(screen.getByText("No VMs match the search")).toBeTruthy();
  expect(screen.queryByText("ubuntu-server")).toBeNull();
});

test("exposes disclosure and tab semantics during a search", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  fireEvent.change(screen.getByRole("searchbox", { name: "Search Proxmox" }), {
    target: { value: "nginx" },
  });

  // The disclosure button name starts with the node name + status pill; sort
  // headers also contain "pve-1" in their aria-labels, so anchor on the prefix.
  const disclosure = screen.getByRole("button", { name: /^pve-1 online/ });
  expect(disclosure).toHaveAttribute("aria-expanded", "true");
  expect(disclosure).toHaveAttribute("aria-controls");

  const lxcTab = screen.getByRole("tab", { name: /^LXC/ });
  expect(lxcTab).toHaveAttribute("aria-selected", "true");
  expect(lxcTab).toHaveAttribute("aria-controls");

  const panel = document.getElementById(lxcTab.getAttribute("aria-controls")!);
  expect(panel).not.toBeNull();
  expect(panel).toHaveAttribute("role", "tabpanel");
  expect(panel).toHaveAttribute("aria-labelledby", lxcTab.id);
});

test("keeps NodeCard state on a later node when filtering changes its index", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await new Promise((r) => setTimeout(r, 10));

  // The second node is expanded by default; select its Storage tab (non-default).
  const pve2Tablist = screen.getAllByRole("tablist").find(
    (tl) => tl.getAttribute("aria-label") === "pve-2 resource views",
  )!;
  fireEvent.click(within(pve2Tablist).getByRole("tab", { name: /^Storage/ }));

  // Confirm pve-2 shows the Storage table and its zfs-data pool.
  const pve2Panel = screen.getByRole("table", { name: "Main Cluster pve-2 storage" });
  expect(pve2Panel).toBeTruthy();
  expect(within(pve2Panel).getByText("zfs-data")).toBeTruthy();

  // Filter so pve-2 moves from index 1 to index 0 (pve-1 hidden).
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Proxmox" }), {
    target: { value: "pve-2" },
  });

  // pve-1 must be hidden, and pve-2's manually selected Storage tab must survive.
  expect(screen.queryByText("pve-1")).toBeNull();
  const afterFilter = screen.getByRole("table", { name: "Main Cluster pve-2 storage" });
  expect(afterFilter).toBeTruthy();
  // The query matches the node name, not the storage pool name, so leaf filtering
  // hides the pool row but the Storage tab selection survives the index change.
  const storageTab = screen.getByRole("tab", { name: /^Storage/ });
  expect(storageTab).toHaveAttribute("aria-selected", "true");
  expect(within(afterFilter).queryByText("zfs-data")).toBeNull();
  expect(within(afterFilter).getByText("No storage pools match the search")).toBeTruthy();

  // Clearing the search restores the default expanded view.
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  await waitFor(() => expect(screen.getByText("pve-1")).toBeTruthy());
  expect(screen.getByText("pve-2")).toBeTruthy();
  expect(screen.getByRole("table", { name: "Main Cluster pve-2 storage" })).toBeTruthy();
});

test("routes global typing to the search input after focus moves elsewhere", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  const input = await screen.findByRole("searchbox", { name: "Search Proxmox" }) as HTMLInputElement;
  await waitFor(() => expect(document.activeElement).toBe(input));

  const refreshButton = screen.getByText("Refresh").closest("button") as HTMLButtonElement;
  refreshButton.focus();
  expect(document.activeElement).toBe(refreshButton);

  fireEvent.keyDown(refreshButton, { key: "b", code: "KeyB" });

  await waitFor(() => expect(document.activeElement).toBe(input));
  await waitFor(() => expect(input.value).toBe("b"));
});

test("does not hijack typing when another editable is focused", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  const { container } = render(<ProxmoxPage />);
  const input = await screen.findByRole("searchbox", { name: "Search Proxmox" }) as HTMLInputElement;
  await waitFor(() => expect(document.activeElement).toBe(input));

  // Add an external input and focus it.
  const externalInput = document.createElement("input");
  container.appendChild(externalInput);
  externalInput.focus();
  expect(document.activeElement).toBe(externalInput);

  // Fire the key event on the external input, as the browser would bubble it.
  fireEvent.keyDown(externalInput, { key: "b", code: "KeyB" });

  // External input should keep focus and the search should stay empty.
  expect(document.activeElement).toBe(externalInput);
  expect(input.value).toBe("");
  container.removeChild(externalInput);
});

test("does not pull focus out of an open modal", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  const { container } = render(<ProxmoxPage />);
  const input = await screen.findByRole("searchbox", { name: "Search Proxmox" }) as HTMLInputElement;
  await waitFor(() => expect(document.activeElement).toBe(input));

  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  const dialogButton = document.createElement("button");
  dialog.appendChild(dialogButton);
  container.appendChild(dialog);
  dialogButton.focus();

  fireEvent.keyDown(dialogButton, { key: "b", code: "KeyB" });

  expect(document.activeElement).toBe(dialogButton);
  expect(input.value).toBe("");
  container.removeChild(dialog);
});

test("ignores modifier keys for global type-to-search", async () => {
  mockFetch(MOCK_SEARCH_SNAPSHOT, 200, SEARCH_ENDPOINTS);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  const { container } = render(<ProxmoxPage />);
  const input = await screen.findByRole("searchbox", { name: "Search Proxmox" }) as HTMLInputElement;
  await waitFor(() => expect(document.activeElement).toBe(input));

  input.blur();
  expect(document.activeElement).not.toBe(input);

  const target = container.ownerDocument?.body ?? document.body;
  fireEvent.keyDown(target, { key: "c", code: "KeyC", ctrlKey: true });
  fireEvent.keyDown(target, { key: "c", code: "KeyC", metaKey: true });

  expect(document.activeElement).not.toBe(input);
  expect(input.value).toBe("");
});

// ── Breach-only filter ─────────────────────────────────────────────────────

test("shows a breach-only button with the count when resources are breaching", async () => {
  mockFetch(MOCK_BREACH_SNAPSHOT);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await waitFor(() => expect(screen.getByRole("button", { name: /1 breach/i })).toBeTruthy());
  expect(screen.getByRole("button", { name: "Show only 1 breaching resource" })).toBeTruthy();
});

test("toggles breach-only mode and hides non-breaching resources", async () => {
  const user = userEvent.setup();
  mockFetch(MOCK_BREACH_SNAPSHOT);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  const button = await screen.findByRole("button", { name: "Show only 1 breaching resource" });
  await user.click(button);

  expect(button).toHaveAttribute("aria-pressed", "true");
  expect(button).toHaveTextContent("Show all");

  // The safe node is hidden; the hot node is shown and expanded.
  expect(screen.queryByText("pve-cold")).toBeNull();
  expect(screen.getByText("pve-hot")).toBeTruthy();

  // Only the breaching VM is rendered; the safe container is filtered out.
  expect(screen.getByRole("row", { name: /ubuntu-server/ })).toBeTruthy();
  expect(screen.queryByRole("row", { name: /nginx-ct/ })).toBeNull();
});

test("clears breach-only mode when the Show all button is clicked", async () => {
  const user = userEvent.setup();
  mockFetch(MOCK_BREACH_SNAPSHOT);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  const button = await screen.findByRole("button", { name: "Show only 1 breaching resource" });
  await user.click(button);
  expect(screen.queryByText("pve-cold")).toBeNull();

  await user.click(button);
  expect(screen.getByText("pve-cold")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Show only 1 breaching resource" })).toBeTruthy();
});

test("does not show the breach-only button when nothing is breaching", async () => {
  mockFetch(MOCK_SNAPSHOT);
  const { ProxmoxPage } = await import("./proxmox-page?bust=" + Math.random());

  render(<ProxmoxPage />);
  await waitFor(() => expect(screen.getByText("pve-1")).toBeTruthy());
  expect(screen.queryByRole("button", { name: /breach/i })).toBeNull();
});
