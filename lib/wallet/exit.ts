// Exit now or hold (B4): two sides of one position, side by side and in dollars. Pure and isomorphic.
//
//   Exit now: what the weekend market has charged for trades of this size: V × max(0, median spread / 2), the median
//             over the recorded weekends (Sunday 18:00-20:00 ET window of the measured pool, lib/gap/cost.ts).
//   Hold:     the historical Monday gap in dollars: V × P5(g), V × P50(g), V × min(g) (same figures as the risk block).
//
// It compares two measurements of the past. It is not a forecast, takes no side and gives no advice: it does not
// include the Monday-open cost of leaving later, taxes or the price at which anything would execute now.
import { SMALL_SAMPLE_N } from "../ui/format";
import { bucketFor, bucketLabel, type SizeBucketId } from "../gap/cost";
import type { ExitCostBucket, ExposurePosition, PositionGapRisk, TickerRisk } from "./exposure";
import { positionGapRisk } from "./exposure";

export const NO_TRADES_AT_SIZE = "not enough weekend trades at this size";


export type ExitSideStatus =
  /** A measured median with n weekends. */
  | "ok"
  /** The median spread is at or below 0: the cost is below what the trades can resolve. */
  | "below_resolution"
  /** No weekend had enough trades of this size (or the ticker has no recorded trade windows). */
  | "no_data";

export interface ExitSide {
  status: ExitSideStatus;
  bucket: SizeBucketId | null;
  bucketLabel: string | null;
  /** Weekends behind the median (0 without data). */
  n: number;
  /** Weekends measured but with too few trades of this size. */
  insufficient: number;
  weekendsRecorded: number;
  /** Median one-way cost (fraction) and its dollar amount on the position value; null without data. */
  cost: number | null;
  costUsd: number | null;
  medianSpread: number | null;
  smallSample: boolean;
  /** The bucket data behind the figure (for Verify). */
  source: ExitCostBucket | null;
}

export interface ExitOrHold {
  ticker: string;
  valueUsd: number;
  exit: ExitSide;
  hold: PositionGapRisk | null;
}

/** Both sides of one position; null when the position has no value or the ticker has no statistics at all. */
export function exitOrHold(position: Pick<ExposurePosition, "ticker" | "valueUsd">, risk: TickerRisk | undefined): ExitOrHold | null {
  const v = position.valueUsd;
  if (v === null || !Number.isFinite(v) || v <= 0 || !risk) return null;
  const hold = positionGapRisk(v, risk.all);
  if (!hold && !risk.exitCost) return null;
  return { ticker: position.ticker, valueUsd: v, exit: exitSide(v, risk), hold };
}

function exitSide(valueUsd: number, risk: TickerRisk): ExitSide {
  const id = bucketFor(valueUsd);
  const ec = risk.exitCost ?? null;
  const b = id && ec ? (ec.buckets.find((x) => x.id === id) ?? null) : null;
  const base = { bucket: id, bucketLabel: id ? bucketLabel(id) : null, weekendsRecorded: ec?.weekendsRecorded ?? 0 };
  if (!b || b.n === 0 || b.median_cost === null || b.median_spread === null) {
    return { ...base, status: "no_data", n: 0, insufficient: b?.insufficient ?? 0, cost: null, costUsd: null, medianSpread: null, smallSample: false, source: b };
  }
  const resolved = b.median_spread > 0 && b.median_cost > 0;
  return {
    ...base,
    status: resolved ? "ok" : "below_resolution",
    n: b.n,
    insufficient: b.insufficient,
    cost: b.median_cost,
    costUsd: valueUsd * b.median_cost,
    medianSpread: b.median_spread,
    smallSample: b.n < SMALL_SAMPLE_N,
    source: b,
  };
}
