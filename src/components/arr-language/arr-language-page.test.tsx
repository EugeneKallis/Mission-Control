import { afterEach, describe, expect, test, mock } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@/test-utils/render";
import { ArrLanguagePage } from "./arr-language-page";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; cleanup(); });

function payload(instance: string, title: string) {
  return { instance, type: "sonarr", complete: true, failures: [], rows: [{ id: title, title, group: "Show", groupId: "7", href: "http://arr/series/show", languages: ["eng", "jpn"] }] };
}

describe("ArrLanguagePage", () => {
  test("loads only the selected instance and requires a language selection", async () => {
    globalThis.fetch = mock(async (url: string | URL | Request) => new Response(JSON.stringify(payload(new URL(String(url), "http://local").searchParams.get("instance")!, "Episode")))) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    await waitFor(() => expect(screen.getByText("eng")).toBeInTheDocument());
    expect(screen.queryByText("Episode")).toBeNull();
    fireEvent.click(screen.getByLabelText(/jpn/));
    expect(screen.getByText("Episode")).toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  test("does not show a stale response after switching Arr instances", async () => {
    let resolveFirst!: (value: Response) => void;
    globalThis.fetch = mock((url: string | URL | Request) => {
      const slug = new URL(String(url), "http://local").searchParams.get("instance")!;
      return slug === "radarr" ? new Promise<Response>((resolve) => { resolveFirst = resolve; }) : Promise.resolve(new Response(JSON.stringify({ ...payload(slug, "Fresh"), type: "radarr" })));
    }) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    await waitFor(() => expect(screen.getByText("eng")).toBeInTheDocument());
    resolveFirst(new Response(JSON.stringify(payload("radarr", "Stale"))));
    await waitFor(() => expect(screen.queryByText("Stale")).toBeNull());
    expect(screen.queryByText("Fresh")).toBeNull();
    expect(screen.getByLabelText(/eng/)).toBeInTheDocument();
  });

  test("distinguishes a complete empty library from a partial failure", async () => {
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ instance: "radarr", type: "radarr", complete: true, failures: [], rows: [] }))) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    await waitFor(() => expect(screen.getByText(/No imported files were returned/)).toBeInTheDocument());
    expect(screen.queryByText(/results are incomplete/)).toBeNull();
  });

  test("reports partial failure distinctly from a complete empty library", async () => {
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ instance: "radarr", type: "radarr", complete: false, failures: ["Movie"], rows: [] }))) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    await waitFor(() => expect(screen.getByText(/results are incomplete/)).toBeInTheDocument());
  });

  test("keeps the Sonarr link visible while the show is collapsed", async () => {
    globalThis.fetch = mock(async () => new Response(JSON.stringify(payload("sonarr", "Episode")))) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    await waitFor(() => expect(screen.getByText("eng")).toBeInTheDocument());
    fireEvent.click(screen.getByLabelText(/eng/));
    const link = screen.getByRole("link", { name: "Open in Sonarr" });
    expect(link).toBeInTheDocument();
    expect(screen.getByText("Show").closest("details")?.open).toBe(false);
  });
});
