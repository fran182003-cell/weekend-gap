/**
 * Ticker-page helpers (A9) on hand-written 5-minute candles. The Monday candles are
 * invented (round prices), times UTC (EST: ET = UTC − 5):
 *   08:50 ET (13:50Z) 210.00 / 211 / 209 / 210.5, vol 5,000
 *   08:55 ET (13:55Z) 210.5 / 241 / 209.50 / 240.5, vol 3,000,000   ← contains the 8-K acceptance 13:57:54Z
 *   09:00 ET (14:00Z) 240.5 / 250 / 235 / 248, vol 1,000,000
 *   09:25 ET (14:25Z) 247 / 255 / 246 / 252, vol 600,000
 *   09:30 ET (14:30Z) 252 / 252 / 238 / 240, vol 900,000   ← O_mon
 */
import { describe, expect, it } from "vitest";

import type { Candle } from "@/lib/gap/points";
import { candleAt, candleBars, chartPrice, clipWindows, closeLine, histogram, largestMoveCandle, largestVolumeCandle, rangeBetween } from "@/lib/ui/ticker";

const z = (iso: string) => Date.parse(iso) / 1000;

const MONDAY: Candle[] = [
  [z("2026-11-23T13:50:00Z"), 210, 211, 209, 210.5, 5000],
  [z("2026-11-23T13:55:00Z"), 210.5, 241, 209.5, 240.5, 3000000],
  [z("2026-11-23T14:00:00Z"), 240.5, 250, 235, 248, 1000000],
  [z("2026-11-23T14:05:00Z"), 248, 248, 248, 248, 0], // empty interval (include_empty_intervals)
  [z("2026-11-23T14:25:00Z"), 247, 255, 246, 252, 600000],
  [z("2026-11-23T14:30:00Z"), 252, 252, 238, 240, 900000],
];
const T_OPEN = z("2026-11-23T14:30:00Z");

describe("candle facts (NVDAx, Monday Nov 23, 2026)", () => {
  it("finds the candle that contains the 8-K acceptance (13:57:54Z) and its move", () => {
    const c = candleAt(MONDAY, z("2026-11-23T13:57:54Z"));
    expect(c?.t).toBe(z("2026-11-23T13:55:00Z"));
    expect(c?.open).toBe(210.5);
    expect(c?.close).toBe(240.5);
    // 240.5 / 210.5 − 1 = 0.14252…
    expect(c?.move).toBeCloseTo(0.14252, 5);
    expect(candleAt(MONDAY, z("2026-11-23T15:00:00Z"))).toBeNull();
  });

  it("largest move and largest volume before the open: the 08:55 ET candle", () => {
    expect(largestMoveCandle(MONDAY, 0, T_OPEN)?.t).toBe(z("2026-11-23T13:55:00Z"));
    expect(largestVolumeCandle(MONDAY, 0, T_OPEN)?.volumeUsd).toBe(3000000);
  });

  it("range from 09:00 ET to the open uses traded candles only: 235 – 255", () => {
    const r = rangeBetween(MONDAY, z("2026-11-23T14:00:00Z"), T_OPEN);
    expect(r).toEqual({ low: 235, high: 255, volumeUsd: 1000000 + 600000, candles: 2 });
    expect(rangeBetween(MONDAY, z("2026-11-23T14:05:00Z"), z("2026-11-23T14:10:00Z"))).toBeNull();
  });
});

describe("chart series", () => {
  it("rounds prices for charts only (2 decimals from $1, 6 below)", () => {
    expect(chartPrice(240.004)).toBe(240);
    expect(chartPrice(0.123456789)).toBe(0.123457);
  });

  it("close line and bars within a time range", () => {
    expect(closeLine(MONDAY, z("2026-11-23T14:25:00Z"))).toEqual([
      { t: z("2026-11-23T14:25:00Z"), c: 252 },
      { t: T_OPEN, c: 240 },
    ]);
    expect(candleBars(MONDAY, T_OPEN, T_OPEN)).toEqual([{ t: T_OPEN, o: 252, c: 240, hl: [238, 252], v: 900000 }]);
  });

  it("clips closed windows to the chart range and drops the ones outside", () => {
    const w = [
      { id: "a", from: 0, to: 10 },
      { id: "b", from: 20, to: 40 },
      { id: "c", from: 100, to: 120 },
    ];
    expect(clipWindows(w, 5, 30)).toEqual([
      { id: "a", from: 5, to: 10 },
      { id: "b", from: 20, to: 30 },
    ]);
  });
});

describe("histogram of g", () => {
  it("1 pp bins with edges at multiples of the width; the extreme event is counted apart", () => {
    const h = histogram([{ value: -0.015 }, { value: 0 }, { value: 0.004 }, { value: 0.012 }, { value: 0.031, extreme: true }]);
    expect(h.width).toBe(0.01);
    expect(h.bins.map((b) => [b.from, b.count, b.extreme])).toEqual([
      [-0.02, 1, 0],
      [-0.01, 0, 0],
      [0, 2, 0],
      [0.01, 1, 0],
      [0.02, 0, 0],
      [0.03, 1, 1],
    ]);
  });

  it("widens the bins to keep at most maxBins (a range of 33 points)", () => {
    const h = histogram([{ value: -0.06 }, { value: 0.27, extreme: true }], 20);
    expect(h.width).toBe(0.02);
    expect(h.bins.length).toBeLessThanOrEqual(20);
    expect(h.bins.reduce((s, b) => s + b.count, 0)).toBe(2);
    expect(h.bins.at(-1)?.extreme).toBe(1);
  });

  it("is empty without values", () => {
    expect(histogram([]).bins).toEqual([]);
  });
});
