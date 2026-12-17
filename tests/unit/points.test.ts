/**
 * Point extraction tests. Expected values are worked out by hand:
 * round prices on the DST weekend of 2026-03-07
 *   (Fri 16:00 EST = 21:00Z, Sun 19:00 EDT = 23:00Z, Mon 09:30 EDT = 13:30Z).
 */
import { describe, expect, it } from "vitest";
import { weekendFor } from "@/lib/gap/calendar";
import {
  STALENESS_LIMITS_MIN,
  candleStartContaining,
  extractPoints,
  lastTradedCandle,
  normalizeCandles,
  rankPools,
  referenceStarts,
  selectPool,
  weekendPath,
  windowVolumeUsd,
  type Candle,
} from "@/lib/gap/points";
import { c, ohlc, sec } from "./gap-fixtures";

const iso = (s: number | null) => (s === null ? null : new Date(s * 1000).toISOString());

const DST = weekendFor("2026-03-07");

/** Fresh weekend: C_fri 400 (age 10), P_obs 410 (age 60), O_mon 420 (age 0). */
const fresh: Candle[] = [
  c("2026-03-06T20:45:00Z", 400, 1000),
  c("2026-03-06T20:50:00Z", 400, 0),
  c("2026-03-06T20:55:00Z", 400, 0),
  c("2026-03-06T21:00:00Z", 401, 300), // after t_close: never prices C_fri
  c("2026-03-08T22:00:00Z", 410, 50),
  c("2026-03-08T23:00:00Z", 410, 0),
  c("2026-03-09T13:30:00Z", 420, 2000),
  c("2026-03-09T13:35:00Z", 421, 10),
];

describe("reference candles", () => {
  it("uses real DST: Friday in EST, Sunday and Monday in EDT (2026-03-08 change)", () => {
    const refs = referenceStarts(DST);
    expect(iso(refs.c_fri)).toBe("2026-03-06T20:55:00.000Z"); // 15:55 EST
    expect(iso(refs.p_obs)).toBe("2026-03-08T23:00:00.000Z"); // 19:00 EDT
    expect(iso(refs.o_mon)).toBe("2026-03-09T13:30:00.000Z"); // 09:30 EDT
    expect(iso(referenceStarts(DST, "sat12").p_obs)).toBe("2026-03-07T17:00:00.000Z"); // 12:00 EST
    expect(iso(referenceStarts(DST, "sun12").p_obs)).toBe("2026-03-08T16:00:00.000Z"); // 12:00 EDT
  });

  it("follows the 13:00 early close after Thanksgiving 2026", () => {
    const refs = referenceStarts(weekendFor("2026-11-28"));
    expect(iso(refs.c_fri)).toBe("2026-11-27T17:55:00.000Z"); // 12:55 EST
    expect(iso(refs.p_obs)).toBe("2026-11-30T00:00:00.000Z"); // Sun 19:00 EST
    expect(iso(refs.o_mon)).toBe("2026-11-30T14:30:00.000Z"); // 09:30 EST
  });

  it("finds the candle that contains an instant", () => {
    expect(iso(candleStartContaining(sec("2026-03-08T23:02:30Z")))).toBe("2026-03-08T23:00:00.000Z");
    expect(iso(candleStartContaining(sec("2026-03-08T23:00:00Z")))).toBe("2026-03-08T23:00:00.000Z");
  });

  it("documents the staleness limits of docs/METHODOLOGY.md", () => {
    expect(STALENESS_LIMITS_MIN).toEqual({ c_fri: 10, p_obs: 60, o_mon: 10 });
  });
});

describe("extractPoints (synthetic, hand-built)", () => {
  it("prices every point from the last traded candle, ages at the limit still pass", () => {
    const p = extractPoints(DST, fresh);
    expect(p.c_fri).toMatchObject({ status: "ok", price: 400, ageMin: 10, limitMin: 10 });
    expect(iso(p.c_fri.lastTradeStart)).toBe("2026-03-06T20:45:00.000Z");
    expect(p.p_obs).toMatchObject({ status: "ok", price: 410, ageMin: 60, limitMin: 60 });
    expect(p.o_mon).toMatchObject({ status: "ok", price: 420, ageMin: 0 });
    expect(p.c_fri.refStartIso).toBe("2026-03-06T20:55:00.000Z");
  });

  it("STALENESS: excludes C_fri at 15 min and P_obs at 65 min, without interpolating", () => {
    const stale: Candle[] = [
      c("2026-03-06T20:40:00Z", 399, 800), // 15 min before the 20:55 reference
      c("2026-03-06T21:00:00Z", 401, 300),
      c("2026-03-08T21:55:00Z", 409, 40), // 65 min before 23:00
      c("2026-03-09T13:30:00Z", 420, 2000),
      c("2026-03-09T13:35:00Z", 421, 10),
    ];
    const p = extractPoints(DST, stale);
    expect(p.c_fri).toMatchObject({ status: "stale", price: null, ageMin: 15 });
    expect(iso(p.c_fri.lastTradeStart)).toBe("2026-03-06T20:40:00.000Z");
    expect(p.p_obs).toMatchObject({ status: "stale", price: null, ageMin: 65 });
    expect(p.o_mon).toMatchObject({ status: "ok", price: 420 });
  });

  it("marks a point stale when no trade exists at or before it", () => {
    const p = extractPoints(DST, fresh.filter((x) => x[0] >= sec("2026-03-06T21:00:00Z")));
    expect(p.c_fri).toMatchObject({ status: "stale", price: null, ageMin: null, lastTradeStart: null });
  });

  it("respects a custom limit (plan B of risk 2: 15 min at O_mon)", () => {
    const late: Candle[] = [...fresh.filter((x) => x[0] < sec("2026-03-09T13:00:00Z")), c("2026-03-09T13:35:00Z", 421, 10)];
    // O_mon: last trade before 13:30 is Sunday 22:00 → stale with either limit.
    expect(extractPoints(DST, late).o_mon.status).toBe("stale");
    const early: Candle[] = [...late, c("2026-03-09T13:15:00Z", 418, 5)];
    expect(extractPoints(DST, early).o_mon).toMatchObject({ status: "stale", ageMin: 15 });
    expect(extractPoints(DST, early, { limits: { o_mon: 15 } }).o_mon).toMatchObject({ status: "ok", price: 418 });
  });

  it("is order-independent and de-duplicates pages (the row with volume wins)", () => {
    const shuffled = [...fresh].reverse();
    shuffled.push(c("2026-03-06T20:45:00Z", 400, 0)); // duplicate start from an overlapping page
    expect(extractPoints(DST, shuffled)).toEqual(extractPoints(DST, fresh));
    expect(normalizeCandles(shuffled)).toHaveLength(fresh.length);
  });

  it("drops rows that are not finite or not on a 5-minute boundary", () => {
    const rows: Candle[] = [c("2026-03-06T20:45:00Z", 400, 1000), [sec("2026-03-06T20:47:00Z"), 1, 1, 1, 1, 1], [Number.NaN, 1, 1, 1, 1, 1]];
    expect(normalizeCandles(rows)).toHaveLength(1);
  });

  it("does not price from a truncated series (no_coverage), unless completeness is asserted", () => {
    const truncated: Candle[] = [...fresh.filter((x) => x[0] < sec("2026-03-09T13:00:00Z")), c("2026-03-09T13:25:00Z", 419, 30)];
    // Series ends at 13:30 (end of the 13:25 candle); the 13:30 candle may still have trades.
    expect(extractPoints(DST, truncated).o_mon).toMatchObject({ status: "no_coverage", price: null, ageMin: 5 });
    // If the caller knows the data is complete until 13:45, the 13:25 close (age 5) stands.
    expect(extractPoints(DST, truncated, { dataUntil: sec("2026-03-09T13:45:00Z") }).o_mon).toMatchObject({
      status: "ok",
      price: 419,
      ageMin: 5,
    });
  });

  it("marks points whose candle has not closed yet as pending (Live)", () => {
    const p = extractPoints(DST, fresh, { asOf: sec("2026-03-08T23:03:00Z") });
    expect(p.c_fri.status).toBe("ok");
    expect(p.p_obs.status).toBe("pending"); // 23:00 candle closes at 23:05
    expect(p.o_mon.status).toBe("pending");
    expect(extractPoints(DST, fresh, { asOf: sec("2026-03-08T23:05:00Z") }).p_obs.status).toBe("ok");
  });

  it("returns the last traded candle at or before an instant", () => {
    const sorted = normalizeCandles(fresh);
    expect(lastTradedCandle(sorted, sec("2026-03-08T23:00:00Z"))?.[4]).toBe(410);
    expect(lastTradedCandle(sorted, sec("2026-03-06T20:44:59Z"))).toBeNull();
  });
});

describe("pool selection (synthetic)", () => {
  it("ranks by USD volume in [t_close − 5 min, t_open], ties by pool id", () => {
    const a = [c("2026-03-06T20:55:00Z", 400, 100), c("2026-03-09T13:30:00Z", 420, 50)]; // 150
    const b = [c("2026-03-06T20:50:00Z", 400, 1000), c("2026-03-08T12:00:00Z", 405, 150)]; // 20:50 is outside → 150
    const z = [c("2026-03-09T13:35:00Z", 421, 9999)]; // after t_open → 0
    expect(windowVolumeUsd(DST, a)).toBe(150);
    expect(windowVolumeUsd(DST, b)).toBe(150);
    expect(windowVolumeUsd(DST, z)).toBe(0);
    const ranked = rankPools(DST, [
      { pool: "Zpool", candles: z },
      { pool: "Bpool", candles: b },
      { pool: "Apool", candles: a },
    ]);
    expect(ranked.map((r) => r.pool)).toEqual(["Apool", "Bpool", "Zpool"]);
    expect(selectPool(DST, [{ pool: "Zpool", candles: z }])).toBeNull();
  });
});

describe("weekendPath (synthetic)", () => {
  it("takes the traded low/high strictly inside [t_close, t_open)", () => {
    const candles: Candle[] = [
      ohlc("2026-03-06T20:55:00Z", 300, 500, 400, 10), // before t_close: ignored
      ohlc("2026-03-07T03:00:00Z", 390, 404, 395, 10),
      ohlc("2026-03-07T04:00:00Z", 380, 380, 380, 0), // empty: ignored
      ohlc("2026-03-08T10:00:00Z", 392, 415, 412, 10),
      ohlc("2026-03-09T13:30:00Z", 200, 600, 420, 10), // t_open candle: ignored
    ];
    const path = weekendPath(DST, candles);
    expect(path).toMatchObject({ low: 390, high: 415, tradedCandles: 2, last: { price: 412 } });
    expect(iso(path?.lowStart ?? null)).toBe("2026-03-07T03:00:00.000Z");
    expect(iso(path?.highStart ?? null)).toBe("2026-03-08T10:00:00.000Z");
    // Live: only candles closed by asOf.
    expect(weekendPath(DST, candles, sec("2026-03-08T10:04:00Z"))).toMatchObject({ high: 404, tradedCandles: 1 });
    expect(weekendPath(DST, [])).toBeNull();
  });
});
