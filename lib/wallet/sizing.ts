// Position sizing against a loss limit (correction 2 of iteration 1; costs added in v3 #11). Pure and isomorphic.
//
// Question: "If I accept to lose at most $X on one weekend in this position, how many units fit, judging by the
// recorded Friday-close → Monday-open gaps?" For a basis gap g < 0 (P5 of g, or the worst recorded weekend):
//
//   before costs:  N = X / (price × |g|)                          max value = N × price = X / |g|
//   after costs:   N_c = X / (price × (c_e + c_x·(1 + g) − g))   (round trip: enter at c_e, leave at the Monday open at c_x)
//
// The loss of a round trip of N units is N·price·[(1 + c_e) − (1 + g)(1 − c_x)] = N·price·(c_e + c_x(1 + g) − g), the
// same convention as `netResult` (lib/gap/cost.ts, side buy_weekend). c_e is the median one-way cost of the size tier in
// the weekend window (Sunday 18:00-20:00 ET) and c_x the median in the Monday-open window (09:30-10:00 ET), both
// max(0, median spread / 2) with their own n (at least 3 weekends each, otherwise that tier is not used). The tier is the one of the size that fits *after* costs: each tier with
// both costs measured gives a candidate N_c, a candidate counts only if N_c × price falls in that same tier, and the
// smallest such N_c is kept. Without one, the app says that the cost at that size was not measured; it never guesses.
// The status (within / over) is judged on N_c when it exists, otherwise on N. Arithmetic on past weekends, not a
// forecast and not a recommendation: Monday can gap further than any recorded weekend, and slippage beyond the
// measured spread is not included.
import { SIZE_BUCKETS, bucketFor, bucketLabel, type SizeBucketId } from "../gap/cost";
import type { ExitCostStats, ExposurePosition, GapRiskStats } from "./exposure";

export type SizingBasis = "p5" | "worst";

/** Measured one-way costs of one size tier: entry (weekend window) and exit (Monday-open window). */
export interface SizingCostTier {
  id: SizeBucketId;
  label: string;
  entry: number | null;
  entryN: number;
  exit: number | null;
  exitN: number;
}

export interface SizingWithCost {
  /** X / (price × loss per dollar). */
  maxUnits: number;
  maxValueUsd: number;
  tier: SizeBucketId;
  tierLabel: string;
  entryCost: number;
  entryN: number;
  exitCost: number;
  exitN: number;
  /** c_e + c_x(1 + g) − g: loss per dollar of the round trip at this basis. */
  lossPerDollar: number;
  /** Round-trip cost at the size that fits: maxValueUsd × (c_e + c_x(1 + g)). */
  costUsd: number;
}

export interface SizingLine {
  basis: SizingBasis;
  /** The gap used: P5(g) or min(g). */
  g: number;
  /** Weekend of the worst gap (basis "worst"). */
  weekendId: string | null;
  /** Units that keep the basis loss within the limit before costs; null when g ≥ 0 (no cap from this basis). */
  maxUnits: number | null;
  /** `maxUnits × price` = X / |g|. */
  maxValueUsd: number | null;
  /** Loss of the position as held at this basis, before costs: amount × price × g (negative or zero). */
  heldLossUsd: number;
  /** The same cap after the round-trip cost of its size tier; null when g ≥ 0 or that cost was not measured. */
  withCost: SizingWithCost | null;
  /** Why `withCost` is null when there is a cap: the tier where the size before costs falls. */
  costMissingTier: string | null;
  /** Which cap the status is judged on. */
  capBasis: "with_cost" | "before_cost" | null;
  /** Units held above the binding cap (0 when within, or no cap). */
  unitsOver: number;
  /** `unitsOver / held` (0 when within). */
  shareOver: number;
  status: "within" | "over" | "no_loss";
}

export interface PositionSizing {
  ticker: string;
  maxLossUsd: number;
  price: number;
  held: number;
  n: number;
  smallSample: boolean;
  lines: SizingLine[];
}

/** Largest loss accepted in the input (USD). */
export const MAX_LOSS_LIMIT_USD = 1e9;

/** Parses the loss-limit input ("$1,500", "250.5"); null when not a positive amount. */
export function parseLossLimit(input: string): number | null {
  const cleaned = input.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const v = Number(cleaned);
  return Number.isFinite(v) && v > 0 && v <= MAX_LOSS_LIMIT_USD ? v : null;
}

/** A round default limit: about 1 % of the value, between $10 and $10,000 (e.g. $33,000 → $300). */
export function defaultLossLimit(totalValueUsd: number): number {
  if (!Number.isFinite(totalValueUsd) || totalValueUsd <= 0) return 100;
  const raw = totalValueUsd * 0.01;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const nice = Math.floor(raw / magnitude) * magnitude;
  return Math.min(10_000, Math.max(10, nice));
}

/** Floors a unit count to 2 decimals for display (never shows more than fits). */
export function floorUnits(units: number): number {
  return Math.floor(units * 100 + 1e-9) / 100;
}

/** Loss per dollar of a weekend round trip at gap g with one-way costs c_e (entry) and c_x (exit): c_e + c_x(1 + g) − g. */
export function roundTripLossPerDollar(g: number, entryCost: number, exitCost: number): number {
  return entryCost + exitCost * (1 + g) - g;
}

/** Weekends a tier median needs before it is used in the sizing (the same floor as MIN_WEEKENDS_FOR_MEDIAN in lib/api/cost.ts). */
export const MIN_COST_WEEKENDS = 3;

/** Size tiers with their measured entry (weekend window) and exit (Monday-open window) costs, each with n ≥ MIN_COST_WEEKENDS; [] without cost data. */
export function sizingCostTiers(costs: ExitCostStats | null | undefined): SizingCostTier[] {
  if (!costs) return [];
  return SIZE_BUCKETS.map((b) => {
    const w = costs.buckets.find((x) => x.id === b.id);
    const m = costs.mondayOpen?.buckets.find((x) => x.id === b.id);
    const measured = (c: number | null | undefined, n: number | undefined) => (c !== null && c !== undefined && Number.isFinite(c) && c >= 0 && (n ?? 0) >= MIN_COST_WEEKENDS ? c : null);
    const entry = measured(w?.median_cost, w?.n);
    const exit = measured(m?.median_cost, m?.n);
    return { id: b.id, label: b.label, entry, entryN: entry === null ? 0 : (w?.n ?? 0), exit, exitN: exit === null ? 0 : (m?.n ?? 0) };
  });
}

/**
 * Cap after the round-trip cost of its own size tier: for each tier with both costs, N_c = X / (price × (c_e + c_x(1+g) − g)),
 * kept only if N_c × price is in that tier; the smallest kept N_c. null when g ≥ 0 or no tier is consistent.
 */
export function capWithCost(g: number, price: number, maxLoss: number, tiers: readonly SizingCostTier[]): SizingWithCost | null {
  if (!(g < 0) || !(price > 0) || !(maxLoss > 0)) return null;
  let best: SizingWithCost | null = null;
  for (const t of tiers) {
    if (t.entry === null || t.exit === null) continue;
    const lossPerDollar = roundTripLossPerDollar(g, t.entry, t.exit);
    if (!(lossPerDollar > 0)) continue;
    const maxValueUsd = maxLoss / lossPerDollar;
    if (bucketFor(maxValueUsd) !== t.id) continue;
    if (best === null || maxValueUsd < best.maxValueUsd) {
      best = {
        maxUnits: maxValueUsd / price,
        maxValueUsd,
        tier: t.id,
        tierLabel: t.label,
        entryCost: t.entry,
        entryN: t.entryN,
        exitCost: t.exit,
        exitN: t.exitN,
        lossPerDollar,
        costUsd: maxValueUsd * (t.entry + t.exit * (1 + g)),
      };
    }
  }
  return best;
}

function line(basis: SizingBasis, g: number, weekendId: string | null, price: number, held: number, maxLoss: number, tiers: readonly SizingCostTier[]): SizingLine {
  const heldLossUsd = held * price * Math.min(0, g);
  if (!(g < 0)) {
    return { basis, g, weekendId, maxUnits: null, maxValueUsd: null, heldLossUsd, withCost: null, costMissingTier: null, capBasis: null, unitsOver: 0, shareOver: 0, status: "no_loss" };
  }
  const maxUnits = maxLoss / (price * -g);
  const maxValueUsd = maxLoss / -g;
  const withCost = capWithCost(g, price, maxLoss, tiers);
  const cap = withCost ? withCost.maxUnits : maxUnits;
  const unitsOver = Math.max(0, held - cap);
  const tierBefore = bucketFor(maxValueUsd);
  return {
    basis,
    g,
    weekendId,
    maxUnits,
    maxValueUsd,
    heldLossUsd,
    withCost,
    costMissingTier: withCost ? null : tierBefore ? bucketLabel(tierBefore) : null,
    capBasis: withCost ? "with_cost" : "before_cost",
    unitsOver,
    shareOver: held > 0 ? unitsOver / held : 0,
    status: unitsOver > 0 ? "over" : "within",
  };
}

/** Sizing of one position at a loss limit; null without a price, statistics or a valid limit. */
export function positionSizing(
  position: Pick<ExposurePosition, "ticker" | "amount" | "priceUsd">,
  stats: GapRiskStats | null,
  maxLossUsd: number,
  costs: ExitCostStats | null = null,
): PositionSizing | null {
  const price = position.priceUsd;
  if (!stats || price === null || !(price > 0) || !(maxLossUsd > 0) || !Number.isFinite(maxLossUsd)) return null;
  const held = position.amount;
  const tiers = sizingCostTiers(costs);
  return {
    ticker: position.ticker,
    maxLossUsd,
    price,
    held,
    n: stats.n,
    smallSample: stats.smallSample,
    lines: [line("p5", stats.p5, null, price, held, maxLossUsd, tiers), line("worst", stats.min.value, stats.min.weekendId, price, held, maxLossUsd, tiers)],
  };
}
