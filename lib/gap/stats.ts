/**
 * Statistics over weekend observations, per ticker and aggregated.
 *
 * Pure functions, no I/O. Definitions (docs/METHODOLOGY.md):
 * - Proportions with a Wilson score interval at 95 % (z = 1.959963984540054).
 * - Percentiles by linear interpolation between order statistics (Hyndman–Fan
 *   type 7, the default of R and NumPy): h = (n − 1)·q, x[⌊h⌋] + (h − ⌊h⌋)·(x[⌊h⌋+1] − x[⌊h⌋]).
 * - Worst / best case with the weekend (and ticker) where it happened.
 * - MAE of `m` as a predictor of `g` against the zero predictor:
 *   MAE_m = mean |g − m|, MAE_0 = mean |g|, skill = 1 − MAE_m / MAE_0.
 * - Only `usable` weekends enter the numbers; `n_excluded` and the reasons are
 *   always reported. `small_sample` when n < 20.
 * - `nFallbackPool`: how many of the `n` usable weekends were measured on a
 *   fallback pool (the top-volume pool was stale; see `metrics.ts`).
 * - "Above" means strictly greater: a Monday open equal to the weekend price
 *   counts as not above.
 * - Aggregates pool the weekends of several tickers; they are flagged as not
 *   independent (the same weekend moves every stock together).
 * - Extreme events (`events.ts`, A5c): `summarizeVariants` / `aggregateVariants`
 *   return the statistics twice, `all` (every usable weekend, identical to
 *   `summarize` / `aggregate`) and `withoutExtreme` (the same minus the usable
 *   weekends flagged as extreme events), plus `setAside`, the flagged weekends
 *   that were removed. A flagged weekend is never excluded: it stays `usable`,
 *   in the history table and in `all`.
 */
import { SMALL_SAMPLE_N } from "@/lib/ui/format";
import { EXTREME_EVENTS, findExtremeEvent, type EventSource, type ExtremeEvent } from "./events";
import type { ExclusionReason, WeekendObservation } from "./metrics";

export { SMALL_SAMPLE_N };

/** Two-sided 95 % normal quantile. */
export const WILSON_Z_95 = 1.959963984540054;

export interface Proportion {
  k: number;
  n: number;
  /** k / n */
  p: number;
  /** Wilson lower bound. */
  lo: number;
  /** Wilson upper bound. */
  hi: number;
}

/** Wilson score interval for k successes in n trials; `null` when n = 0. */
export function wilson(k: number, n: number, z: number = WILSON_Z_95): Proportion | null {
  if (!Number.isInteger(k) || !Number.isInteger(n) || n < 0 || k < 0 || k > n) {
    throw new RangeError(`wilson: invalid k=${k}, n=${n}`);
  }
  if (n === 0) return null;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  // At k = 0 and k = n the bound is exactly 0 or 1; set it to avoid floating-point noise.
  const lo = k === 0 ? 0 : Math.max(0, center - half);
  const hi = k === n ? 1 : Math.min(1, center + half);
  return { k, n, p, lo, hi };
}

/** Type-7 quantile of already sorted (ascending) values; `null` if empty. */
export function quantileSorted(sorted: readonly number[], q: number): number | null {
  if (!(q >= 0 && q <= 1)) throw new RangeError(`quantile: q must be in [0, 1], got ${q}`);
  const n = sorted.length;
  if (n === 0) return null;
  const h = (n - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, n - 1);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

/** Type-7 quantile of unsorted values; `null` if empty. */
export function quantile(values: readonly number[], q: number): number | null {
  return quantileSorted([...values].sort((a, b) => a - b), q);
}

export interface Extreme {
  value: number;
  weekendId: string;
  ticker: string | null;
}

export interface Distribution {
  n: number;
  mean: number;
  p5: number;
  p50: number;
  p95: number;
  /** Worst (lowest) value and when it happened. */
  min: Extreme;
  /** Best (highest) value and when it happened. */
  max: Extreme;
}

export interface Sample {
  value: number;
  weekendId: string;
  ticker: string | null;
}

/** Mean, P5/P50/P95 and extremes; `null` when empty. Ties in the extremes keep the earliest weekend. */
export function distribution(samples: readonly Sample[]): Distribution | null {
  if (samples.length === 0) return null;
  const sorted = samples.map((s) => s.value).sort((a, b) => a - b);
  const key = (s: Sample) => `${s.weekendId}\u0000${s.ticker ?? ""}`;
  const byTime = [...samples].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  let min = byTime[0];
  let max = byTime[0];
  let sum = 0;
  for (const s of byTime) {
    sum += s.value;
    if (s.value < min.value) min = s;
    if (s.value > max.value) max = s;
  }
  const pick = (s: Sample): Extreme => ({ value: s.value, weekendId: s.weekendId, ticker: s.ticker });
  return {
    n: samples.length,
    mean: sum / samples.length,
    p5: quantileSorted(sorted, 0.05) as number,
    p50: quantileSorted(sorted, 0.5) as number,
    p95: quantileSorted(sorted, 0.95) as number,
    min: pick(min),
    max: pick(max),
  };
}

export interface MaeComparison {
  n: number;
  /** mean |g − m|: the weekend move as the forecast of the Monday gap. */
  maeWeekendMove: number;
  /** mean |g|: "Monday opens at the Friday close" as the forecast. */
  maeZero: number;
  /** 1 − maeWeekendMove / maeZero (> 0: the weekend price beats the Friday close); `null` if maeZero = 0. */
  skill: number | null;
}

/** MAE of `m` as a predictor of `g` against the zero predictor; `null` when empty. */
export function maeComparison(pairs: readonly { m: number; g: number }[]): MaeComparison | null {
  if (pairs.length === 0) return null;
  let model = 0;
  let zero = 0;
  for (const { m, g } of pairs) {
    model += Math.abs(g - m);
    zero += Math.abs(g);
  }
  const maeWeekendMove = model / pairs.length;
  const maeZero = zero / pairs.length;
  return { n: pairs.length, maeWeekendMove, maeZero, skill: maeZero === 0 ? null : 1 - maeWeekendMove / maeZero };
}

export interface GapStats {
  /** Usable weekends (the `n` of every number below). */
  n: number;
  nExcluded: number;
  /** Weekends still in progress (Live); not counted in `n` nor in `nExcluded`. */
  nPending: number;
  /** Excluded weekends per reason (a weekend with two reasons counts in both). */
  excludedByReason: Partial<Record<ExclusionReason, number>>;
  /** Excluded weekend ids, oldest first (for the history table). */
  excludedWeekends: { weekendId: string; ticker: string | null; reasons: ExclusionReason[] }[];
  /** Usable weekends (counted in `n`) measured on a fallback pool. */
  nFallbackPool: number;
  /** Those weekends, oldest first: measured pool and the stale top pool it replaced. */
  fallbackWeekends: { weekendId: string; ticker: string | null; pool: string | null; topPool: string | null }[];
  smallSample: boolean;
  /** Weekend move `m`. */
  m: Distribution | null;
  /** Monday gap `g`. */
  g: Distribution | null;
  /** Weekend-to-Monday result `r`. */
  r: Distribution | null;
  /** Monday open above the weekend price (`r > 0`). */
  mondayAboveWeekend: Proportion | null;
  /** Monday open above the Friday close (`g > 0`). */
  mondayAboveFriday: Proportion | null;
  mae: MaeComparison | null;
}

interface UsableRow {
  weekendId: string;
  ticker: string | null;
  m: number;
  g: number;
  r: number;
}

/** Usable with all three metrics: the weekends that enter `n`. */
function isUsableRow(o: WeekendObservation): boolean {
  const { m, g, r } = o.metrics;
  return o.status === "usable" && m !== null && g !== null && r !== null;
}

function usableRows(observations: readonly WeekendObservation[]): UsableRow[] {
  const rows: UsableRow[] = [];
  for (const o of observations) {
    const { m, g, r } = o.metrics;
    if (isUsableRow(o) && m !== null && g !== null && r !== null) {
      rows.push({ weekendId: o.weekendId, ticker: o.ticker, m, g, r });
    }
  }
  return rows;
}

/** Statistics of a set of weekend observations (one ticker, or several for an aggregate). */
export function summarize(observations: readonly WeekendObservation[]): GapStats {
  const rows = usableRows(observations);
  const excluded = observations
    .filter((o) => o.status === "excluded")
    .sort((a, b) => (a.weekendId < b.weekendId ? -1 : a.weekendId > b.weekendId ? 1 : 0));
  const excludedByReason: Partial<Record<ExclusionReason, number>> = {};
  for (const o of excluded) {
    for (const reason of o.exclusions) excludedByReason[reason] = (excludedByReason[reason] ?? 0) + 1;
  }
  const samples = (key: "m" | "g" | "r"): Sample[] =>
    rows.map((row) => ({ value: row[key], weekendId: row.weekendId, ticker: row.ticker }));
  const n = rows.length;
  const fallback = observations
    .filter((o) => o.fallbackPool && isUsableRow(o))
    .sort((a, b) => (a.weekendId < b.weekendId ? -1 : a.weekendId > b.weekendId ? 1 : 0));
  return {
    n,
    nExcluded: excluded.length,
    nPending: observations.filter((o) => o.status === "pending").length,
    excludedByReason,
    excludedWeekends: excluded.map((o) => ({ weekendId: o.weekendId, ticker: o.ticker, reasons: [...o.exclusions] })),
    nFallbackPool: fallback.length,
    fallbackWeekends: fallback.map((o) => ({ weekendId: o.weekendId, ticker: o.ticker, pool: o.pool, topPool: o.topPool })),
    smallSample: n < SMALL_SAMPLE_N,
    m: distribution(samples("m")),
    g: distribution(samples("g")),
    r: distribution(samples("r")),
    mondayAboveWeekend: wilson(rows.filter((row) => row.r > 0).length, n),
    mondayAboveFriday: wilson(rows.filter((row) => row.g > 0).length, n),
    mae: maeComparison(rows),
  };
}

export interface AggregateGapStats extends GapStats {
  /** Tickers with at least one usable weekend. */
  tickers: string[];
  /** Always `false`: weekends of different tickers share the same market news. */
  independent: false;
  note: string;
}

export const AGGREGATE_NOTE =
  "Pooled across tickers. Weekends of different tickers are not independent (they share the same news), so the interval is optimistic.";

/** Pooled statistics across tickers; each observation keeps its ticker for the extremes. */
export function aggregate(byTicker: Readonly<Record<string, readonly WeekendObservation[]>>): AggregateGapStats {
  const all: WeekendObservation[] = [];
  const tickers: string[] = [];
  for (const ticker of Object.keys(byTicker).sort()) {
    const list = byTicker[ticker].map((o) => (o.ticker === ticker ? o : { ...o, ticker }));
    if (list.some((o) => o.status === "usable")) tickers.push(ticker);
    all.push(...list);
  }
  return { ...summarize(all), tickers, independent: false, note: AGGREGATE_NOTE };
}

/** A usable weekend flagged as an extreme event, with its numbers (set aside in `withoutExtreme`). */
export interface ExtremeEventMark {
  eventId: string;
  ticker: string;
  weekendId: string;
  label: string;
  sources: readonly EventSource[];
  verifiedAt: string;
  m: number;
  g: number;
  r: number;
}

/**
 * The same statistics with and without the flagged extreme events.
 * Invariants: `all.n − withoutExtreme.n === setAside.length`; exclusions,
 * pending weekends and their counts are the same in both variants.
 */
export interface GapStatsVariants<S extends GapStats = GapStats> {
  /** Every usable weekend (identical to `summarize` / `aggregate`). */
  all: S;
  /** Every usable weekend except those in `setAside`. */
  withoutExtreme: S;
  /** Usable weekends flagged as extreme events, oldest first (then by ticker). */
  setAside: ExtremeEventMark[];
}

export interface VariantOptions {
  /** Extreme-event list (default `EXTREME_EVENTS`). */
  events?: readonly ExtremeEvent[];
}

export interface SummarizeVariantOptions extends VariantOptions {
  /** Ticker for observations whose `ticker` is `null` (one-ticker lists). */
  ticker?: string | null;
}

/** Oldest weekend first, then ticker. */
function sortMarks(marks: ExtremeEventMark[]): ExtremeEventMark[] {
  const key = (e: ExtremeEventMark) => `${e.weekendId}\u0000${e.ticker}`;
  return marks.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** Splits the observations into "not set aside" and the set-aside marks. */
function splitExtreme(
  observations: readonly WeekendObservation[],
  events: readonly ExtremeEvent[],
  fallbackTicker: string | null,
): { kept: WeekendObservation[]; setAside: ExtremeEventMark[] } {
  const kept: WeekendObservation[] = [];
  const setAside: ExtremeEventMark[] = [];
  for (const o of observations) {
    const ticker = o.ticker ?? fallbackTicker;
    const event = isUsableRow(o) ? findExtremeEvent(ticker, o.weekendId, events) : null;
    const { m, g, r } = o.metrics;
    if (event === null || m === null || g === null || r === null) {
      kept.push(o);
      continue;
    }
    setAside.push({
      eventId: event.id,
      ticker: event.ticker,
      weekendId: o.weekendId,
      label: event.label,
      sources: event.sources.map((s) => ({ ...s })),
      verifiedAt: event.verifiedAt,
      m,
      g,
      r,
    });
  }
  return { kept, setAside: sortMarks(setAside) };
}

/**
 * Statistics of one ticker (or any list) with and without the flagged extreme
 * events. Only `usable` weekends can be set aside; a flagged weekend that is
 * excluded or pending is already outside `n` and is not listed.
 */
export function summarizeVariants(
  observations: readonly WeekendObservation[],
  options: SummarizeVariantOptions = {},
): GapStatsVariants {
  const { kept, setAside } = splitExtreme(observations, options.events ?? EXTREME_EVENTS, options.ticker ?? null);
  return { all: summarize(observations), withoutExtreme: summarize(kept), setAside };
}

/** Pooled statistics across tickers with and without the flagged extreme events. */
export function aggregateVariants(
  byTicker: Readonly<Record<string, readonly WeekendObservation[]>>,
  options: VariantOptions = {},
): GapStatsVariants<AggregateGapStats> {
  const events = options.events ?? EXTREME_EVENTS;
  const kept: Record<string, WeekendObservation[]> = {};
  const setAside: ExtremeEventMark[] = [];
  for (const ticker of Object.keys(byTicker)) {
    // Label with the map key first, as `aggregate` does, so the match uses the same ticker.
    const list = byTicker[ticker].map((o) => (o.ticker === ticker ? o : { ...o, ticker }));
    const split = splitExtreme(list, events, ticker);
    kept[ticker] = split.kept;
    setAside.push(...split.setAside);
  }
  return { all: aggregate(byTicker), withoutExtreme: aggregate(kept), setAside: sortMarks(setAside) };
}
