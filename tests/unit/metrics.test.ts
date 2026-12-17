/**
 * Weekend metrics tests. m = P_obs/C_fri − 1, g = O_mon/C_fri − 1, r = O_mon/P_obs − 1.
 * Expected values are hand calculations from the prices noted next to each case (invented round prices).
 */
import { describe, expect, it } from "vitest";
import { weekendFor } from "@/lib/gap/calendar";
import { EXCLUSION_LABELS, gapMetrics, measureWeekend, relativeChange } from "@/lib/gap/metrics";
import { extractPoints, type Candle, type PoolSeries } from "@/lib/gap/points";
import { c, sec } from "./gap-fixtures";

const DST = weekendFor("2026-03-07");

/** C_fri 400, P_obs 380, O_mon 390 → m = −0.05, g = −0.025, r = 390/380 − 1 = 0.026315789473684… */
const fresh: Candle[] = [
  c("2026-03-06T20:55:00Z", 400, 1000),
  c("2026-03-08T22:30:00Z", 380, 100),
  c("2026-03-09T13:30:00Z", 390, 2000),
  c("2026-03-09T13:35:00Z", 391, 10),
];

describe("relativeChange and gapMetrics", () => {
  it("computes a / b − 1 and refuses non-positive or missing prices", () => {
    expect(relativeChange(110, 100)).toBeCloseTo(0.1, 15);
    expect(relativeChange(0, 100)).toBeNull();
    expect(relativeChange(100, 0)).toBeNull();
    expect(relativeChange(null, 100)).toBeNull();
    expect(relativeChange(Number.POSITIVE_INFINITY, 100)).toBeNull();
  });

  it("m, g, r from round prices", () => {
    const met = gapMetrics(extractPoints(DST, fresh));
    expect(met.m).toBeCloseTo(-0.05, 12);
    expect(met.g).toBeCloseTo(-0.025, 12);
    expect(met.r).toBeCloseTo(0.02631578947368421, 12);
  });

  it("only fills a metric when both of its points are ok", () => {
    const noFriday = fresh.slice(1); // C_fri has no trade → stale
    expect(gapMetrics(extractPoints(DST, noFriday))).toEqual({
      m: null,
      g: null,
      r: expect.closeTo(0.02631578947368421, 12),
    });
  });
});

describe("measureWeekend (synthetic)", () => {
  it("is usable with fresh points and carries the weekend metadata", () => {
    const o = measureWeekend(DST, [{ pool: "P1", label: "Pool 1", candles: fresh }], { ticker: "TSLAx" });
    expect(o).toMatchObject({
      ticker: "TSLAx",
      weekendId: "2026-03-07",
      closeDate: "2026-03-06",
      openDate: "2026-03-09",
      tCloseIso: "2026-03-06T21:00:00.000Z",
      tOpenIso: "2026-03-09T13:30:00.000Z",
      long: false,
      earlyClose: false,
      observation: "sun19",
      observedAtIso: "2026-03-08T23:00:00.000Z",
      pool: "P1",
      poolLabel: "Pool 1",
      poolVolumeUsd: 3100,
      poolRank: 1,
      topPool: "P1",
      fallbackPool: false,
      status: "usable",
      exclusions: [],
    });
    expect(o.path).toMatchObject({ low: 380, high: 380, tradedCandles: 1 });
    expect(o.path?.mLow).toBeCloseTo(-0.05, 12);
  });

  it("STALENESS with poolFallback: false: the top pool is stale at the close → excluded, no switch to a fresher pool", () => {
    const staleTop: Candle[] = [
      c("2026-03-06T20:35:00Z", 400, 50_000), // 20 min before the 20:55 reference
      c("2026-03-08T22:30:00Z", 381, 100),
      c("2026-03-09T13:30:00Z", 392, 9_000),
      c("2026-03-09T13:35:00Z", 391, 10),
    ];
    const pools: PoolSeries[] = [
      { pool: "SMALL", candles: fresh }, // volume 3,100 inside the window
      { pool: "BIG", candles: staleTop }, // volume 9,100 inside the window (the 20:35 trade is outside it)
    ];
    const o = measureWeekend(DST, pools, { poolFallback: false });
    expect(o.pool).toBe("BIG");
    expect(o.fallbackPool).toBe(false);
    expect(o.poolVolumeUsd).toBe(9100);
    expect(o.status).toBe("excluded");
    expect(o.exclusions).toEqual(["stale_c_fri"]);
    expect(o.points?.c_fri).toMatchObject({ status: "stale", ageMin: 20 });
    expect(o.metrics.m).toBeNull();
    expect(o.metrics.g).toBeNull();
    expect(o.metrics.r).toBeCloseTo(392 / 381 - 1, 12);
    expect(o.candidates).toEqual([
      { pool: "BIG", volumeUsd: 9100, rank: 1, chosen: true, status: "excluded", exclusions: ["stale_c_fri"], g: null },
      {
        pool: "SMALL",
        volumeUsd: 3100,
        rank: 2,
        chosen: false,
        status: "usable",
        exclusions: [],
        g: expect.closeTo(-0.025, 12),
      },
    ]);
    expect(EXCLUSION_LABELS.stale_c_fri).toMatch(/10 min of the Friday close/);
  });

  it("lists every stale point", () => {
    const o = measureWeekend(DST, [
      { pool: "P", candles: [c("2026-03-06T20:00:00Z", 400, 10), c("2026-03-06T21:00:00Z", 400, 10)] },
    ]);
    expect(o.status).toBe("excluded");
    expect(o.exclusions).toEqual(["stale_c_fri", "stale_p_obs", "stale_o_mon"]);
  });

  it("excludes a weekend with no trades in any pool", () => {
    const o = measureWeekend(DST, [{ pool: "P", candles: [c("2026-03-06T20:00:00Z", 400, 10)] }]);
    expect(o).toMatchObject({ pool: null, points: null, status: "excluded", exclusions: ["no_trades"], path: null });
  });

  it("excludes a zero price as invalid instead of dividing by it", () => {
    const zero: Candle[] = [c("2026-03-06T20:55:00Z", 0, 10), ...fresh.slice(1)];
    const o = measureWeekend(DST, [{ pool: "P", candles: zero }]);
    expect(o.status).toBe("excluded");
    expect(o.exclusions).toEqual(["invalid_price"]);
  });

  it("Live: pending until O_mon closes, with m already available", () => {
    const sundayNight = sec("2026-03-08T23:30:00Z");
    const live = measureWeekend(DST, [{ pool: "P", candles: fresh.slice(0, 2) }], { asOf: sundayNight });
    expect(live.status).toBe("pending");
    expect(live.exclusions).toEqual([]);
    expect(live.metrics.m).toBeCloseTo(-0.05, 12);
    expect(live.metrics.g).toBeNull();
    expect(live.points?.o_mon.status).toBe("pending");

    const before = measureWeekend(DST, [{ pool: "P", candles: [] }], { asOf: sec("2026-03-06T18:00:00Z") });
    expect(before).toMatchObject({ status: "pending", exclusions: [], pool: null });
  });
});
