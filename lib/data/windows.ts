// Weekend windows of 5-minute candles (design D4) and which pools the snapshot keeps (fallback-pool rule, A5b).
//
// Pure (no I/O): request planning, the pool-keeping rule and its consistency check. Used by scripts/snapshot.ts
// (recording), scripts/verify-snapshot.ts (checking) and the app (reading the recorded windows back).
//
// Window of a weekend: 5-minute candles starting in [t_close − 60 min, t_open + 65 min), requested newest first with
// `before_timestamp` (inclusive: the API returns the candle that starts at it) and a `limit` sized to the window.
// The API counts `limit` candles back from the last traded candle at or before the anchor, filling empty intervals
// only between trades, so a page reaches at least as far back as planned. Pages are deterministic (page k is
// anchored one `limit` before page k−1), so the same request can be looked up in the snapshot without reading the
// previous page. Normal weekends fit in one page; long weekends (holidays) need two. `dataUntil` (A5: "the series is
// complete up to here") is the end of the window, so a truncated window can never look like "no trade".
//
// Which pools are kept (docs/METHODOLOGY.md, section 5): every candidate pool of the weekend is fetched; the
// snapshot keeps, in volume order and without skipping any, the pools from the top one down to the measured pool
// (the first one with no stale point). If every pool is stale, it keeps them all. The others are only listed in
// `windows.json` (volume, point statuses and sha256 of their pages), because they cannot change the measurement:
// `measureWeekend` on the kept pools gives the same pool, status and metrics as on all of them (checked when
// recording and again by verify-snapshot).
import { cgEndpoints, type CgRequest } from "../cg/endpoints";
import { ohlcvCandles } from "../cg/schemas";
import type { MarketWeekend } from "../gap/calendar";
import { measureWeekend, type ExclusionReason, type WeekendObservation, type WeekendStatus } from "../gap/metrics";
import { CANDLE_SECONDS, normalizeCandles, type Candle, type PoolSeries } from "../gap/points";
import type { EntryMeta, Snapshot, SnapshotEntry } from "./snapshot";

/** Candles kept before `t_close` (C_fri needs ≤ 10 min of look-back; one hour shows the end of the session). */
export const WINDOW_LEAD_SEC = 60 * 60;
/** Candles kept after `t_open` (up to the 10:30 ET candle: the Monday path of the demo). */
export const WINDOW_TAIL_SEC = 65 * 60;
/** Maximum candles per OHLCV request. */
export const OHLCV_MAX_LIMIT = 1000;

export interface WindowPage {
  before_timestamp: number;
  limit: number;
}

export interface WeekendWindow {
  /** First candle start (unix s). */
  from: number;
  /** End of coverage (unix s) = end of the newest candle = `dataUntil`. */
  until: number;
  candles: number;
  pages: WindowPage[];
}

const toSec = (d: Date) => Math.floor(d.getTime() / 1000);

export function weekendWindow(weekend: MarketWeekend): WeekendWindow {
  const from = toSec(weekend.tClose) - WINDOW_LEAD_SEC;
  const until = toSec(weekend.tOpen) + WINDOW_TAIL_SEC;
  const candles = Math.ceil((until - from) / CANDLE_SECONDS);
  const pages: WindowPage[] = [];
  // `before_timestamp` is inclusive (a candle starting exactly at it is returned), so the newest candle of the
  // window, which starts at `until − 5 min`, is the first page's anchor.
  let before = until - CANDLE_SECONDS;
  let left = candles;
  while (left > 0) {
    const limit = Math.min(OHLCV_MAX_LIMIT, left);
    pages.push({ before_timestamp: before, limit });
    before -= limit * CANDLE_SECONDS;
    left -= limit;
  }
  return { from, until, candles, pages };
}

/** 5-minute OHLCV request of one window page (USD, the stock token as base, empty intervals included). */
export function windowRequest(pool: string, page: WindowPage): CgRequest {
  return cgEndpoints.ohlcv(pool, "minute", {
    aggregate: 5,
    before_timestamp: page.before_timestamp,
    limit: page.limit,
    currency: "usd",
    include_empty_intervals: true,
    token: "base",
  });
}

/** Daily candles of a pool's whole history up to `cutoff` (one request: 1000 days > the life of any xStocks pool). */
export function dailyHistoryRequest(pool: string, cutoff: number): CgRequest {
  return cgEndpoints.ohlcv(pool, "day", { aggregate: 1, before_timestamp: cutoff, limit: OHLCV_MAX_LIMIT, currency: "usd", token: "base" });
}

/** Hourly candles of the last `days` days before `cutoff`, newest page first (1000 hours per page). */
export function hourlyHistoryRequests(pool: string, cutoff: number, days: number): CgRequest[] {
  const out: CgRequest[] = [];
  let left = Math.max(0, Math.round(days * 24));
  let before = cutoff;
  while (left > 0) {
    const limit = Math.min(OHLCV_MAX_LIMIT, left);
    out.push(
      cgEndpoints.ohlcv(pool, "hour", { aggregate: 1, before_timestamp: before, limit, currency: "usd", include_empty_intervals: true, token: "base" }),
    );
    before -= limit * 3600;
    left -= limit;
  }
  return out;
}

/** Joins the candles of a window's pages into one series for the gap engine. */
export function windowSeries(pool: string, pageBodies: readonly unknown[], window: Pick<WeekendWindow, "until">, label?: string): PoolSeries {
  const candles: Candle[] = [];
  for (const body of pageBodies) candles.push(...ohlcvCandles(body));
  return { pool, ...(label !== undefined ? { label } : {}), candles: normalizeCandles(candles), dataUntil: window.until };
}

// ---------------------------------------------------------------------------------------------------------------
// Which pools to keep
// ---------------------------------------------------------------------------------------------------------------

/**
 * - `prefix`: pools from rank 1 down to the measured pool (the first with no stale point);
 * - `all_stale`: every pool has a stale point, so every traded pool is kept (the top one is measured);
 * - `forced_all`: every traded pool kept on purpose (e.g. the NVDAx weekend of 2026-11-21, docs/METHODOLOGY.md, section 7);
 * - `none`: no pool traded in the window.
 */
export type KeepRule = "prefix" | "all_stale" | "forced_all" | "none";

export interface KeepDecision {
  observation: WeekendObservation;
  rule: KeepRule;
  /** Pools to store, in rank order. */
  keep: string[];
}

export function poolsToKeep(weekend: MarketWeekend, series: readonly PoolSeries[], options: { ticker?: string; forceAll?: boolean } = {}): KeepDecision {
  const observation = measureWeekend(weekend, series, { ticker: options.ticker ?? null });
  const ranked = [...observation.candidates].sort((a, b) => a.rank - b.rank);
  const traded = ranked.filter((c) => c.volumeUsd > 0).map((c) => c.pool);
  if (!observation.pool || traded.length === 0) return { observation, rule: "none", keep: [] };
  if (options.forceAll) return { observation, rule: "forced_all", keep: traded };
  const pts = observation.points;
  const measuredStale = pts !== null && [pts.c_fri, pts.p_obs, pts.o_mon].some((p) => p.status === "stale");
  if (measuredStale) return { observation, rule: "all_stale", keep: traded };
  const idx = traded.indexOf(observation.pool);
  return { observation, rule: "prefix", keep: traded.slice(0, idx + 1) };
}

/** Fields of two observations that must match for the kept pools to stand in for all of them. */
function signature(o: WeekendObservation): string {
  return JSON.stringify({
    pool: o.pool,
    status: o.status,
    exclusions: o.exclusions,
    fallbackPool: o.fallbackPool,
    poolRank: o.poolRank,
    topPool: o.topPool,
    metrics: o.metrics,
    points: o.points && [o.points.c_fri, o.points.p_obs, o.points.o_mon].map((p) => [p.status, p.price, p.lastTradeStart]),
  });
}

export function sameMeasurement(a: WeekendObservation, b: WeekendObservation): boolean {
  return signature(a) === signature(b);
}

// ---------------------------------------------------------------------------------------------------------------
// windows.json (index of every candidate pool checked, kept or not)
// ---------------------------------------------------------------------------------------------------------------

export const WINDOW_INDEX_FILE = "windows.json";

export interface IndexedPage extends WindowPage {
  sha256: string;
  bytes: number;
  status: number;
  fetched_at: string;
}

export interface IndexedCandidate {
  pool: string;
  rank: number;
  volume_usd: number;
  status: WeekendStatus;
  exclusions: ExclusionReason[];
  g: number | null;
  stored: boolean;
  pages: IndexedPage[];
}

export interface WindowIndexEntry {
  ticker: string;
  weekend: string;
  t_close: string;
  t_open: string;
  long: boolean;
  rule: KeepRule;
  measured_pool: string | null;
  measured_rank: number | null;
  fallback_pool: boolean;
  status: WeekendStatus;
  exclusions: ExclusionReason[];
  /** Candidate pools that did not exist yet at `t_open` (not requested). */
  not_created: string[];
  candidates: IndexedCandidate[];
}

export interface WindowIndex {
  format: 1;
  note: string;
  observation: string;
  min_reserve_usd: number;
  window: { lead_sec: number; tail_sec: number };
  entries: Record<string, WindowIndexEntry>;
}

export const windowKey = (ticker: string, weekendId: string) => `${ticker}:${weekendId}`;

/** The windows.json entry of one ticker and weekend, from the keep decision and the pages fetched per pool. */
export function buildIndexEntry(
  ticker: string,
  weekend: MarketWeekend,
  decision: KeepDecision,
  pagesByPool: ReadonlyMap<string, IndexedPage[]>,
  notCreated: readonly string[] = [],
): WindowIndexEntry {
  const obs = decision.observation;
  return {
    ticker,
    weekend: weekend.id,
    t_close: weekend.tClose.toISOString(),
    t_open: weekend.tOpen.toISOString(),
    long: weekend.long,
    rule: decision.rule,
    measured_pool: obs.pool,
    measured_rank: obs.poolRank,
    fallback_pool: obs.fallbackPool,
    status: obs.status,
    exclusions: [...obs.exclusions],
    not_created: [...notCreated],
    candidates: [...obs.candidates]
      .sort((a, b) => a.rank - b.rank)
      .map((c) => ({
        pool: c.pool,
        rank: c.rank,
        volume_usd: c.volumeUsd,
        status: c.status,
        exclusions: [...c.exclusions],
        g: c.g,
        stored: decision.keep.includes(c.pool),
        pages: [...(pagesByPool.get(c.pool) ?? [])],
      })),
  };
}

export function emptyWindowIndex(minReserveUsd: number): WindowIndex {
  return {
    format: 1,
    note:
      "Derived index (not an API response). For each ticker and weekend: every candidate pool checked, its USD volume in " +
      "[t_close - 5 min, t_open], point statuses and the sha256 of its 5-minute candle pages. Only the pools with " +
      "stored: true have their bodies in cg/ (listed in manifest.json); the rest cannot change the measurement.",
    observation: "sun19",
    min_reserve_usd: minReserveUsd,
    window: { lead_sec: WINDOW_LEAD_SEC, tail_sec: WINDOW_TAIL_SEC },
    entries: {},
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Reading recorded windows back
// ---------------------------------------------------------------------------------------------------------------

export const WINDOW_META_KIND = "ohlcv_5m_window";

export function windowMeta(ticker: string, weekendId: string, pool: string, page: number, pages: number, until: number): EntryMeta {
  return { kind: WINDOW_META_KIND, ticker, weekend: weekendId, pool, page, pages, data_until: until };
}

type SnapshotReader = Pick<Snapshot, "filter" | "read">;

/** The recorded 5-minute series of every stored pool of one ticker and weekend (empty if none). */
export function recordedWindowSeries(snapshot: SnapshotReader, ticker: string, weekendId: string): PoolSeries[] {
  const entries = snapshot.filter((e) => e.meta?.kind === WINDOW_META_KIND && e.meta.ticker === ticker && e.meta.weekend === weekendId);
  const byPool = new Map<string, SnapshotEntry[]>();
  for (const e of entries) {
    const pool = String(e.meta?.pool);
    byPool.set(pool, [...(byPool.get(pool) ?? []), e]);
  }
  const out: PoolSeries[] = [];
  for (const [pool, list] of [...byPool.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    list.sort((a, b) => Number(a.meta?.page) - Number(b.meta?.page));
    const until = Number(list[0].meta?.data_until);
    out.push(windowSeries(pool, list.map((e) => snapshot.read(e).data), { until }));
  }
  return out;
}

/**
 * Checks one windows.json entry against the stored bodies: the stored pools are ranks 1..k with no gap, they are the
 * ones the rule keeps, and measuring them gives the measured pool and status of the index. Returns the problems.
 */
export function checkWindowEntry(entry: WindowIndexEntry, weekend: MarketWeekend, stored: readonly PoolSeries[]): string[] {
  const problems: string[] = [];
  const where = windowKey(entry.ticker, entry.weekend);
  const flagged = entry.candidates.filter((c) => c.stored).map((c) => c.pool).sort();
  const present = stored.map((s) => s.pool).sort();
  if (JSON.stringify(flagged) !== JSON.stringify(present)) {
    problems.push(`${where}: stored pools ${present.join(",") || "-"} != index ${flagged.join(",") || "-"}`);
    return problems;
  }
  const traded = [...entry.candidates].filter((c) => c.volume_usd > 0).sort((a, b) => a.rank - b.rank);
  const storedRanks = traded.filter((c) => c.stored).map((c) => c.rank);
  const expectedRanks = traded.slice(0, storedRanks.length).map((c) => c.rank);
  if (JSON.stringify(storedRanks) !== JSON.stringify(expectedRanks)) problems.push(`${where}: stored pools skip a rank (${storedRanks.join(",")})`);
  if (stored.length === 0) {
    if (entry.measured_pool !== null) problems.push(`${where}: measured pool ${entry.measured_pool} has no stored candles`);
    return problems;
  }
  const decision = poolsToKeep(weekend, stored, { ticker: entry.ticker, forceAll: entry.rule === "forced_all" });
  const obs = decision.observation;
  if (obs.pool !== entry.measured_pool) problems.push(`${where}: stored candles measure ${obs.pool}, index says ${entry.measured_pool}`);
  if (obs.status !== entry.status) problems.push(`${where}: stored candles give status ${obs.status}, index says ${entry.status}`);
  for (const c of traded.filter((x) => x.stored)) {
    const rank = obs.candidates.find((x) => x.pool === c.pool)?.rank;
    if (rank !== c.rank) problems.push(`${where}: pool ${c.pool} ranks ${rank} on stored candles, ${c.rank} in the index`);
  }
  if (entry.rule === "prefix" && decision.keep.length !== stored.length) problems.push(`${where}: more pools stored than the rule keeps`);
  if (entry.rule === "all_stale" && storedRanks.length !== traded.length) problems.push(`${where}: all pools stale but not all stored`);
  return problems;
}
