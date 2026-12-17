/**
 * Weekend price points (C_fri, P_obs, O_mon) from 5-minute onchain candles.
 *
 * Pure functions, no I/O. Definitions (docs/METHODOLOGY.md,
 * docs/METHODOLOGY.md):
 *
 * - Candles are GeckoTerminal `ohlcv_list` rows `[start_unix_s, o, h, l, c, volume_usd]`
 *   of 5-minute candles (`aggregate=5`), in any order, possibly with duplicates
 *   across pages and with or without `include_empty_intervals`.
 * - Reference candle of each point:
 *   - `C_fri`: the candle that starts at `t_close − 5 min`;
 *   - `P_obs`: the candle that contains the observation time (Sat 12:00,
 *     Sun 12:00 or Sun 19:00 ET);
 *   - `O_mon`: the candle that starts at `t_open`.
 * - Price of a point = close of the last candle with volume > 0 that starts at
 *   or before the reference candle. With `include_empty_intervals=true` this is
 *   exactly the close of the reference candle (empty candles carry the last
 *   close); without it, it is the same number. Nothing is interpolated.
 * - Staleness: age = minutes between the start of that last traded candle and
 *   the start of the reference candle. A point is stale when there is no traded
 *   candle at or before the reference, or when age > limit (10 min for C_fri
 *   and O_mon, 60 min for P_obs).
 * - Coverage: when the caller gives `dataUntil` (the series is known to be
 *   complete up to that instant), a point whose reference candle ends after it
 *   is `no_coverage` even if the last known trade looks old: a truncated fetch
 *   must never be read as "no trades" (and so never trigger the fallback pool
 *   rule of `metrics.ts`). Without `dataUntil`, the series is assumed complete
 *   up to its newest candle and staleness is checked first.
 * - Pool ranking: for each weekend, pools by the USD volume of their candles
 *   starting in `[t_close − 5 min, t_open]` (ties: pool id ascending).
 *   `selectPool` returns the top one. Which pool is finally measured (top pool
 *   or fallback pool) is decided in `metrics.ts` → `measureWeekend`.
 */
import {
  DEFAULT_OBSERVATION_POINT,
  observationTime,
  type MarketWeekend,
  type ObservationPoint,
} from "./calendar";

/** GeckoTerminal OHLCV row: `[start (unix s), open, high, low, close, volume (USD)]`. */
export type Candle = readonly [number, number, number, number, number, number];

export const CANDLE_SECONDS = 300;

export type PointKind = "c_fri" | "p_obs" | "o_mon";

/** Maximum age (minutes) of the last trade at each point before the weekend is excluded. */
export interface StalenessLimits {
  c_fri: number;
  p_obs: number;
  o_mon: number;
}

export const STALENESS_LIMITS_MIN: Readonly<StalenessLimits> = Object.freeze({ c_fri: 10, p_obs: 60, o_mon: 10 });

/**
 * - `ok`: priced by a trade within the staleness limit;
 * - `stale`: no trade at or before the reference candle, or the last one is too old;
 * - `no_coverage`: the candle series ends before the reference candle closes, so
 *   a later trade could exist (truncated fetch); never priced;
 * - `pending`: the reference candle has not closed yet at `asOf` (Live mode).
 */
export type PointStatus = "ok" | "stale" | "no_coverage" | "pending";

export interface PricePoint {
  kind: PointKind;
  /** Start of the reference candle (unix s). */
  refStart: number;
  /** Start of the reference candle, ISO UTC. */
  refStartIso: string;
  /** Close of the last traded candle at or before the reference (USD), when status is `ok`. */
  price: number | null;
  /** Start (unix s) of the last traded candle at or before the reference, if any. */
  lastTradeStart: number | null;
  /** Minutes from `lastTradeStart` to `refStart`, if a traded candle exists. */
  ageMin: number | null;
  limitMin: number;
  status: PointStatus;
}

export interface ExtractOptions {
  observation?: ObservationPoint;
  limits?: Partial<StalenessLimits>;
  /**
   * Instant (unix s) up to which the candle series is known to be complete,
   * e.g. the `before_timestamp` of the last request. Defaults to the end of the
   * newest candle in the series (or to `asOf` when given).
   */
  dataUntil?: number;
  /** "Now" (unix s) in Live mode: points whose candle closes after it are `pending`. */
  asOf?: number;
}

export interface WeekendPoints {
  c_fri: PricePoint;
  p_obs: PricePoint;
  o_mon: PricePoint;
}

const toSec = (d: Date) => Math.floor(d.getTime() / 1000);
const iso = (sec: number) => new Date(sec * 1000).toISOString();

function isValidCandle(c: Candle): boolean {
  return (
    c.length >= 6 &&
    Number.isFinite(c[0]) &&
    Number.isFinite(c[4]) &&
    Number.isFinite(c[5]) &&
    c[0] % CANDLE_SECONDS === 0
  );
}

/**
 * Sorted (oldest first), de-duplicated candles. Rows that are not finite or not
 * aligned to a 5-minute boundary are dropped. On duplicate starts the row with
 * more volume wins.
 */
export function normalizeCandles(candles: readonly Candle[]): Candle[] {
  const byStart = new Map<number, Candle>();
  for (const c of candles) {
    if (!isValidCandle(c)) continue;
    const prev = byStart.get(c[0]);
    if (!prev || c[5] > prev[5]) byStart.set(c[0], c);
  }
  return [...byStart.values()].sort((a, b) => a[0] - b[0]);
}

/** Start of the 5-minute candle containing an instant (unix s). */
export function candleStartContaining(sec: number): number {
  return sec - (((sec % CANDLE_SECONDS) + CANDLE_SECONDS) % CANDLE_SECONDS);
}

/** Reference candle starts (unix s) of the three points of a weekend. */
export function referenceStarts(
  weekend: MarketWeekend,
  observation: ObservationPoint = DEFAULT_OBSERVATION_POINT,
): Record<PointKind, number> {
  return {
    c_fri: toSec(weekend.tClose) - CANDLE_SECONDS,
    p_obs: candleStartContaining(toSec(observationTime(weekend, observation))),
    o_mon: toSec(weekend.tOpen),
  };
}

/** Last candle with volume > 0 starting at or before `atOrBefore` (unix s). Expects normalized candles. */
export function lastTradedCandle(sorted: readonly Candle[], atOrBefore: number): Candle | null {
  for (let i = sorted.length - 1; i >= 0; i--) {
    const c = sorted[i];
    if (c[0] <= atOrBefore && c[5] > 0) return c;
  }
  return null;
}

function defaultDataUntil(sorted: readonly Candle[], asOf: number | undefined): number {
  if (asOf !== undefined) return asOf;
  const newest = sorted[sorted.length - 1];
  return newest ? newest[0] + CANDLE_SECONDS : Number.NEGATIVE_INFINITY;
}

/**
 * One point, from normalized candles. `coverageAsserted`: `dataUntil` comes
 * from the caller (not inferred), so a reference candle ending after it is
 * `no_coverage` before staleness is even checked.
 */
export function pricePoint(
  sorted: readonly Candle[],
  kind: PointKind,
  refStart: number,
  limitMin: number,
  dataUntil: number,
  asOf?: number,
  coverageAsserted = false,
): PricePoint {
  const base = { kind, refStart, refStartIso: iso(refStart), limitMin };
  const refEnd = refStart + CANDLE_SECONDS;
  if (asOf !== undefined && asOf < refEnd) {
    return { ...base, price: null, lastTradeStart: null, ageMin: null, status: "pending" };
  }
  const last = lastTradedCandle(sorted, refStart);
  const ageMin = last ? (refStart - last[0]) / 60 : null;
  const lastTradeStart = last ? last[0] : null;
  if (coverageAsserted && dataUntil < refEnd) {
    return { ...base, price: null, lastTradeStart, ageMin, status: "no_coverage" };
  }
  if (!last || ageMin === null || ageMin > limitMin) {
    return { ...base, price: null, lastTradeStart, ageMin, status: "stale" };
  }
  if (dataUntil < refEnd) {
    return { ...base, price: null, lastTradeStart, ageMin, status: "no_coverage" };
  }
  return { ...base, price: last[4], lastTradeStart, ageMin, status: "ok" };
}

/** `C_fri`, `P_obs` and `O_mon` of one pool for one weekend. */
export function extractPoints(
  weekend: MarketWeekend,
  candles: readonly Candle[],
  options: ExtractOptions = {},
): WeekendPoints {
  const sorted = normalizeCandles(candles);
  const limits = { ...STALENESS_LIMITS_MIN, ...options.limits };
  const refs = referenceStarts(weekend, options.observation);
  const until = options.dataUntil ?? defaultDataUntil(sorted, options.asOf);
  const asserted = options.dataUntil !== undefined;
  return {
    c_fri: pricePoint(sorted, "c_fri", refs.c_fri, limits.c_fri, until, options.asOf, asserted),
    p_obs: pricePoint(sorted, "p_obs", refs.p_obs, limits.p_obs, until, options.asOf, asserted),
    o_mon: pricePoint(sorted, "o_mon", refs.o_mon, limits.o_mon, until, options.asOf, asserted),
  };
}

// ---------------------------------------------------------------------------
// Pool selection
// ---------------------------------------------------------------------------

/** Candles of one pool for one weekend window. */
export interface PoolSeries {
  /** Pool address (GeckoTerminal id without the network prefix). */
  pool: string;
  /** Optional display label, e.g. "Raydium CLMM TSLAx/USDC". */
  label?: string;
  candles: readonly Candle[];
  /** See `ExtractOptions.dataUntil`. */
  dataUntil?: number;
}

/** Candle starts counted for pool volume: `[t_close − 5 min, t_open]`, both inclusive. */
export function volumeWindow(weekend: MarketWeekend): { from: number; to: number } {
  return { from: toSec(weekend.tClose) - CANDLE_SECONDS, to: toSec(weekend.tOpen) };
}

/** USD volume of the candles starting inside `volumeWindow(weekend)`. */
export function windowVolumeUsd(weekend: MarketWeekend, candles: readonly Candle[]): number {
  const { from, to } = volumeWindow(weekend);
  let sum = 0;
  for (const c of normalizeCandles(candles)) {
    if (c[0] >= from && c[0] <= to && c[5] > 0) sum += c[5];
  }
  return sum;
}

export interface RankedPool {
  pool: string;
  label?: string;
  volumeUsd: number;
}

/** Pools by weekend volume, highest first (ties: pool id ascending). */
export function rankPools(weekend: MarketWeekend, pools: readonly PoolSeries[]): RankedPool[] {
  return pools
    .map((p) => ({
      pool: p.pool,
      ...(p.label !== undefined ? { label: p.label } : {}),
      volumeUsd: windowVolumeUsd(weekend, p.candles),
    }))
    .sort((a, b) => b.volumeUsd - a.volumeUsd || (a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : 0));
}

/**
 * The pool with the most weekend volume (the "top pool"), or `null` when no
 * pool traded in the window. `measureWeekend` may measure a fallback pool
 * instead when this one is stale (see `metrics.ts`).
 */
export function selectPool(weekend: MarketWeekend, pools: readonly PoolSeries[]): PoolSeries | null {
  const top = rankPools(weekend, pools)[0];
  if (!top || top.volumeUsd <= 0) return null;
  return pools.find((p) => p.pool === top.pool) ?? null;
}

// ---------------------------------------------------------------------------
// Weekend path (closed window only)
// ---------------------------------------------------------------------------

export interface WeekendPath {
  /** Lowest traded low among candles starting in `[t_close, t_open)` (ties: earliest candle). */
  low: number;
  lowStart: number;
  /** Highest traded high among candles starting in `[t_close, t_open)` (ties: earliest candle). */
  high: number;
  highStart: number;
  /** Candles with volume > 0 in `[t_close, t_open)`. */
  tradedCandles: number;
  /** Last traded close at or before `asOf` (Live) or before `t_open`. */
  last: { price: number; start: number } | null;
}

/** Range of traded candles while the market is closed. `null` if nothing traded. */
export function weekendPath(weekend: MarketWeekend, candles: readonly Candle[], asOf?: number): WeekendPath | null {
  const from = toSec(weekend.tClose);
  const to = Math.min(toSec(weekend.tOpen), asOf !== undefined ? asOf - CANDLE_SECONDS + 1 : Number.POSITIVE_INFINITY);
  let path: WeekendPath | null = null;
  for (const c of normalizeCandles(candles)) {
    if (c[0] < from || c[0] >= to || c[5] <= 0) continue;
    if (!path) {
      path = { low: c[3], lowStart: c[0], high: c[2], highStart: c[0], tradedCandles: 0, last: null };
    }
    path.tradedCandles += 1;
    if (c[3] < path.low) {
      path.low = c[3];
      path.lowStart = c[0];
    }
    if (c[2] > path.high) {
      path.high = c[2];
      path.highStart = c[0];
    }
    path.last = { price: c[4], start: c[0] };
  }
  return path;
}
