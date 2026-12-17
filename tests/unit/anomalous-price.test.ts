/**
 * Anomalous-price rule (A5b): a weekend is excluded as `anomalous_price` when the
 * highest of its `ok` prices (C_fri, P_obs, O_mon) is more than 2 times the lowest.
 *
 * Synthetic cases use the DST weekend of 2026-03-07 with round prices (hand
 * calculations next to each case).
 */
import { describe, expect, it } from "vitest";
import { weekendFor } from "@/lib/gap/calendar";
import {
  ANOMALOUS_PRICE_RATIO,
  EXCLUSION_LABELS,
  isAnomalousPrice,
  measureWeekend,
} from "@/lib/gap/metrics";
import { extractPoints, type Candle } from "@/lib/gap/points";
import { c, sec } from "./gap-fixtures";

const DST = weekendFor("2026-03-07");

/** Three fresh points: C_fri, P_obs, O_mon. */
const week = (cFri: number, pObs: number, oMon: number): Candle[] => [
  c("2026-03-06T20:55:00Z", cFri, 1000),
  c("2026-03-08T22:30:00Z", pObs, 100),
  c("2026-03-09T13:30:00Z", oMon, 2000),
];

const measure = (cFri: number, pObs: number, oMon: number, ratio?: number) =>
  measureWeekend(DST, [{ pool: "P", candles: week(cFri, pObs, oMon) }], {
    ...(ratio !== undefined ? { anomalousPriceRatio: ratio } : {}),
  });

describe("anomalous price (synthetic)", () => {
  it("has a fixed bound of 2 and an English label", () => {
    expect(ANOMALOUS_PRICE_RATIO).toBe(2);
    expect(EXCLUSION_LABELS.anomalous_price).toMatch(/2× apart/);
  });

  it("exactly 2× is kept (strict), just over 2× is excluded", () => {
    expect(measure(100, 200, 150).status).toBe("usable"); // max/min = 200/100 = 2
    const o = measure(100, 201, 150); // 201/100 = 2.01
    expect(o.status).toBe("excluded");
    expect(o.exclusions).toEqual(["anomalous_price"]);
    // Metrics stay visible for the history table (m = 1.01, g = 0.5, r = 150/201 − 1), but do not enter stats.
    expect(o.metrics.m).toBeCloseTo(1.01, 12);
    expect(o.metrics.g).toBeCloseTo(0.5, 12);
    expect(o.metrics.r).toBeCloseTo(-0.2537313432835821, 12);
  });

  it("works downwards too: a halving between any two points", () => {
    expect(measure(100, 49.9, 100).exclusions).toEqual(["anomalous_price"]); // 100/49.9 = 2.004
    expect(measure(100, 50, 100).status).toBe("usable"); // 100/50 = 2
    expect(measure(100, 100, 49).exclusions).toEqual(["anomalous_price"]); // g = −51 %
  });

  it("does not exclude large real-looking moves: g = +90 % or −45 %", () => {
    expect(measure(100, 110, 190).status).toBe("usable"); // 190/100 = 1.9
    expect(measure(100, 70, 55).status).toBe("usable"); // 100/55 = 1.818…
  });

  it("only uses ok prices; needs two of them", () => {
    const stale: Candle[] = [
      c("2026-03-06T20:35:00Z", 100, 1000), // C_fri stale (20 min)
      c("2026-03-08T22:30:00Z", 300, 100),
      c("2026-03-09T13:30:00Z", 120, 2000),
    ];
    // ok prices 300 and 120: 300/120 = 2.5 → both reasons are listed.
    expect(measureWeekend(DST, [{ pool: "P", candles: stale }]).exclusions).toEqual(["stale_c_fri", "anomalous_price"]);
    // Only one ok price → nothing to compare.
    const one: Candle[] = [c("2026-03-06T20:55:00Z", 100, 1000)];
    expect(isAnomalousPrice(extractPoints(DST, one))).toBe(false);
  });

  it("Live: flags a ×3 weekend price before Monday", () => {
    const o = measureWeekend(DST, [{ pool: "P", candles: week(100, 300, 0).slice(0, 2) }], {
      asOf: sec("2026-03-08T23:30:00Z"),
    });
    expect(o.status).toBe("excluded");
    expect(o.exclusions).toEqual(["anomalous_price"]);
  });

  it("the bound is a parameter (Infinity turns the rule off)", () => {
    expect(measure(100, 300, 120, Number.POSITIVE_INFINITY).status).toBe("usable");
    expect(measure(100, 130, 120, 1.25).exclusions).toEqual(["anomalous_price"]); // 130/100 = 1.3 > 1.25
  });
});
