import { afterEach, describe, expect, test, mock } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@/test-utils/render";
import { ArrLanguagePage } from "./arr-language-page";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; cleanup(); });

function payload(instance: string, title: string, languages = ["eng", "jpn"]) {
  return { instance, type: "sonarr", complete: true, failures: [], rows: [{ id: title, title, group: "Show", groupId: "7", href: "http://arr/series/show", languages }] };
}

describe("ArrLanguagePage", () => {
  test("summarizes indexed audio before filtering, separately for same-titled Sonarr series", async () => {
    const files = [
      ["11", "Preferred episode", ["English", "Japanese"]],
      ["11", "French episode", ["French"]],
      ["11", "Another French episode", ["French"]],
      ["11", "Untagged episode", ["Unknown"]],
      ["22", "German episode", ["German", "Unknown"]],
    ] as const;
    globalThis.fetch = mock(async () => Response.json({
      instance: "sonarr", type: "sonarr", complete: true, failures: [],
      rows: files.map(([groupId, title, languages], id) => ({ id: String(id), groupId, group: "Same title", title, href: `/series/${groupId}`, languages })),
    })) as unknown as typeof fetch;
    const { container } = render(<ArrLanguagePage />);
    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: /^English/ }));

    const summaries = (series: string) => Array.from(container.querySelectorAll("summary"))
      .filter((summary) => summary.querySelector(`a[href='/series/${series}']`));
    expect(summaries("11")).toHaveLength(2);
    for (const summary of summaries("11")) {
      expect(summary).toHaveTextContent("Audio across episodes");
      for (const language of ["English", "Japanese", "French", "Unknown audio"]) expect(summary).toHaveTextContent(language);
      expect(summary.textContent?.match(/French/g)).toHaveLength(1);
      expect(summary).not.toHaveTextContent("German");
    }
    const other = summaries("22");
    expect(other).toHaveLength(1);
    expect(other[0]).toHaveTextContent("German");
    expect(other[0]).not.toHaveTextContent(/English|Japanese|French|Unknown audio/);
    expect(screen.queryByText("Preferred episode")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand All" }));
    expect(screen.getByRole("button", { name: "Collapse All" })).toBeInTheDocument();
    expect(screen.queryByText("Audio across episodes", { exact: false })).toBeNull();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  test("expands and collapses both displayed Sonarr result sections without touching filtered groups", async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const instance = new URL(String(input), "http://local").searchParams.get("instance")!;
      return Response.json({
        instance, type: "sonarr", complete: true, failures: [],
        rows: [
          { id: "fr", groupId: "1", group: "Shared series", title: "French episode", href: "#", languages: ["French"] },
          { id: "und", groupId: "1", group: "Shared series", title: "Untagged episode", href: "#", languages: ["Unknown"] },
          { id: "en", groupId: "2", group: "Filtered series", title: "English episode", href: "#", languages: ["English"] },
        ],
      });
    }) as unknown as typeof fetch;
    const { container } = render(<ArrLanguagePage />);
    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    const english = await screen.findByRole("checkbox", { name: /English/ });
    expect(screen.queryByRole("button", { name: "Expand All" })).toBeNull();
    fireEvent.click(english);
    const groups = () => Array.from(container.querySelectorAll("details"), (group) => group.open);
    expect(groups()).toEqual([false, false]);
    fireEvent.click(screen.getByRole("button", { name: "Expand All" }));
    expect(groups()).toEqual([true, true]);
    expect(screen.queryByText("Filtered series")).toBeNull();
    expect(english).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Collapse All" }));
    expect(groups()).toEqual([false, false]);
    expect(screen.getByRole("button", { name: "Expand All" })).toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  test("steps through the dropdown order without wrapping and keeps shared audio choices", async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const slug = new URL(String(input), "http://local").searchParams.get("instance")!;
      const languages = slug === "radarr" ? ["English", "French"] : ["English", "German"];
      return Response.json(payload(slug, "Episode", languages));
    }) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Instance" });
    const instances = Array.from(select.options, (option) => option.value);
    const prev = screen.getByRole("button", { name: "Previous Arr" });
    const next = screen.getByRole("button", { name: "Next Arr" });
    expect(prev).toBeDisabled();
    expect(next).toBeEnabled();
    fireEvent.click(await screen.findByRole("checkbox", { name: /English/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /French/ }));
    fireEvent.click(next);
    expect(select.value).toBe(instances[1]);
    await screen.findByRole("checkbox", { name: /German/ });
    expect(screen.getByRole("checkbox", { name: /English/ })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /French/ })).toBeNull();

    for (const slug of instances.slice(2)) {
      fireEvent.click(next);
      expect(select.value).toBe(slug);
    }
    expect(next).toBeDisabled();
    expect(prev).toBeEnabled();
    fireEvent.click(prev);
    expect(select.value).toBe(instances.at(-2)!);
    await screen.findByRole("checkbox", { name: /German/ });
    expect(screen.getByRole("checkbox", { name: /English/ })).toBeChecked();
  });

  test("keeps overlapping selections and drops absent languages on a completed instance switch", async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const instance = new URL(String(input), "http://local").searchParams.get("instance")!;
      return Response.json(payload(instance, "Episode", instance === "radarr" ? ["English", "Japanese", "French"] : ["English", "German"]));
    }) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    for (const language of [/English/, /Japanese/, /French/]) {
      fireEvent.click(await screen.findByRole("checkbox", { name: language }));
    }
    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    await screen.findByRole("checkbox", { name: /German/ });
    expect(screen.getByRole("checkbox", { name: /English/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Japanese/ })).not.toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /French/ })).toBeNull();
    expect(screen.getByRole("checkbox", { name: /German/ })).not.toBeChecked();

    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "radarr" } });
    await screen.findByRole("checkbox", { name: /French/ });
    expect(screen.getByRole("checkbox", { name: /English/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /French/ })).not.toBeChecked();
  });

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

  test("prunes selections with no destination overlap, including empty results, and never resurrects them", async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const slug = new URL(String(input), "http://local").searchParams.get("instance")!;
      if (slug === "radarr") return Response.json(payload(slug, "Radarr fixture", ["English", "French"]));
      if (slug === "sonarr") return Response.json(payload(slug, "Sonarr fixture", ["German"]));
      return Response.json({ instance: slug, type: "radarr", complete: true, failures: [], rows: [] });
    }) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /English/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /French/ }));
    expect(screen.getByRole("region", { name: /missing preferred audio/i })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    await screen.findByRole("checkbox", { name: /German/ });
    expect(screen.getByRole("checkbox", { name: /English/ })).not.toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /French/ })).toBeNull();
    expect(screen.getByRole("checkbox", { name: /German/ })).not.toBeChecked();
    expect(screen.queryByRole("region", { name: /missing preferred audio/i })).toBeNull();

    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "radarr" } });
    await screen.findByRole("checkbox", { name: /French/ });
    expect(screen.getByRole("checkbox", { name: /English/ })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /French/ })).not.toBeChecked();
    expect(screen.queryByRole("region", { name: /missing preferred audio/i })).toBeNull();

    fireEvent.click(screen.getByRole("checkbox", { name: /English/ }));
    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "radarr4k" } });
    await screen.findByText(/No imported files were returned/);
    expect(screen.getByRole("checkbox", { name: /English/ })).not.toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /French/ })).toBeNull();
    expect(screen.queryByRole("region", { name: /missing preferred audio/i })).toBeNull();
  });

  test("ignores a deferred stale completed target during a rapid switch after an initial selection", async () => {
    const pending = new Map<string, Array<(response: Response) => void>>();
    globalThis.fetch = mock((input: string | URL | Request) => {
      const slug = new URL(String(input), "http://local").searchParams.get("instance")!;
      return new Promise<Response>((resolve) => {
        const resolvers = pending.get(slug) ?? [];
        resolvers.push(resolve);
        pending.set(slug, resolvers);
      });
    }) as unknown as typeof fetch;
    const radarrPayload = (title: string) => ({
      instance: "radarr", type: "radarr", complete: true, failures: [],
      rows: [
        { id: "fr", title: `${title} French`, group: "French", href: "/movie/fr", languages: ["French"] },
        { id: "de", title: `${title} Missing`, group: "Missing", href: "/movie/de", languages: ["German"] },
      ],
    });
    render(<ArrLanguagePage />);
    await waitFor(() => expect(pending.get("radarr")?.length).toBe(1));
    pending.get("radarr")![0](Response.json(radarrPayload("Initial Radarr")));
    fireEvent.click(await screen.findByRole("checkbox", { name: /French/ }));
    expect(screen.getByText("Initial Radarr Missing")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    expect(screen.queryByText("Initial Radarr Missing")).toBeNull();
    await waitFor(() => expect(pending.get("sonarr")?.length).toBe(1));
    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "radarr" } });
    pending.get("sonarr")![0](Response.json(payload("sonarr", "Stale Sonarr", ["German"])));
    await waitFor(() => expect(pending.get("radarr")?.length).toBe(2));
    pending.get("radarr")![1](Response.json(radarrPayload("Fresh Radarr")));
    await screen.findByText("Fresh Radarr Missing");
    expect(screen.getByRole("checkbox", { name: /French/ })).toBeChecked();
    expect(screen.queryByText("Stale Sonarr")).toBeNull();
  });

  test("keeps selections through errors and partial results, then prunes on a complete retry", async () => {
    let sonarrCalls = 0;
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const slug = new URL(String(input), "http://local").searchParams.get("instance")!;
      if (slug === "radarr") return Response.json(payload(slug, "Radarr fixture", ["English", "French"]));
      sonarrCalls += 1;
      if (sonarrCalls === 1) return Response.json({ error: "unavailable" }, { status: 500 });
      if (sonarrCalls === 2) return Response.json({ instance: "sonarr", type: "sonarr", complete: false, failures: ["Series"], rows: [{ id: "partial", title: "Partial German", group: "Partial German", href: "/series/partial", languages: ["German"] }] });
      return Response.json(payload("sonarr", "Final German", ["German"]));
    }) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /English/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /French/ }));

    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText(/results are incomplete/);
    expect(screen.getByRole("checkbox", { name: /English/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /French/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /German/ })).not.toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: /Refresh/ }));
    await screen.findByRole("checkbox", { name: /German/ });
    expect(screen.getByRole("checkbox", { name: /English/ })).not.toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /French/ })).toBeNull();
    expect(screen.queryByRole("region", { name: /missing preferred audio/i })).toBeNull();
  });

  test("preserves deliberate selections on a same-instance refresh even when absent from refreshed rows", async () => {
    let calls = 0;
    globalThis.fetch = mock(async () => {
      calls += 1;
      return Response.json(calls === 1 ? payload("radarr", "First Radarr Missing", ["English", "French"]) : payload("radarr", "Second Radarr Missing", ["German"]));
    }) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /English/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /French/ }));
    fireEvent.click(screen.getByRole("button", { name: /Refresh/ }));
    await screen.findByRole("checkbox", { name: /German/ });
    expect(screen.getByRole("checkbox", { name: /English/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /French/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /German/ })).not.toBeChecked();
    expect(screen.getByRole("region", { name: /missing preferred audio/i })).toHaveTextContent("Second Radarr Missing");
  });

  test("switching immediately clears old inventory and disables refresh until the new instance loads", async () => {
    const calls: string[] = [];
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const slug = new URL(String(input), "http://local").searchParams.get("instance")!;
      calls.push(slug);
      return Response.json(payload(slug, slug === "radarr" ? "Old Radarr Missing" : "New Sonarr Missing", slug === "radarr" ? ["French"] : ["German"]));
    }) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /English/ }));
    expect(screen.getByText("Old Radarr Missing")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    expect(screen.queryByText("Old Radarr Missing")).toBeNull();
    expect(screen.getByRole("button", { name: /Loading/ })).toBeDisabled();
    await screen.findByRole("checkbox", { name: /German/ });
    await waitFor(() => expect(calls).toEqual(["radarr", "sonarr"]));
    expect(screen.queryByText("Old Radarr Missing")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /French/ })).toBeNull();
  });

  test("updates the bulk label from an individual details toggle and omits it for Radarr", async () => {
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const instance = new URL(String(input), "http://local").searchParams.get("instance")!;
      return Response.json(instance === "radarr"
        ? { instance, type: "radarr", complete: true, failures: [], rows: [
            { id: "en", title: "English film", group: "English film", href: "/movie/en", languages: ["English"] },
            { id: "fr", title: "French film", group: "French film", href: "/movie/fr", languages: ["French"] },
            { id: "unk", title: "Untagged film", group: "Untagged film", href: "/movie/unk", languages: ["Unknown"] },
          ] }
        : { instance, type: "sonarr", complete: true, failures: [], rows: [
            { id: "en", title: "English episode", group: "Filtered series", groupId: "2", href: "#", languages: ["English"] },
            { id: "fr", title: "French episode", group: "Shared series", groupId: "1", href: "#", languages: ["French"] },
            { id: "und", title: "Untagged episode", group: "Shared series", groupId: "1", href: "#", languages: ["Unknown"] },
          ] });
    }) as unknown as typeof fetch;
    const { container } = render(<ArrLanguagePage />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /English/ }));
    expect(screen.getByText("French film")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Expand All" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Collapse All" })).toBeNull();

    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    await screen.findByRole("button", { name: "Expand All" });
    const groups = () => Array.from(container.querySelectorAll("details"));
    const toggle = (index: number, open: boolean) => {
      const group = groups()[index]!;
      group.open = open;
      fireEvent(group, new Event("toggle", { bubbles: true }));
    };
    expect(groups().map((group) => group.open)).toEqual([false, false]);
    toggle(0, true);
    expect(groups().map((group) => group.open)).toEqual([true, false]);
    expect(screen.getByRole("button", { name: "Expand All" })).toBeInTheDocument();
    toggle(1, true);
    expect(groups().map((group) => group.open)).toEqual([true, true]);
    expect(screen.getByRole("button", { name: "Collapse All" })).toBeInTheDocument();
    toggle(0, false);
    expect(groups().map((group) => group.open)).toEqual([false, true]);
    expect(screen.getByRole("button", { name: "Expand All" })).toBeInTheDocument();
  });

  test("shows Delete flagged files only for complete Sonarr Missing groups and previews exact shared episodes", async () => {
    let previewBody: unknown = null;
    let confirmBody: unknown = null;
    const sonarrRows = [
      { id: "7-20", title: "S02E02 · French", group: "Show", groupId: "7", href: "#", languages: ["French"] },
      { id: "7-30", title: "S02E03 · Unknown", group: "Show", groupId: "7", href: "#", languages: ["Unknown"] },
      { id: "8-40", title: "S01E01 · Only Unknown", group: "Only Unknown", groupId: "8", href: "#", languages: ["Unknown"] },
      { id: "9-60", title: "S01E07 · Match", group: "Match", groupId: "9", href: "#", languages: ["English"] },
    ];
    const preview = {
      previewId: "p-1", instance: "sonarr", series: { id: 7, title: "Show" }, languages: ["English"],
      files: [
        { id: 2, relativePath: "S02E02 - French.mkv", episodes: [{ id: 20, seasonNumber: 2, episodeNumber: 2, title: "French" }], languages: ["French"] },
        { id: 5, relativePath: "S02E05 - Shared.mkv", episodes: [
          { id: 50, seasonNumber: 2, episodeNumber: 5, title: "Shared one" },
          { id: 51, seasonNumber: 2, episodeNumber: 6, title: "Shared two" },
        ], languages: ["French"] },
      ],
      skipped: [{ id: 6, relativePath: "Orphan.mkv", reason: "No attached episodes" }],
      counts: { files: 2, episodes: 3 },
      warnings: { permanentDeletion: true, deleteEmptyFolders: true, autoUnmonitorOnDelete: true },
      expiresAt: "2027-01-02T00:00:00.000Z",
    };
    const report = {
      previewId: "p-1", instance: "sonarr", series: { id: 7, title: "Show" }, requested: 2,
      outcomes: [
        { ...preview.files[0], status: "removed" },
        { ...preview.files[1], status: "failed" },
      ],
      counts: { removed: 1, failed: 1, unknown: 0 },
      readbackComplete: true,
    };
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://local");
      if (url.pathname === "/api/arr-language") {
        const instance = url.searchParams.get("instance")!;
        return Response.json(instance === "sonarr"
          ? { instance, type: "sonarr", complete: true, failures: [], rows: sonarrRows }
          : { instance, type: "radarr", complete: true, failures: [], rows: [{ id: "m", title: "French film", group: "French film", href: "#", languages: ["French"] }] });
      }
      if (url.pathname === "/api/arr-language/deletions/preview" && init?.method === "POST") {
        previewBody = JSON.parse(String(init.body));
        return Response.json(preview);
      }
      if (url.pathname === "/api/arr-language/deletions/confirm" && init?.method === "POST") {
        confirmBody = JSON.parse(String(init.body));
        return Response.json(report);
      }
      throw new Error(`unexpected fetch ${url.pathname}`);
    }) as unknown as typeof fetch;

    render(<ArrLanguagePage />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /^English/ }));
    expect(screen.queryByRole("button", { name: /Delete flagged files/ })).toBeNull();

    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    const deleteButton = await screen.findByRole("button", { name: "Delete flagged files for Show" });
    expect(screen.getAllByRole("button", { name: /Delete flagged files/ })).toHaveLength(1);
    expect(deleteButton.closest("details")?.open).toBe(false);
    fireEvent.click(deleteButton);

    await waitFor(() => expect(screen.getByRole("dialog", { name: "Confirm file deletion" })).toBeInTheDocument());
    expect(previewBody).toEqual({ instance: "sonarr", seriesId: 7, languages: ["English"] });
    const dialog = screen.getByRole("dialog", { name: "Confirm file deletion" });
    expect(dialog).toHaveTextContent("Instance: Sonarr");
    expect(dialog).toHaveTextContent("Series: Show");
    expect(dialog).toHaveTextContent("Selected languages: English");
    expect(dialog).toHaveTextContent("S02E02 - French.mkv");
    expect(dialog).toHaveTextContent("S02E05 - Shared.mkv");
    expect(dialog).toHaveTextContent("S02E05 · Shared one");
    expect(dialog).toHaveTextContent("S02E06 · Shared two");
    expect(dialog).toHaveTextContent("Orphan.mkv: No attached episodes");
    expect(dialog).toHaveTextContent("Permanent removal: no recycle bin");
    expect(dialog).toHaveTextContent("Empty folders will be deleted");
    expect(dialog).toHaveTextContent("Sonarr is configured to unmonitor");
    expect(dialog).toHaveTextContent("No search is started. RSS may reacquire monitored missing episodes.");

    fireEvent.click(screen.getByRole("button", { name: "Delete 2 flagged files" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Deletion result" })).toBeInTheDocument());
    expect(confirmBody).toEqual({ previewId: "p-1" });
    const resultDialog = screen.getByRole("dialog", { name: "Deletion result" });
    expect(resultDialog).toHaveTextContent("Removed: 1 · Failed: 1 · Unknown: 0");
    expect(resultDialog).toHaveTextContent("S02E02 - French.mkv");
    expect(resultDialog).toHaveTextContent("removed");
    expect(resultDialog).toHaveTextContent("failed");
    expect(resultDialog).toHaveTextContent("No search is started. RSS may reacquire monitored missing episodes.");
  });

  test("shows a stale confirmation message without claiming deletion", async () => {
    let confirmCalls = 0;
    globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://local");
      if (url.pathname === "/api/arr-language") {
        return Response.json({
          instance: "sonarr", type: "sonarr", complete: true, failures: [],
          rows: [{ id: "7-20", title: "S02E02 · French", group: "Show", groupId: "7", href: "#", languages: ["French"] }],
        });
      }
      if (url.pathname === "/api/arr-language/deletions/preview" && init?.method === "POST") {
        return Response.json({
          previewId: "p-stale", instance: "sonarr", series: { id: 7, title: "Show" }, languages: ["English"],
          files: [{ id: 2, relativePath: "S02E02 - French.mkv", episodes: [{ id: 20, seasonNumber: 2, episodeNumber: 2, title: "French" }], languages: ["French"] }],
          skipped: [], counts: { files: 1, episodes: 1 },
          warnings: { permanentDeletion: false, deleteEmptyFolders: false, autoUnmonitorOnDelete: false },
          expiresAt: "2027-01-02T00:00:00.000Z",
        });
      }
      if (url.pathname === "/api/arr-language/deletions/confirm" && init?.method === "POST") {
        confirmCalls += 1;
        return Response.json({ error: "Preview is stale or expired" }, { status: 409 });
      }
      throw new Error(`unexpected fetch ${url.pathname}`);
    }) as unknown as typeof fetch;

    render(<ArrLanguagePage />);
    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: /^English/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete flagged files for Show" }));
    await screen.findByRole("button", { name: "Delete 1 flagged files" });
    fireEvent.click(screen.getByRole("button", { name: "Delete 1 flagged files" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Deletion error" })).toBeInTheDocument());
    expect(confirmCalls).toBe(1);
    expect(screen.getByRole("alert")).toHaveTextContent("This preview is stale. Nothing was deleted.");
    expect(screen.queryByRole("dialog", { name: "Deletion result" })).toBeNull();
  });

  test("disables deletion triggers when the Sonarr inventory is incomplete", async () => {
    globalThis.fetch = mock(async () => Response.json({
      instance: "sonarr", type: "sonarr", complete: false, failures: ["Show"],
      rows: [{ id: "7-20", title: "S02E02 · French", group: "Show", groupId: "7", href: "#", languages: ["French"] }],
    })) as unknown as typeof fetch;
    render(<ArrLanguagePage />);
    fireEvent.change(screen.getByLabelText("Instance"), { target: { value: "sonarr" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: /^English/ }));
    expect(screen.getByRole("button", { name: "Delete flagged files for Show" })).toBeDisabled();
  });
});
