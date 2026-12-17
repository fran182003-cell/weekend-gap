// Survivorship bias of the pool filter, quantified with what the snapshot holds (v3 #11). Pure and isomorphic.
//
// Pools are candidates when their reserve is ≥ MIN_RESERVE_USD on the recording date, so a pool that was large in 2025
// and has drained since is not scanned. Its candles were never recorded, so its effect cannot be measured directly;
// these helpers give bounds from the recorded data instead:
//
//   1. Rescue cap. A pool that is not scanned can only add a weekend that is excluded today (no usable price on any
//      scanned pool) and falls on or after the day that pool was created. Their count is the most weekends it can add.
//   2. P5 band. If those weekends were added with a g inside the ticker's recorded range, P5 of g lies between P5 with
//      all of them at the recorded minimum and P5 with all of them at the recorded maximum (type-7 quantile is monotone
//      in each value). Outside the recorded range it is not bounded: that assumption is stated next to the figure.
//   3. Drop one pool. Re-measuring each ticker without one of its scanned pools (as if it had drained) shows how far
//      one pool moves P5 in this data; the largest move with n ≥ 20 left is the scale for the other channel (a pool
//      not scanned that was the top-volume pool on a weekend now measured on another one).
import { quantile } from "./stats";

/** Excluded weekends (`YYYY-MM-DD` ids) on or after the creation day of the earliest pool that is not scanned. */
export function rescuableWeekends(excludedWeekendIds: readonly string[], firstCreatedAt: string | null): number {
  if (!firstCreatedAt) return 0;
  const day = firstCreatedAt.slice(0, 10);
  return excludedWeekendIds.filter((w) => w >= day).length;
}

export interface QuantileBand {
  /** The quantile of the recorded values. */
  value: number;
  /** With every added weekend at the lowest recorded value of its group. */
  low: number;
  /** With every added weekend at the highest recorded value of its group. */
  high: number;
  n: number;
  added: number;
}

/**
 * Band of a type-7 quantile when `k` values per group are added inside each group's recorded range. One group is one
 * ticker; several groups pool their values (the aggregate). null when there is no recorded value.
 */
export function quantileBand(groups: readonly { values: readonly number[]; added: number }[], q = 0.05): QuantileBand | null {
  const all: number[] = [];
  const low: number[] = [];
  const high: number[] = [];
  let added = 0;
  for (const g of groups) {
    const finite = g.values.filter(Number.isFinite);
    if (finite.length === 0) continue;
    const k = Math.max(0, Math.floor(g.added));
    const min = Math.min(...finite);
    const max = Math.max(...finite);
    all.push(...finite);
    low.push(...finite, ...Array<number>(k).fill(min));
    high.push(...finite, ...Array<number>(k).fill(max));
    added += k;
  }
  if (all.length === 0) return null;
  return { value: quantile(all, q)!, low: quantile(low, q)!, high: quantile(high, q)!, n: all.length, added };
}

export interface DropOneRow {
  ticker: string;
  pool: string;
  createdAt: string | null;
  n: number;
  nWithout: number;
  p5: number | null;
  p5Without: number | null;
}

/** The drop with the largest |ΔP5| among those that leave at least `minN` usable weekends; null when none does. */
export function largestDropShift<T extends DropOneRow>(rows: readonly T[], minN: number): T | null {
  let best: T | null = null;
  let bestShift = -1;
  for (const r of rows) {
    if (r.nWithout < minN || r.p5 === null || r.p5Without === null) continue;
    const shift = Math.abs(r.p5Without - r.p5);
    if (shift > bestShift) {
      best = r;
      bestShift = shift;
    }
  }
  return best;
}
