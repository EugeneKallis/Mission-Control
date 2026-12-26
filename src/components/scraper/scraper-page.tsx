"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useToast } from "@/components/toast-provider";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AccessGate } from "./access-gate";
import { ScraperCard } from "./scraper-card";
import { ConfigFieldsModal } from "@/components/config/config-fields-modal";
import { fieldsForGroup } from "@/lib/config-fields";
import {
  SOURCES,
  type ScraperSource,
  type ScrapeResultView,
  type ScrapeResultsCursor,
  type ScrapeResultsPage,
} from "./scraper-types";

/**
 * Scraper page client component.
 *
 * Layout (mirrors scraper.templ exactly):
 *  - #scraper-content-container is the scroll container (the page
 *    root): max-w-1400, h-full, overflow-y-auto, scroll-snap-type: y
 *    mandatory. The AppShell main area's overflow is suppressed via
 *    the `body:has(#scraper-content-container) #main-scroll-container`
 *    rule in globals.css.
 *  - #scraper-header-section is the first snap target (toolbar, tag
 *    filter, source tabs, status line).
 *  - Each `.card-snap-area` card is a snap target with
 *    min-height: 90dvh (mobile) / 100dvh (md+).
 *  - Back-to-top button is fixed at the bottom-right of the viewport.
 *  - Results load incrementally: the first page is fetched on mount and
 *    whenever the source changes, and scrolling within 300px of the bottom
 *    requests the next page. A request-generation token plus the rendered-
 *    source ref discard responses that belong to a superseded source or
 *    fetch, and `nextCursor: null` stops further continuation requests.
 *  - Keyboard nav (d=download, h=hide, arrows=move between snap
 *    targets) finds the active card by its proximity to the viewport
 *    top, mirroring the ServerTool JS.
 */
export function ScraperPage({
  initialSource,
}: {
  initialSource: ScraperSource;
}) {
  const toast = useToast();
  const [source, setSource] = useState<ScraperSource>(initialSource);
  const [results, setResults] = useState<ScrapeResultView[]>([]);
  const [counts, setCounts] = useState<Record<ScraperSource, number>>({
    "projectjav": 0,
    pornrips: 0,
  });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [isScraping, setIsScraping] = useState(false);
  const [anyScraping, setAnyScraping] = useState(false);
  const [hideAllConfirmOpen, setHideAllConfirmOpen] = useState(false);
  const [showBackToTop, setShowBackToTop] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [brokenOnly, setBrokenOnly] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const renderedSourceRef = useRef(initialSource);
  const requestGenerationRef = useRef(0);
  const continuationInFlightRef = useRef(false);
  const loadingRef = useRef(true);
  const nextCursorRef = useRef<ScrapeResultsCursor | null>(null);
  const previousIsScrapingRef = useRef(false);
  const fetchResultsRef = useRef<() => Promise<void>>(async () => {});
  const fetchNextPageRef = useRef<() => Promise<void>>(async () => {});

  const resetPagination = useCallback(() => {
    requestGenerationRef.current += 1;
    continuationInFlightRef.current = false;
    loadingRef.current = true;
    nextCursorRef.current = null;
    setLoadingMore(false);
    return requestGenerationRef.current;
  }, []);

  // ── Fetch the first page when source changes or results are invalidated ─
  const fetchResults = useCallback(async () => {
    if (source !== renderedSourceRef.current) return;
    const generation = resetPagination();
    setLoading(true);
    try {
      const res = await fetch(`/api/scraper/results?source=${source}${brokenOnly ? "&brokenOnly=1" : ""}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as Partial<ScrapeResultsPage>;
      if (generation !== requestGenerationRef.current) return;
      setResults(data.results ?? []);
      setCounts({
        "projectjav": data.counts?.["projectjav"] ?? 0,
        pornrips: data.counts?.pornrips ?? 0,
      });
      nextCursorRef.current = data.nextCursor ?? null;
    } catch (err) {
      if (generation !== requestGenerationRef.current) return;
      console.error("Failed to fetch scraper results:", err);
      toast.showToast("Failed to load scraper results", "error");
    } finally {
      if (generation === requestGenerationRef.current) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  }, [brokenOnly, resetPagination, source, toast]);

  const fetchNextPage = useCallback(async () => {
    const cursor = nextCursorRef.current;
    const src = renderedSourceRef.current;
    if (loadingRef.current || !cursor || continuationInFlightRef.current) {
      return;
    }

    const generation = requestGenerationRef.current;
    continuationInFlightRef.current = true;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({
        source: src,
        cursorCreatedAt: cursor.createdAt,
        cursorId: String(cursor.id),
      });
      if (brokenOnly) params.set("brokenOnly", "1");
      const res = await fetch(`/api/scraper/results?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as Partial<ScrapeResultsPage>;
      if (
        generation !== requestGenerationRef.current ||
        renderedSourceRef.current !== src
      ) {
        return;
      }

      const pageResults = data.results ?? [];
      setResults((current) => {
        const existingIds = new Set(current.map((result) => result.id));
        return [
          ...current,
          ...pageResults.filter((result) => !existingIds.has(result.id)),
        ];
      });
      if (data.counts) {
        setCounts({
          "projectjav": data.counts["projectjav"] ?? 0,
          pornrips: data.counts.pornrips ?? 0,
        });
      }
      nextCursorRef.current = data.nextCursor ?? null;
    } catch (err) {
      if (generation !== requestGenerationRef.current) return;
      console.error("Failed to fetch next scraper results page:", err);
      toast.showToast("Failed to load scraper results", "error");
    } finally {
      if (generation === requestGenerationRef.current) {
        continuationInFlightRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [brokenOnly, toast]);

  useLayoutEffect(() => {
    renderedSourceRef.current = source;
  }, [source]);

  useEffect(() => {
    fetchResultsRef.current = fetchResults;
  }, [fetchResults]);

  useEffect(() => {
    fetchNextPageRef.current = fetchNextPage;
  }, [fetchNextPage]);

  useEffect(() => {
    void fetchResultsRef.current();
  }, [source, brokenOnly]);

  // ── Poll scraping status every 2s (for the spinner state) ────────────

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const [sourceRes, allRes] = await Promise.all([
          fetch(`/api/scraper/status?source=${source}`),
          fetch("/api/scraper/status-all"),
        ]);
        if (sourceRes.ok) {
          const data = await sourceRes.json();
          if (!cancelled) setIsScraping(Boolean(data.is_scraping));
        }
        if (allRes.ok) {
          const data = await allRes.json();
          if (!cancelled) setAnyScraping(Boolean(data.is_scraping));
        }
      } catch {
        /* ignore */
      }
    };
    void tick();
    const id = setInterval(tick, 2000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [source]);

  // ── Reload results only when a scrape transitions to finished ─────────
  useEffect(() => {
    const wasScraping = previousIsScrapingRef.current;
    previousIsScrapingRef.current = isScraping;
    if (wasScraping && !isScraping) {
      void fetchResultsRef.current();
    }
  }, [isScraping]);

  // ── Action handlers ──────────────────────────────────────────────────
  const triggerScrape = useCallback(
    async (src: ScraperSource) => {
      try {
        const res = await fetch("/api/scraper/trigger", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source: src }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error ?? `HTTP ${res.status}`);
        }
        toast.showToast(`Scraping ${src}…`, "info");
      } catch (err) {
        toast.showToast(
          err instanceof Error ? err.message : "Failed to trigger scrape",
          "error"
        );
      }
    },
    [toast]
  );

  const triggerScrapeAll = useCallback(async () => {
    try {
      const res = await fetch("/api/scraper/trigger-all", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      toast.showToast("Scraping all sources…", "info");
      setAnyScraping(true);
    } catch {
      toast.showToast("Failed to trigger scrape-all", "error");
    }
  }, [toast]);

  const hideAll = useCallback(
    async (src: ScraperSource) => {
      try {
        const res = await fetch("/api/scraper/hide-all", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source: src }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        toast.showToast(`Hid ${data.hidden ?? 0} items`, "success");
        await fetchResults();
      } catch {
        toast.showToast("Failed to hide all", "error");
      }
    },
    [toast, fetchResults]
  );

  const undoHide = useCallback(
    async (src: ScraperSource) => {
      try {
        const res = await fetch("/api/scraper/undo", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source: src }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error ?? `HTTP ${res.status}`);
        }
        toast.showToast("Undone", "success");
        await fetchResults();
      } catch (err) {
        toast.showToast(
          err instanceof Error ? err.message : "Failed to undo",
          "error"
        );
      }
    },
    [toast, fetchResults]
  );

  const clearAndRescrape = useCallback(
    async (src: ScraperSource) => {
      try {
        const res = await fetch("/api/scraper/refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source: src }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        toast.showToast(`Clearing & rescraping ${src}…`, "info");
        await fetchResults();
      } catch {
        toast.showToast("Failed to refresh", "error");
      }
    },
    [toast, fetchResults]
  );

  // Hide a card optimistically and advance to the next visible card.
  //
  // The first card is preceded by #scraper-header-section, another mandatory
  // snap target. Removing that card while snapping is enabled lets the browser
  // re-evaluate snap points after the layout change and race the requested
  // destination — often re-snapping to the header at scrollTop 0. Suspend
  // snapping across the mutation, read the next card's post-layout offset, and
  // assign scrollTop synchronously before restoring mandatory snapping.
  //
  // Walk forward in the full DOM list, skipping any previously-hidden cards
  // between the requested card and the next visible snap target.
  const hideCardAndAdvance = useCallback((id: number): HTMLElement | null => {
    const container = containerRef.current;
    if (!container) return null;
    const cards = Array.from(
      container.querySelectorAll<HTMLElement>(".scraper-card")
    );
    const cardIndex = cards.findIndex(
      (card) => card.getAttribute("data-id") === String(id)
    );
    if (cardIndex === -1) return null;
    const card = cards[cardIndex];
    let next: HTMLElement | null = null;
    for (let i = cardIndex + 1; i < cards.length; i++) {
      const candidate = cards[i];
      if (
        candidate.style.display === "none" ||
        candidate.classList.contains("is-user-hidden")
      ) {
        continue;
      }
      next = candidate;
      break;
    }
    if (!next) {
      card.classList.add("is-user-hidden");
      card.style.display = "none";
      return card;
    }

    const previousSnapType = container.style.scrollSnapType;
    try {
      container.style.scrollSnapType = "none";
      card.classList.add("is-user-hidden");
      card.style.display = "none";
      container.scrollTop = next.offsetTop;
    } finally {
      container.style.scrollSnapType = previousSnapType;
    }
    return card;
  }, []);

  const downloadItem = useCallback(
    async (id: number) => {
      // Remove the card and advance before the request so the next snap target
      // remains stable while the server processes the download.
      const card = hideCardAndAdvance(id);
      if (card) {
        setCounts((current) => ({
          ...current,
          [source]: Math.max(0, current[source] - 1),
        }));
      }
      try {
        const res = await fetch("/api/scraper/download", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          if (data.hidden) {
            toast.showToast(data.error ?? "Zurg rejected the torrent; item hidden", "error");
            return;
          }
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }
        toast.showToast("Sent to Zurg!", "success");
      } catch (err) {
        if (card) {
          card.style.display = "";
          card.classList.remove("is-user-hidden");
          setCounts((current) => ({ ...current, [source]: current[source] + 1 }));
        }
        toast.showToast(
          err instanceof Error ? err.message : "Download failed",
          "error",
        );
      }
    },
    [toast, hideCardAndAdvance, source],
  );

  const hideItem = useCallback(
    async (id: number) => {
      // See downloadItem above for why removal and scroll advance are one
      // synchronous step instead of fade-then-display:none.
      const card = hideCardAndAdvance(id);
      if (card) {
        setCounts((current) => ({
          ...current,
          [source]: Math.max(0, current[source] - 1),
        }));
      }
      try {
        const res = await fetch("/api/scraper/hide", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        toast.showToast("Hidden", "success");
      } catch {
        if (card) {
          card.style.display = "";
          card.classList.remove("is-user-hidden");
          setCounts((current) => ({ ...current, [source]: current[source] + 1 }));
        }
        toast.showToast("Failed to hide", "error");
      }
    },
    [toast, hideCardAndAdvance, source],
  );


  // ── Keyboard nav (mirrors ServerTool scraper.templ) ─────────────────
  // D / H: find the card whose top is closest to (and at or above)
  //        the viewport top — that is the "active" card. Trigger
  //        download / hide on it.
  // j / k / ArrowDown / ArrowUp: the snap targets are the header
  //        section and every card. Move to the next / previous one
  //        based on the current scrollTop.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      const container = containerRef.current;
      if (!container) return;

      const key = e.key.toLowerCase();
      if (key === "d" || key === "h") {
        e.preventDefault();
        const cards = Array.from(
          container.querySelectorAll<HTMLElement>(".scraper-card")
        ).filter(
          (c) => c.style.display !== "none" && !c.classList.contains("is-user-hidden")
        );
        let activeCard: HTMLElement | null = null;
        let bestTop = Infinity;
        for (const card of cards) {
          const rect = card.getBoundingClientRect();
          if (rect.top >= -100 && rect.top < bestTop) {
            bestTop = rect.top;
            activeCard = card;
          }
        }
        if (!activeCard) return;
        const id = Number(activeCard.getAttribute("data-id"));
        if (!id) return;
        if (key === "d") void downloadItem(id);
        else void hideItem(id);
        return;
      }

      const isDown = e.key === "ArrowDown" || key === "j";
      const isUp = e.key === "ArrowUp" || key === "k";
      if (!isDown && !isUp) return;
      e.preventDefault();
      const targets: HTMLElement[] = [];
      const header = container.querySelector<HTMLElement>("#scraper-header-section");
      if (header) targets.push(header);
      container
        .querySelectorAll<HTMLElement>(".scraper-card")
        .forEach((c) => {
          // Skip user-hidden cards: their offsetTop reads as 0
          // (display:none elements have no layout box), so scrolling
          // to them would jump to the top. Hide/down already advance
          // past hidden cards, so arrow keys should too.
          if (c.style.display === "none" || c.classList.contains("is-user-hidden")) return;
          targets.push(c);
        });
      if (targets.length === 0) return;
      const scrollTop = container.scrollTop;
      let idx = 0;
      for (let i = 0; i < targets.length; i++) {
        if (targets[i].offsetTop <= scrollTop + 100) idx = i;
      }
      idx = isDown ? Math.min(idx + 1, targets.length - 1) : Math.max(idx - 1, 0);
      container.scrollTo({ top: targets[idx].offsetTop, behavior: "smooth" });
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [downloadItem, hideItem]);

  // ── Back-to-top and incremental loading scroll listener ───────────────
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onScroll = () => {
      setShowBackToTop(container.scrollTop > 300);
      if (
        container.scrollHeight - container.scrollTop - container.clientHeight <= 300
      ) {
        void fetchNextPageRef.current();
      }
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => container.removeEventListener("scroll", onScroll);
  }, []);

  const scrollToTop = useCallback(() => {
    containerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  // ── Render ────────────────────────────────────────────────────────────

  return (
    <>
      <AccessGate />
      <div
        ref={containerRef}
        id="scraper-content-container"
        className="max-w-[1400px] mx-auto relative flex flex-col h-full overflow-y-auto"
        style={{ scrollSnapType: "y mandatory" }}
      >
        {/* ── Header section (first snap target) ───────────────────── */}
        <div
          id="scraper-header-section"
          className="pt-5 pb-2 flex-shrink-0"
          style={{ scrollSnapAlign: "start" }}
        >
          <div className="flex flex-col items-center mb-6 px-4 w-full max-w-full">
            <div className="flex flex-wrap gap-3 justify-center mb-6 w-full">
              <div className="inline">
                <button
                  type="button"
                  onClick={() => setHideAllConfirmOpen(true)}
                  disabled={brokenOnly}
                  title={brokenOnly ? "Hide All is unavailable while filtering broken previews" : undefined}
                  className="flex items-center gap-2 py-2 px-4 text-sm font-semibold rounded-[var(--radius-button)] transition-all bg-warning/15 text-warning border border-warning/30"
                >
                  <span className="material-symbols-outlined text-lg">
                    visibility_off
                  </span>
                  Hide All
                </button>
              </div>
              <button
                type="button"
                aria-pressed={brokenOnly}
                onClick={() => setBrokenOnly((value) => !value)}
                className={`py-2 px-4 text-sm font-semibold rounded-[var(--radius-button)] border ${brokenOnly ? "bg-error/15 text-error border-error/30" : "bg-surface text-on-surface border-outline-variant/30"}`}
              >
                {brokenOnly ? "Showing broken previews" : "Broken previews"}
              </button>
              <div className="inline">
                <button
                  id="undo-hide-btn"
                  onClick={() => void undoHide(source)}
                  className="flex items-center gap-2 py-2 px-4 text-sm font-semibold rounded-[var(--radius-button)] transition-all hover:bg-surface-container active:scale-[0.98] bg-surface text-on-surface border border-outline-variant/30"
                >
                  <span className="material-symbols-outlined text-lg">
                    undo
                  </span>
                  Undo
                </button>
              </div>
              <div className="inline">
                <button
                  id="scrape-all-btn"
                  onClick={() => void triggerScrapeAll()}
                  disabled={anyScraping}
                  className={`flex items-center gap-2 py-2 px-4 text-sm font-semibold rounded-none transition-all ${
                    anyScraping
                      ? "cursor-not-allowed opacity-70"
                      : "btn-primary"
                  }`}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: "18px" }}>
                    auto_awesome
                  </span>
                  {anyScraping ? "Scraping…" : "Scrape All"}
                </button>
              </div>
              <div className="inline">
                <button
                  id="scrape-now-btn"
                  onClick={() => void triggerScrape(source)}
                  disabled={isScraping}
                  className={`font-semibold py-2 px-4 rounded-[var(--radius-button)] transition-all flex items-center gap-2 text-sm ${
                    isScraping
                      ? "cursor-not-allowed opacity-70 bg-surface text-on-surface-variant"
                      : "bg-primary text-on-primary hover:bg-primary-dim active:scale-[0.98]"
                  }`}
                >
                  {isScraping ? (
                    <>
                      <span className="material-symbols-outlined text-lg animate-spin">
                        progress_activity
                      </span>
                      Scraping…
                    </>
                  ) : (
                    <>
                      <span className="material-symbols-outlined text-lg">
                        cloud_download
                      </span>
                      Scrape Now
                    </>
                  )}
                </button>
              </div>
              <div className="inline">
                <button
                  onClick={() => void clearAndRescrape(source)}
                  className="flex items-center gap-2 py-2 px-4 text-sm font-semibold rounded-[var(--radius-button)] transition-all bg-error/15 text-error border border-error/30"
                >
                  <span className="material-symbols-outlined text-lg">
                    refresh
                  </span>
                  Clear &amp; Rescrape
                </button>
              </div>
              <div className="inline">
                <button
                  type="button"
                  onClick={() => setShowSettings(true)}
                  aria-label="Download integrations settings"
                  className="flex items-center gap-2 py-2 px-4 text-sm font-semibold rounded-[var(--radius-button)] transition-all hover:bg-surface-container active:scale-[0.98] bg-surface text-on-surface border border-outline-variant/30"
                >
                  <span className="material-symbols-outlined text-lg">
                    settings
                  </span>
                </button>
              </div>
            </div>

            {/* Source tabs */}
            <div
              className="flex overflow-x-auto w-full justify-start md:justify-center border-b border-outline-variant/30"
            >
              {SOURCES.map((s) => {
                const active = source === s;
                return (
                  <button
                    key={s}
                    onClick={() => {
                      if (s !== source) {
                        resetPagination();
                        setSource(s);
                      }
                      window.history.replaceState(null, "", `/scraper?source=${s}`);
                      // Scroll back to the top so the header is visible.
                      containerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                    className={`px-8 py-2.5 text-sm font-semibold transition-all border-b-2 bg-transparent ${
                      active ? "text-on-surface border-rose-500" : "text-on-surface-variant border-transparent hover:text-on-surface"
                    }`}
                  >
                    {s === "projectjav" ? "ProjectJAV" : "PornRips"}{" "}
                    <span
                      title={`${counts[s]} visible ${counts[s] === 1 ? "record" : "records"}`}
                      aria-label={`${counts[s]} visible ${counts[s] === 1 ? "record" : "records"}`}
                      className="rounded-full bg-surface-container px-1.5 py-0.5 text-xs text-on-surface-variant"
                    >
                      {counts[s]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <p className="text-center text-xs italic mb-4 text-on-surface-variant">
            Source: {source}
          </p>
        </div>

        {loading ? (
          <p className="text-center py-12 italic text-on-surface-variant">
            Loading…
          </p>
        ) : results.length === 0 ? (
          <p className="text-center py-12 italic text-on-surface-variant">
            No results found.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-5">
              {results.map((r) => (
                <ScraperCard
                  key={r.id}
                  result={r}
                  onDownload={(id) => void downloadItem(id)}
                  onHide={(id) => void hideItem(id)}
                />
              ))}
            </div>
            {loadingMore && (
              <p
                aria-live="polite"
                className="py-6 text-center text-sm italic text-on-surface-variant"
              >
                Loading more…
              </p>
            )}
          </>
        )}
      </div>

      {/* ── Back-to-top button (fixed, bottom-right) ──────────────── */}
      <button
        onClick={scrollToTop}
        className={`fixed bottom-5 right-5 p-3 rounded-full shadow-lg transition-all duration-300 z-50 ${
          showBackToTop ? "opacity-100 translate-y-0 pointer-events-auto" : "opacity-0 translate-y-8 pointer-events-none"
        } bg-primary text-on-primary`}
        aria-label="Back to top"
      >
        <span className="material-symbols-outlined">arrow_upward</span>
      </button>
      <ConfirmDialog
        open={hideAllConfirmOpen}
        onClose={() => setHideAllConfirmOpen(false)}
        onConfirm={() => {
          setHideAllConfirmOpen(false);
          void hideAll(source);
        }}
        title={`Hide all ${counts[source]} item${counts[source] === 1 ? "" : "s"}?`}
        icon="visibility_off"
        confirmLabel="Hide All"
        variant="danger"
      >
        <p className="text-sm text-on-surface-variant">
          This will hide every visible {source} card. You can undo the most recent hide.
        </p>
      </ConfirmDialog>
      {showSettings && (
        <ConfigFieldsModal
          fields={fieldsForGroup("downloads")}
          title="Download integrations"
          icon="cloud_download"
          onClose={() => setShowSettings(false)}
        />
      )}
    </>
  );
}
