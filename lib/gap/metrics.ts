/**
 * Weekend gap metrics and the per-weekend observation record.
 *
 * Pure functions, no I/O. Definitions (docs/METHODOLOGY.md):
 *   m = P_obs / C_fri − 1   (weekend move)
 *   g = O_mon / C_fri − 1   (Monday gap)
 *   r = O_mon / P_obs − 1   (buy at the weekend price, sell at the open; before costs)
 *
 * A weekend is `usable` only when the three points are `ok` on the measured
 * pool and pass the anomalous-price check; it is `pending` while a point has
 * not happened yet (Live) and `excluded` otherwise, with every reason listed.
 * Each metric is filled when its two points are `ok`, so the history table can
 * show the partial numbers of an excluded weekend, but the statistics only use
 * `usable` weekends.
 *
 * Which pool is measured (fallback-pool rule, docs/METHODOLOGY.md, section 5):
 * 1. Rank the pools by USD volume in `[t_close − 5 min, t_open]` (ties: pool id).
 * 2. Walk them in that order and measure the first pool with **no stale point**
 *    (each of C_fri, P_obs, O_mon is `ok`, `pending` or `no_coverage`). All
 *    three points always come from that one pool; pools are never mixed and
 *    nothing is interpolated.
 * 3. If every pool has a stale point, measure the top pool (the weekend is
 *    excluded with its reasons).
 * The walk only looks at trade timestamps (staleness), never at prices or at
 * `m`, `g`, `r`, so it cannot pick a pool for its result. A pool that is
 * `no_coverage` (truncated fetch) stops the walk: it is not known to be stale.
 * `poolFallback: false` turns the rule off (always the top pool).
 *
 * Anomalous price (A5b): the weekend is excluded as `anomalous_price` when the
 * highest of its `ok` prices (C_fri, P_obs, O_mon) is more than
 * `ANOMALOUS_PRICE_RATIO` (2) times the lowest, i.e. some pair of points moved
 * by more than ×2 or ÷2. It is checked on the measured pool only and never
 * triggers a change of pool.
 */
import { DEFAULT_OBSERVATION_POINT, observationTime, type MarketWeekend, type ObservationPoint } from "./calendar";
import {
  extractPoints,
  weekendPath,
  windowVolumeUsd,
  type PointKind,
  type PoolSeries,
  type PricePoint,
  type StalenessLimits,
  type WeekendPath,
  type WeekendPoints,
} from "./points";

export interface GapMetrics {
  /** Weekend move `P_obs / C_fri − 1`. */
  m: number | null;
  /** Monday gap `O_mon / C_fri − 1`. */
  g: number | null;
  /** Weekend-to-Monday result `O_mon / P_obs − 1`. */
  r: number | null;
}

/** `a / b − 1`, or `null` unless both are finite and positive. */
export function relativeChange(a: number | null, b: number | null): number | null {
  if (a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
  return a / b - 1;
}

const okPrice = (p: PricePoint): number | null => (p.status === "ok" ? p.price : null);

/** `m`, `g`, `r` from the points; each one only when both of its points are `ok`. */
export function gapMetrics(points: WeekendPoints): GapMetrics {
  const cFri = okPrice(points.c_fri);
  const pObs = okPrice(points.p_obs);
  const oMon = okPrice(points.o_mon);
  return {
    m: relativeChange(pObs, cFri),
    g: relativeChange(oMon, cFri),
    r: relativeChange(oMon, pObs),
  };
}

export type ExclusionReason =
  | "no_trades"
  | "stale_c_fri"
  | "stale_p_obs"
  | "stale_o_mon"
  | "no_coverage"
  | "invalid_price"
  | "anomalous_price";

/**
 * Bound of the anomalous-price rule: a weekend is excluded when, among its
 * `ok` prices, max / min > 2 (a ×2 or ÷2 move between two points). Fixed
 * before computing any statistic, well above the largest real weekend move of
 * the universe. /methodology reports the largest ratio of a usable weekend.
 */
export const ANOMALOUS_PRICE_RATIO = 2;

/** English labels for the UI (default limits: 10 / 60 / 10 min, anomalous ratio 2). */
export const EXCLUSION_LABELS: Record<ExclusionReason, string> = {
  no_trades: "no trades in any pool during the weekend window",
  stale_c_fri: "no trade within 10 min of the Friday close",
  stale_p_obs: "no trade within 60 min of the observation time",
  stale_o_mon: "no trade within 10 min of the Monday open",
  no_coverage: "candle data does not reach a reference point",
  invalid_price: "non-positive or non-finite price",
  anomalous_price: "prices more than 2× apart between two points (bad data, not a market move)",
};

/** Label shown next to a weekend measured on a fallback pool. */
export const FALLBACK_POOL_LABEL = "fallback pool: the top-volume pool had no recent trade at one of the three points";

export type WeekendStatus = "usable" | "excluded" | "pending";

export interface PoolCandidate {
  pool: string;
  label?: string;
  volumeUsd: number;
  /** 1 = most weekend volume. */
  rank: number;
  chosen: boolean;
  /** `usable` / `excluded` / `pending` of this pool on its own (quality control only). */
  status: WeekendStatus;
  /** Reasons this pool on its own would be excluded (why a fallback skipped it). */
  exclusions: ExclusionReason[];
  /** Monday gap measured on this pool, if its C_fri and O_mon are `ok`. */
  g: number | null;
}

export interface WeekendObservation {
  ticker: string | null;
  /** Weekend id (the Saturday, NY date). */
  weekendId: string;
  closeDate: string;
  openDate: string;
  tCloseIso: string;
  tOpenIso: string;
  long: boolean;
  earlyClose: boolean;
  observation: ObservationPoint;
  observedAtIso: string;
  /** Measured pool: the top-volume pool, or a fallback pool (`null` if no pool traded). */
  pool: string | null;
  poolLabel: string | null;
  poolVolumeUsd: number;
  /** Volume rank of the measured pool (1 = top), `null` if no pool traded. */
  poolRank: number | null;
  /** The top-volume pool (`null` if no pool traded); equals `pool` unless `fallbackPool`. */
  topPool: string | null;
  /** `true` when the top pool had a stale point and a lower-ranked fresh pool was measured. */
  fallbackPool: boolean;
  /** All pools offered, ranked by volume, with their own gap (quality control). */
  candidates: PoolCandidate[];
  /** Points on the measured pool (`null` if no pool traded). */
  points: WeekendPoints | null;
  metrics: GapMetrics;
  /** Weekend range on the measured pool, relative to `C_fri` when it is `ok`. */
  path: {
    low: number;
    lowAtIso: string;
    high: number;
    highAtIso: string;
    mLow: number | null;
    mHigh: number | null;
    tradedCandles: number;
  } | null;
  status: WeekendStatus;
  exclusions: ExclusionReason[];
}

export interface MeasureOptions {
  ticker?: string | null;
  observation?: ObservationPoint;
  limits?: Partial<StalenessLimits>;
  /** "Now" (unix s) in Live mode; omit for completed weekends. */
  asOf?: number;
  /** Fallback-pool rule (default `true`); `false` always measures the top-volume pool. */
  poolFallback?: boolean;
  /** Anomalous-price bound (default `ANOMALOUS_PRICE_RATIO` = 2); `Infinity` turns the rule off. */
  anomalousPriceRatio?: number;
}

const STALE_REASON: Record<PointKind, ExclusionReason> = {
  c_fri: "stale_c_fri",
  p_obs: "stale_p_obs",
  o_mon: "stale_o_mon",
};

const KINDS: readonly PointKind[] = ["c_fri", "p_obs", "o_mon"];

/**
 * `true` when the highest `ok` price is more than `ratio` times the lowest
 * (needs at least two positive finite `ok` prices).
 */
export function isAnomalousPrice(points: WeekendPoints, ratio: number = ANOMALOUS_PRICE_RATIO): boolean {
  const prices: number[] = [];
  for (const kind of KINDS) {
    const price = okPrice(points[kind]);
    if (price !== null && Number.isFinite(price) && price > 0) prices.push(price);
  }
  if (prices.length < 2) return false;
  return Math.max(...prices) / Math.min(...prices) > ratio;
}

/** `true` when at least one point is known to be stale (the only trigger of the fallback-pool rule). */
export function hasStalePoint(points: WeekendPoints): boolean {
  return KINDS.some((kind) => points[kind].status === "stale");
}

function classify(
  points: WeekendPoints,
  metrics: GapMetrics,
  anomalousRatio: number,
): { status: WeekendStatus; exclusions: ExclusionReason[] } {
  const exclusions: ExclusionReason[] = [];
  let pending = false;
  for (const kind of KINDS) {
    const p = points[kind];
    if (p.status === "pending") pending = true;
    else if (p.status === "stale") exclusions.push(STALE_REASON[kind]);
    else if (p.status === "no_coverage" && !exclusions.includes("no_coverage")) exclusions.push("no_coverage");
  }
  if (isAnomalousPrice(points, anomalousRatio)) exclusions.push("anomalous_price");
  if (exclusions.length > 0) return { status: "excluded", exclusions };
  if (pending) return { status: "pending", exclusions };
  if (metrics.m === null || metrics.g === null || metrics.r === null) {
    return { status: "excluded", exclusions: ["invalid_price"] };
  }
  return { status: "usable", exclusions };
}

const isoOf = (sec: number) => new Date(sec * 1000).toISOString();

/**
 * One pool of one weekend as the engine reads it: its window volume, the three points at an observation time and
 * the weekend path. `analyzeSeries` computes them from the candles.
 */
export interface PoolAnalysis {
  pool: string;
  label?: string;
  /** USD volume of the candles starting in `volumeWindow(weekend)`. */
  volumeUsd: number;
  pointsAt(observation: ObservationPoint, options?: { limits?: Partial<StalenessLimits>; asOf?: number }): WeekendPoints;
  path(asOf?: number): WeekendPath | null;
}

/** The engine's view of a pool series (computed lazily from its candles). */
export function analyzeSeries(weekend: MarketWeekend, p: PoolSeries): PoolAnalysis {
  return {
    pool: p.pool,
    ...(p.label !== undefined ? { label: p.label } : {}),
    volumeUsd: windowVolumeUsd(weekend, p.candles),
    pointsAt: (observation, o = {}) =>
      extractPoints(weekend, p.candles, {
        observation,
        limits: o.limits,
        asOf: o.asOf,
        ...(p.dataUntil !== undefined ? { dataUntil: p.dataUntil } : {}),
      }),
    path: (asOf) => weekendPath(weekend, p.candles, asOf),
  };
}

/**
 * Measures one weekend for one ticker: ranks the pools by volume, picks the
 * measured pool (top pool, or fallback pool when the top one is stale),
 * extracts the points, computes `m`, `g`, `r` and classifies the weekend.
 */
export function measureWeekend(
  weekend: MarketWeekend,
  pools: readonly PoolSeries[],
  options: MeasureOptions = {},
): WeekendObservation {
  return measureAnalyses(
    weekend,
    pools.map((p) => analyzeSeries(weekend, p)),
    options,
  );
}

/** `measureWeekend` over already-analysed pools (same engine, same result). */
export function measureAnalyses(
  weekend: MarketWeekend,
  pools: readonly PoolAnalysis[],
  options: MeasureOptions = {},
): WeekendObservation {
  const observation = options.observation ?? DEFAULT_OBSERVATION_POINT;
  const fallbackOn = options.poolFallback ?? true;
  const anomalousRatio = options.anomalousPriceRatio ?? ANOMALOUS_PRICE_RATIO;
  const extract = (p: PoolAnalysis) => p.pointsAt(observation, { limits: options.limits, asOf: options.asOf });

  // Every pool is measured on its own; the choice below only reads point statuses.
  const rankedPools = [...pools].sort((a, b) => b.volumeUsd - a.volumeUsd || (a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : 0));
  const ranked = rankedPools.map((series, i) => {
    const points = series.volumeUsd > 0 ? extract(series) : null;
    return { ranked: { pool: series.pool, label: series.label, volumeUsd: series.volumeUsd }, rank: i + 1, series, points };
  });
  const traded = ranked.filter((x) => x.series !== undefined && x.points !== null);
  const top = traded[0] ?? null;
  const measured = !top
    ? null
    : fallbackOn
      ? (traded.find((x) => x.points !== null && !hasStalePoint(x.points)) ?? top)
      : top;
  const chosen = measured?.series ?? null;

  const candidates: PoolCandidate[] = ranked.map(({ ranked: r, rank, points: pts }) => {
    const met = pts ? gapMetrics(pts) : { m: null, g: null, r: null };
    const cls = pts
      ? classify(pts, met, anomalousRatio)
      : { status: "excluded" as const, exclusions: ["no_trades" as const] };
    return {
      pool: r.pool,
      ...(r.label !== undefined ? { label: r.label } : {}),
      volumeUsd: r.volumeUsd,
      rank,
      chosen: chosen?.pool === r.pool,
      status: cls.status,
      exclusions: [...cls.exclusions],
      g: met.g,
    };
  });

  const base = {
    ticker: options.ticker ?? null,
    weekendId: weekend.id,
    closeDate: weekend.closeDate,
    openDate: weekend.openDate,
    tCloseIso: weekend.tClose.toISOString(),
    tOpenIso: weekend.tOpen.toISOString(),
    long: weekend.long,
    earlyClose: weekend.earlyClose,
    observation,
    observedAtIso: observationTime(weekend, observation).toISOString(),
    candidates,
  };

  if (!chosen) {
    const notStarted = options.asOf !== undefined && options.asOf < Math.floor(weekend.tClose.getTime() / 1000);
    return {
      ...base,
      pool: null,
      poolLabel: null,
      poolVolumeUsd: 0,
      poolRank: null,
      topPool: null,
      fallbackPool: false,
      points: null,
      metrics: { m: null, g: null, r: null },
      path: null,
      status: notStarted ? "pending" : "excluded",
      exclusions: notStarted ? [] : ["no_trades"],
    };
  }

  const points = measured?.points ?? extract(chosen);
  const metrics = gapMetrics(points);
  const { status, exclusions } = classify(points, metrics, anomalousRatio);
  const rawPath = chosen.path(options.asOf);
  const cFri = okPrice(points.c_fri);
  return {
    ...base,
    pool: chosen.pool,
    poolLabel: chosen.label ?? null,
    poolVolumeUsd: measured?.ranked.volumeUsd ?? 0,
    poolRank: measured?.rank ?? null,
    topPool: top?.ranked.pool ?? null,
    fallbackPool: measured !== null && top !== null && measured !== top,
    points,
    metrics,
    path: rawPath
      ? {
          low: rawPath.low,
          lowAtIso: isoOf(rawPath.lowStart),
          high: rawPath.high,
          highAtIso: isoOf(rawPath.highStart),
          mLow: relativeChange(rawPath.low, cFri),
          mHigh: relativeChange(rawPath.high, cFri),
          tradedCandles: rawPath.tradedCandles,
        }
      : null,
    status,
    exclusions,
  };
}
