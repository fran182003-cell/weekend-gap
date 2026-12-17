/**
 * Curated list of extreme events: weekends whose Monday gap was driven by a
 * known, verified corporate announcement.
 *
 * Pure data, no I/O; safe to import from the browser.
 *
 * Rules (docs/METHODOLOGY.md, section 7):
 * - An extreme event is **never excluded**. Its weekend stays `usable`, stays in
 *   the weekend history table (flagged with `EXTREME_EVENT_BADGE`) and stays in
 *   the "all weekends" statistics. The statistics are also reported without the
 *   flagged weekends (`summarizeVariants` / `aggregateVariants` in `stats.ts`).
 * - The list is curated by hand and closed before computing any statistic; a
 *   weekend is not added because its number is large, only when a corporate
 *   fact explains it and primary sources confirm that fact.
 * - `label` holds corporate facts only, in neutral English: no motives, no
 *   investigations, no politics, nothing that the sources do not state.
 * - `sources[0]` is the primary source (an SEC filing when there is one).
 */

export interface EventSource {
  /** Short title for the link. */
  title: string;
  url: string;
  publisher: string;
}

export interface ExtremeEvent {
  /** Stable id: `<ticker lowercase>-<weekendId>`. */
  id: string;
  /** xStock ticker as used across the app (e.g. `NVDAx`). */
  ticker: string;
  /** Weekend id (the Saturday, NY date), as in `MarketWeekend.id`. */
  weekendId: string;
  /** Neutral one-sentence description: corporate facts only. */
  label: string;
  /** Primary source first. */
  sources: readonly EventSource[];
  /** Date (YYYY-MM-DD) the facts and links were last checked. */
  verifiedAt: string;
  /**
   * Timestamped public facts inside the weekend window, drawn as markers on the 5-minute chart (e.g. when SEC
   * EDGAR accepted a filing). Only instants stated by a source; never a guess of when the market "knew".
   */
  timeline?: readonly EventTimelineMark[];
}

export interface EventTimelineMark {
  /** ISO instant (UTC). */
  at: string;
  /** Short neutral label, e.g. "8-K accepted by SEC EDGAR (08:57:54 ET)". */
  label: string;
  /** Index in `sources` of the source that states the instant. */
  source: number;
}

/** Badge text for flagged weekends (history table, Desk). */
export const EXTREME_EVENT_BADGE = "Extreme event";

/** Short explanation for the "without extreme events" statistic. */
export const EXTREME_EVENT_NOTE =
  "Extreme events are real weekends and are never excluded; the statistics are also shown without them for comparison.";

export const EXTREME_EVENTS: readonly ExtremeEvent[] = [
  {
    id: "nvdax-2026-11-21",
    ticker: "NVDAx",
    weekendId: "2026-11-21",
    label:
      "On Sunday, Nov 22, 2026, NVIDIA's board reinstated Jensen Huang as President and CEO, effective immediately, after his resignation earlier in November; NVIDIA announced it on Monday, Nov 23.",
    sources: [
      {
        title: "NVIDIA Form 8-K, event of Nov 22, 2026 (Item 5.02)",
        url: "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000090/nvda-20261122.htm",
        publisher: "SEC EDGAR",
      },
      {
        title: "NVIDIA Form 8-K, Nov 23, 2026 (press release exhibit)",
        url: "https://www.sec.gov/Archives/edgar/data/0001045810/000104581026000090/nov23pressrelease.htm",
        publisher: "SEC EDGAR",
      },
      {
        title: "NVIDIA Form 8-K, event of Nov 11, 2026",
        url: "https://www.sec.gov/Archives/edgar/data/0001045810/000104581026000082/nvda-20261111.htm",
        publisher: "SEC EDGAR",
      },
      {
        title: "NVIDIA press release, Nov 23, 2026",
        url: "https://nvidianews.nvidia.com/news/nvidia-board-reinstates-jensen-huang-as-president-ceo-and-board-director",
        publisher: "NVIDIA Newsroom",
      },
      {
        title: "Associated Press report, Nov 23, 2026",
        url: "https://www.mprnews.org/story/2026/11/23/nvidia-board-unanimously-reinstates-jensen-huang-as-ceo-and-chairman-says",
        publisher: "AP via MPR News",
      },
    ],
    verifiedAt: "2026-12-03",
    // EDGAR filing index of accession 0001045810-26-000090: accepted 2026-11-23 08:57:54 ET (13:57:54Z, EST).
    timeline: [{ at: "2026-11-23T13:57:54Z", label: "8-K accepted by SEC EDGAR (08:57:54 ET)", source: 0 }],
  },
];

/** The flagged event for one ticker and weekend, or `null`. */
export function findExtremeEvent(
  ticker: string | null,
  weekendId: string,
  events: readonly ExtremeEvent[] = EXTREME_EVENTS,
): ExtremeEvent | null {
  if (ticker === null) return null;
  return events.find((e) => e.ticker === ticker && e.weekendId === weekendId) ?? null;
}

/** Flagged events of one ticker, oldest weekend first. */
export function extremeEventsFor(ticker: string, events: readonly ExtremeEvent[] = EXTREME_EVENTS): ExtremeEvent[] {
  return events
    .filter((e) => e.ticker === ticker)
    .sort((a, b) => (a.weekendId < b.weekendId ? -1 : a.weekendId > b.weekendId ? 1 : 0));
}
