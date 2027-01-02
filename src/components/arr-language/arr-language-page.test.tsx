import { afterEach, describe, expect, test, mock } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@/test-utils/render";
import { ArrLanguagePage } from "./arr-language-page";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; cleanup(); });

function payload(instance: string, title: string) {
  return { instance, type: "sonarr", complete: true, failures: [], rows: [{ id: title, title, group: "Show", groupId: "7", href: "http://arr/series/show", languages: ["eng", "jpn"] }] };
}

describe("ArrLanguagePage", () => {
  test("hides files with any preferred audio and distinguishes unknown tags", async () => {
    const files = [
      ["English and French", ["English", "French"]],
      ["Japanese only", ["Japanese"]],
      ["French and German", ["French", "German"]],
      ["Korean with untagged audio", ["Korean", "Unknown"]],
      ["Untagged file", ["Unknown"]],
    ] as const;
    globalThis.fetch = mock(async () => Response.json({
      instance: "radarr", type: "radarr", complete: true, failures: [],
      rows: files.map(([title, languages]) => ({ id: title, title, group: title, href: "/movie/fixture", languages })),
    })) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    await waitFor(() => expect(screen.getByRole("checkbox", { name: /English/ })).toBeInTheDocument());
    expect(screen.queryByText("French and German")).toBeNull();
    for (const language of [/English/, /Japanese/, /Korean/]) {
      fireEvent.click(screen.getByRole("checkbox", { name: language }));
    }
    expect(screen.queryByText("English and French")).toBeNull();
    expect(screen.queryByText("Japanese only")).toBeNull();
    expect(screen.queryByText("Korean with untagged audio")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /Unknown/ })).toBeNull();
    expect(screen.getByRole("region", { name: /missing preferred audio/i })).toHaveTextContent("French and German");
    expect(screen.getByRole("region", { name: /unknown audio/i })).toHaveTextContent("Untagged file");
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
    const data = payload("sonarr", "Episode");
    data.rows[0].languages = ["jpn"];
    globalThis.fetch = mock(async () => new Response(JSON.stringify(data))) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    await waitFor(() => expect(screen.getByRole("checkbox", { name: /English/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("checkbox", { name: /English/ }));
    const link = screen.getByRole("link", { name: "Open in Sonarr" });
    expect(link).toBeInTheDocument();
    expect(screen.getByText("Show").closest("details")?.open).toBe(false);
  });

  test("keeps standard preferences available when absent and clears results on deselection", async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const slug = new URL(String(input), "http://local").searchParams.get("instance")!;
      return Response.json({
        instance: slug, type: "radarr", complete: true, failures: [],
        rows: [
          { id: "fr", title: "French film", group: "French film", href: "/movie/fr", languages: ["French"] },
          { id: "unk", title: "No metadata", group: "No metadata", href: "/movie/unk", languages: ["Unknown"] },
        ],
      });
    }) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    await waitFor(() => expect(screen.getByRole("checkbox", { name: /English/ })).toBeInTheDocument());
    expect(screen.getByRole("checkbox", { name: /Japanese/ })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Korean/ })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /French/ })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Unknown/ })).toBeNull();
    expect(screen.queryByText("French film")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /English/ }));
    expect(screen.getByRole("region", { name: /missing preferred audio/i })).toHaveTextContent("French film");
    expect(screen.getByRole("region", { name: /unknown audio/i })).toHaveTextContent("No metadata");
    fireEvent.click(screen.getByRole("checkbox", { name: /English/ }));
    expect(screen.queryByRole("region", { name: /missing preferred audio/i })).toBeNull();
    expect(screen.queryByRole("region", { name: /unknown audio/i })).toBeNull();
    expect(screen.queryByText("French film")).toBeNull();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});
