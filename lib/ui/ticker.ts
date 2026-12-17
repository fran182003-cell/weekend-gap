// Pure helpers for the ticker page (A9). The server page uses them to turn the ~1 MB ticker response into the few
// kilobytes each chart needs (the browser never receives the raw candle pages), and to derive the plain facts shown
// next to the 5-minute chart. Every number comes from the recorded candles; nothing is interpolated.
import type { Candle } from "../gap/points";

/** One point of a price line: candle start (unix s) and close (USD). */
export interface LinePoint {
  t: number;
  c: number;
}

/** One 5-minute candle for the zoomed chart, with its range as a [low, high] pair for a floating bar. */
export interface BarPoint {
  t: number;
  o: number;
  c: number;
  hl: [number, number];
  v: number;
}

/** Prices for charts: 2 decimals from $1 (≈ 1 bp at $100), 6 below. Calculations never use these. */
export function chartPrice(p: number): number {
  const f = Math.abs(p) >= 1 ? 100 : 1_000_000;
  return Math.round(p * f) / f;
}

function inRange(t: number, from?: number, to?: number): boolean {
  return (from === undefined || t >= from) && (to === undefined || t <= to);
}

/** Close line of a candle list (oldest first), optionally within [from, to] (unix s). */
export function closeLine(candles: readonly Candle[], from?: number, to?: number): LinePoint[] {
  const out: LinePoint[] = [];
  for (const k of candles) if (inRange(k[0], from, to)) out.push({ t: k[0], c: chartPrice(k[4]) });
  return out;
}

/** Candles as floating range bars within [from, to] (unix s). */
export function candleBars(candles: readonly Candle[], from: number, to: number): BarPoint[] {
  const out: BarPoint[] = [];
  for (const k of candles) {
    if (!inRange(k[0], from, to)) continue;
    out.push({ t: k[0], o: chartPrice(k[1]), c: chartPrice(k[4]), hl: [chartPrice(k[3]), chartPrice(k[2])], v: Math.round(k[5]) });
  }
  return out;
}

/** A recorded candle with its derived move. */
export interface CandleFact {
  /** Start (unix s); the candle covers [t, t + seconds). */
  t: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
  /** close / open − 1 */
  move: number;
}

function fact(k: Candle): CandleFact {
  return { t: k[0], open: k[1], high: k[2], low: k[3], close: k[4], volumeUsd: k[5], move: k[4] / k[1] - 1 };
}

const traded = (k: Candle) => k[5] > 0 && k[1] > 0;

/** The candle whose [start, start + seconds) contains `at` (unix s), if recorded. */
export function candleAt(candles: readonly Candle[], at: number, seconds = 300): CandleFact | null {
  const k = candles.find((c) => c[0] <= at && at < c[0] + seconds);
  return k ? fact(k) : null;
}

/** Traded candle with the largest |close / open − 1| starting in [from, to] (ties: the earliest). */
export function largestMoveCandle(candles: readonly Candle[], from: number, to: number): CandleFact | null {
  let best: Candle | null = null;
  for (const k of candles) {
    if (!traded(k) || !inRange(k[0], from, to)) continue;
    if (best === null || Math.abs(k[4] / k[1] - 1) > Math.abs(best[4] / best[1] - 1)) best = k;
  }
  return best ? fact(best) : null;
}

/** Traded candle with the most USD volume starting in [from, to] (ties: the earliest). */
export function largestVolumeCandle(candles: readonly Candle[], from: number, to: number): CandleFact | null {
  let best: Candle | null = null;
  for (const k of candles) {
    if (!traded(k) || !inRange(k[0], from, to)) continue;
    if (best === null || k[5] > best[5]) best = k;
  }
  return best ? fact(best) : null;
}

/** Low, high and USD volume of the traded candles starting in [from, to); null when none traded. */
export function rangeBetween(candles: readonly Candle[], from: number, to: number): { low: number; high: number; volumeUsd: number; candles: number } | null {
  let low = Infinity;
  let high = -Infinity;
  let volumeUsd = 0;
  let n = 0;
  for (const k of candles) {
    if (!traded(k) || k[0] < from || k[0] >= to) continue;
    low = Math.min(low, k[3]);
    high = Math.max(high, k[2]);
    volumeUsd += k[5];
    n++;
  }
  return n === 0 ? null : { low, high, volumeUsd, candles: n };
}

export interface HistogramBin {
  /** Lower edge (fraction, inclusive). */
  from: number;
  /** Upper edge (fraction, exclusive; the last bin includes it). */
  to: number;
  count: number;
  /** Of `count`, how many are flagged extreme events. */
  extreme: number;
}

/**
 * Fixed-width histogram of fractions. Width 1 pp, widened in 0.5 pp steps so there are at most `maxBins` bins;
 * edges are multiples of the width, so a value of exactly 0 starts the bin [0, w).
 */
export function histogram(values: readonly { value: number; extreme?: boolean }[], maxBins = 40): { width: number; bins: HistogramBin[] } {
  if (values.length === 0) return { width: 0.01, bins: [] };
  const min = Math.min(...values.map((v) => v.value));
  const max = Math.max(...values.map((v) => v.value));
  let width = 0.01;
  while ((Math.floor(max / width) - Math.floor(min / width) + 1) > maxBins) width += 0.005;
  const first = Math.floor(min / width + 1e-9);
  const last = Math.floor(max / width + 1e-9);
  const bins: HistogramBin[] = [];
  for (let i = first; i <= last; i++) bins.push({ from: round(i * width), to: round((i + 1) * width), count: 0, extreme: 0 });
  for (const v of values) {
    const idx = Math.min(bins.length - 1, Math.max(0, Math.floor(v.value / width + 1e-9) - first));
    bins[idx].count++;
    if (v.extreme) bins[idx].extreme++;
  }
  return { width: round(width), bins };
}

function round(x: number): number {
  return Math.round(x * 1e9) / 1e9;
}

/** Closed-market windows (Friday close → Monday open) overlapping [from, to] (unix s), clipped to it. */
export function clipWindows(windows: readonly { id: string; from: number; to: number }[], from: number, to: number): { id: string; from: number; to: number }[] {
  return windows
    .filter((w) => w.to > from && w.from < to)
    .map((w) => ({ id: w.id, from: Math.max(w.from, from), to: Math.min(w.to, to) }));
}
