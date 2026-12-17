/**
 * Fallback-pool rule (A5b). Rule (lib/gap/metrics.ts, docs/METHODOLOGY.md, section 5):
 * rank pools by weekend volume; measure the first one with no stale point; all three
 * points from that one pool; if every pool is stale, the top pool (excluded).
 *
 * Synthetic cases use the DST weekend of 2026-03-07 (references: C_fri Fri 20:55Z,
 * P_obs Sun 23:00Z, O_mon Mon 13:30Z) and round prices; the expected numbers are
 * worked out by hand next to each case.
 */
import { describe, expect, it } from "vitest";
import { weekendFor } from "@/lib/gap/calendar";
import { FALLBACK_POOL_LABEL, measureWeekend } from "@/lib/gap/metrics";
import { extractPoints, type Candle, type PoolSeries } from "@/lib/gap/points";
import { c, sec } from "./gap-fixtures";

const DST = weekendFor("2026-03-07");

/** Stale at C_fri (last trade 20:35Z, 20 min old); P_obs 381, O_mon 392. Window volume 9,100 (20:35 is outside). */
const bigStaleFriday: Candle[] = [
  c("2026-03-06T20:35:00Z", 400, 50_000),
  c("2026-03-08T22:30:00Z", 381, 100),
  c("2026-03-09T13:30:00Z", 392, 9_000),
];

/** Fresh everywhere: C_fri 400, P_obs 380, O_mon 390. Window volume 3,100. */
const smallFresh: Candle[] = [
  c("2026-03-06T20:55:00Z", 400, 1000),
  c("2026-03-08T22:30:00Z", 380, 100),
  c("2026-03-09T13:30:00Z", 390, 2000),
];

/** Fresh everywhere with other prices: C_fri 200, P_obs 210, O_mon 220. Window volume 600. */
const tinyFresh: Candle[] = [
  c("2026-03-06T20:55:00Z", 200, 100),
  c("2026-03-08T22:30:00Z", 210, 100),
  c("2026-03-09T13:30:00Z", 220, 400),
];

/**
 * Stale at O_mon: the last trade at or before 13:30Z is Sunday 22:30Z; the next one is 13:45Z
 * (after the reference, outside the volume window, and it shows the series covers Monday). Window volume 5,100.
 */
const midStaleMonday: Candle[] = [
  c("2026-03-06T20:55:00Z", 401, 5000),
  c("2026-03-08T22:30:00Z", 379, 100),
  c("2026-03-09T13:45:00Z", 395, 700),
];

describe("fallback pool (synthetic)", () => {
  it("measures the next pool by volume when the top pool is stale, with all three points from it", () => {
    const o = measureWeekend(DST, [
      { pool: "SMALL", candles: smallFresh },
      { pool: "BIG", candles: bigStaleFriday },
    ]);
    expect(o).toMatchObject({
      pool: "SMALL",
      poolRank: 2,
      topPool: "BIG",
      fallbackPool: true,
      poolVolumeUsd: 3100,
      status: "usable",
      exclusions: [],
    });
    // All three prices are SMALL's (400 / 380 / 390), never BIG's 381 or 392.
    expect(o.points?.c_fri.price).toBe(400);
    expect(o.points?.p_obs.price).toBe(380);
    expect(o.points?.o_mon.price).toBe(390);
    // m = 380/400 − 1 = −0.05, g = 390/400 − 1 = −0.025, r = 390/380 − 1 = 0.02631578947368421
    expect(o.metrics.m).toBeCloseTo(-0.05, 12);
    expect(o.metrics.g).toBeCloseTo(-0.025, 12);
    expect(o.metrics.r).toBeCloseTo(0.02631578947368421, 12);
    // The candidates say why the top pool was skipped.
    expect(o.candidates.map((x) => [x.pool, x.rank, x.chosen, x.exclusions])).toEqual([
      ["BIG", 1, false, ["stale_c_fri"]],
      ["SMALL", 2, true, []],
    ]);
    // The path also comes from the measured pool: only SMALL's Sunday 380 candle is inside [t_close, t_open).
    expect(o.path).toMatchObject({ low: 380, high: 380, tradedCandles: 1 });
    expect(FALLBACK_POOL_LABEL).toMatch(/top-volume pool/);
  });

  it("walks past every stale pool in volume order (rank 3), and skips a stale pool at any point", () => {
    const o = measureWeekend(DST, [
      { pool: "TINY", candles: tinyFresh }, // 600
      { pool: "MID", candles: midStaleMonday }, // 5,100, stale at O_mon
      { pool: "BIG", candles: bigStaleFriday }, // 9,100, stale at C_fri
    ]);
    expect(o).toMatchObject({ pool: "TINY", poolRank: 3, topPool: "BIG", fallbackPool: true, status: "usable" });
    // 210/200 − 1 = 0.05, 220/200 − 1 = 0.1, 220/210 − 1 = 0.047619047619047616
    expect(o.metrics.m).toBeCloseTo(0.05, 12);
    expect(o.metrics.g).toBeCloseTo(0.1, 12);
    expect(o.metrics.r).toBeCloseTo(0.047619047619047616, 12);
    expect(o.candidates.map((x) => x.exclusions)).toEqual([["stale_c_fri"], ["stale_o_mon"], []]);
  });

  it("keeps the top pool (excluded with its own reasons) when every pool is stale", () => {
    const o = measureWeekend(DST, [
      { pool: "MID", candles: midStaleMonday },
      { pool: "BIG", candles: bigStaleFriday },
    ]);
    expect(o).toMatchObject({ pool: "BIG", poolRank: 1, topPool: "BIG", fallbackPool: false, status: "excluded" });
    expect(o.exclusions).toEqual(["stale_c_fri"]);
  });

  it("poolFallback: false turns the rule off", () => {
    const pools: PoolSeries[] = [
      { pool: "SMALL", candles: smallFresh },
      { pool: "BIG", candles: bigStaleFriday },
    ];
    const off = measureWeekend(DST, pools, { poolFallback: false });
    expect(off).toMatchObject({ pool: "BIG", fallbackPool: false, status: "excluded", exclusions: ["stale_c_fri"] });
    expect(measureWeekend(DST, pools, { poolFallback: true }).pool).toBe("SMALL");
  });

  it("does not fall back from a fresh top pool, even to a pool with a different result", () => {
    // BIG is fresh: C_fri 400, P_obs 381, O_mon 392 → g = 392/400 − 1 = −0.02. SMALL would give −0.025. BIG is measured.
    const bigFresh: Candle[] = [c("2026-03-06T20:55:00Z", 400, 50_000), ...bigStaleFriday.slice(1)];
    const o = measureWeekend(DST, [
      { pool: "SMALL", candles: smallFresh },
      { pool: "BIG", candles: bigFresh },
    ]);
    expect(o).toMatchObject({ pool: "BIG", fallbackPool: false, status: "usable" });
    expect(o.metrics.g).toBeCloseTo(-0.02, 12);
  });

  it("the choice ignores prices: scaling the fallback pool's prices does not change which pool is measured", () => {
    const scaled = smallFresh.map((x): Candle => [x[0], x[1] * 3, x[2] * 3, x[3] * 3, x[4] * 3, x[5]]);
    const a = measureWeekend(DST, [{ pool: "SMALL", candles: smallFresh }, { pool: "BIG", candles: bigStaleFriday }]);
    const b = measureWeekend(DST, [{ pool: "SMALL", candles: scaled }, { pool: "BIG", candles: bigStaleFriday }]);
    expect([a.pool, b.pool]).toEqual(["SMALL", "SMALL"]);
    expect(b.metrics.g).toBeCloseTo(-0.025, 12); // 1170/1200 − 1: same relative numbers
  });

  it("an anomalous fallback pool is excluded, it does not trigger a further fallback", () => {
    // MIDX is fresh but its P_obs is 900 against C_fri 400 (900/390 = 2.31 > 2); TINY (fresh, normal) is not used.
    const midAnomalous: Candle[] = [
      c("2026-03-06T20:55:00Z", 400, 3000),
      c("2026-03-08T22:30:00Z", 900, 100),
      c("2026-03-09T13:30:00Z", 390, 2000),
    ];
    const o = measureWeekend(DST, [
      { pool: "TINY", candles: tinyFresh },
      { pool: "MIDX", candles: midAnomalous },
      { pool: "BIG", candles: bigStaleFriday },
    ]);
    expect(o).toMatchObject({ pool: "MIDX", poolRank: 2, fallbackPool: true, status: "excluded" });
    expect(o.exclusions).toEqual(["anomalous_price"]);
  });

  it("a truncated fetch (no_coverage) never triggers a fallback", () => {
    // BIG's fetch ends Monday 13:00Z (dataUntil given): its O_mon is unknown, not stale.
    const bigTruncated: Candle[] = [c("2026-03-06T20:55:00Z", 400, 50_000), c("2026-03-08T22:30:00Z", 381, 100)];
    const pts = extractPoints(DST, bigTruncated, { dataUntil: sec("2026-03-09T13:00:00Z") });
    expect(pts.o_mon).toMatchObject({ status: "no_coverage", price: null });
    const o = measureWeekend(DST, [
      { pool: "SMALL", candles: smallFresh },
      { pool: "BIG", candles: bigTruncated, dataUntil: sec("2026-03-09T13:00:00Z") },
    ]);
    expect(o).toMatchObject({ pool: "BIG", fallbackPool: false, status: "excluded", exclusions: ["no_coverage"] });
  });

  it("a truncated pool reached by the walk stops it (no_coverage), lower pools are not used", () => {
    const midTruncated: Candle[] = [c("2026-03-06T20:55:00Z", 401, 5000), c("2026-03-08T22:30:00Z", 379, 100)];
    const o = measureWeekend(DST, [
      { pool: "TINY", candles: tinyFresh },
      { pool: "MID", candles: midTruncated, dataUntil: sec("2026-03-09T13:00:00Z") },
      { pool: "BIG", candles: bigStaleFriday },
    ]);
    expect(o).toMatchObject({ pool: "MID", poolRank: 2, fallbackPool: true, status: "excluded" });
    expect(o.exclusions).toEqual(["no_coverage"]);
  });

  it("Live: a pending point is not stale, so the top pool stays; a stale top pool falls back to a pending one", () => {
    const sundayNight = sec("2026-03-08T23:30:00Z"); // after P_obs, before O_mon
    const freshTop = measureWeekend(
      DST,
      [
        { pool: "SMALL", candles: smallFresh.slice(0, 2) },
        { pool: "BIG", candles: [c("2026-03-06T20:55:00Z", 400, 50_000), c("2026-03-08T22:30:00Z", 381, 100)] },
      ],
      { asOf: sundayNight },
    );
    expect(freshTop).toMatchObject({ pool: "BIG", fallbackPool: false, status: "pending" });
    expect(freshTop.metrics.m).toBeCloseTo(-0.0475, 12); // 381/400 − 1

    const staleTop = measureWeekend(
      DST,
      [
        { pool: "SMALL", candles: smallFresh.slice(0, 2) },
        // Stale at C_fri (20:35Z); window volume 9,000 > SMALL's 1,100.
        { pool: "BIG", candles: [c("2026-03-06T20:35:00Z", 400, 50_000), c("2026-03-08T22:30:00Z", 381, 9_000)] },
      ],
      { asOf: sundayNight },
    );
    expect(staleTop).toMatchObject({ pool: "SMALL", fallbackPool: true, status: "pending" });
    expect(staleTop.metrics.m).toBeCloseTo(-0.05, 12); // 380/400 − 1
  });
});
