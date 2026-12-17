/**
 * Desk view models (A8): path points of the front-page case, volume and range helpers, sparkline, labels and receipt
 * resolution. Hand-built candles; values checked by hand.
 *
 * Weekend of 2026-11-21 (EST, UTC−5): Fri 15:55 ET = 20:55Z, Sat 12:00 ET = 17:00Z, Sun 19:00 ET = Mon 00:00Z,
 * Mon 08:25 ET = 13:25Z, Mon 08:55 ET = 13:55Z, Mon 09:30 ET = 14:30Z, Mon 10:30 ET = 15:30Z.
 */
import { describe, expect, it } from "vitest";

import type { ApiReceipt, Verification } from "@/lib/api/types";
import type { Candle } from "@/lib/gap/points";
import {
  etClock,
  figureCheck,
  formatAge,
  formatPrice,
  formatUsd,
  maxVolumeCandle,
  pathPoints,
  rangeBetween,
  receiptViews,
  sparkline,
  weekendLabel,
  weekendShortLabel,
} from "@/lib/ui/desk";
import { CASE_PATH } from "@/lib/ui/nvda-case";

const s = (iso: string) => Date.parse(iso) / 1000;
/** [start, open, high, low, close, volume]. */
const k = (iso: string, open: number, high: number, low: number, close: number, vol: number): Candle => [s(iso), open, high, low, close, vol];

const CANDLES: Candle[] = [
  k("2026-11-20T20:55:00Z", 125, 126, 125, 200, 1000), // C_fri
  k("2026-11-21T16:55:00Z", 130, 131, 129, 205, 500), // Sat, last trade before 17:00Z
  k("2026-11-21T17:00:00Z", 130, 130, 130, 130, 0), // empty candle at Sat 12:00 ET
  k("2026-11-23T00:00:00Z", 136, 137, 135, 210, 300_000), // P_obs, largest weekend candle
  k("2026-11-23T13:25:00Z", 136, 136.5, 209.5, 208, 6000),
  k("2026-11-23T13:50:00Z", 210, 211, 209, 210.5, 5000),
  k("2026-11-23T13:55:00Z", 210.5, 241, 209.5, 240.5, 3_000_000), // 8-K candle
  k("2026-11-23T14:05:00Z", 248, 249, 235, 239, 800_000),
  k("2026-11-23T14:25:00Z", 247, 255, 246, 252, 600_000),
  k("2026-11-23T14:30:00Z", 252, 252, 238, 240, 900_000), // O_mon
  k("2026-11-23T15:20:00Z", 168, 169.5, 167, 253, 50_000), // last trade before 10:30 ET
];

describe("pathPoints (front-page case)", () => {
  const pts = pathPoints(CANDLES, CASE_PATH, 200);
  const by = Object.fromEntries(pts.map((p) => [p.id, p]));

  it("reads the last traded candle at or before each reference and its move vs C_fri", () => {
    expect(by.fri).toMatchObject({ price: 200, age_min: 0, ref_at: "2026-11-20T20:55:00.000Z" });
    expect(by.fri.vs_c_fri).toBe(0);
    // Saturday 12:00 ET: 17:00Z is empty, the 16:55Z candle traded (5 min earlier).
    expect(by.sat).toMatchObject({ price: 205, age_min: 5, candle_at: "2026-11-21T16:55:00.000Z" });
    expect(by.sun).toMatchObject({ price: 210, ref_at: "2026-11-23T00:00:00.000Z" });
    expect(by.sun.vs_c_fri).toBeCloseTo(210 / 200 - 1, 12); // +5 %
    expect(by.mon0825.price).toBe(208);
    expect(by.mon0930).toMatchObject({ price: 240, ref_at: "2026-11-23T14:30:00.000Z" });
    expect(by.mon0930.vs_c_fri).toBeCloseTo(240 / 200 - 1, 12); // +20 %
    // 10:30 ET = 15:30Z: last trade 15:20Z, 10 min earlier.
    expect(by.mon1030).toMatchObject({ price: 253, age_min: 10 });
  });

  it("reads the 8-K candle itself (open, close, volume), not the last traded one", () => {
    expect(by.mon0855.candle).toEqual({ open: 210.5, high: 241, low: 209.5, close: 240.5, volume_usd: 3_000_000 });
    expect(by.mon0855.vs_c_fri).toBeCloseTo(240.5 / 200 - 1, 12); // +20.25 %
  });

  it("never guesses: no candle → null price and move", () => {
    const empty = pathPoints([], CASE_PATH, 200);
    expect(empty.every((p) => p.price === null && p.vs_c_fri === null && p.candle === null)).toBe(true);
    expect(pathPoints(CANDLES, CASE_PATH, null).every((p) => p.vs_c_fri === null)).toBe(true);
  });
});

describe("volume and range helpers", () => {
  it("finds the largest traded candle in a window (Friday close → 08:55 ET Monday)", () => {
    const c = maxVolumeCandle(CANDLES, s("2026-11-20T21:00:00Z"), s("2026-11-23T13:55:00Z"));
    expect(c?.[5]).toBe(300_000);
    expect(maxVolumeCandle(CANDLES, 0, 1)).toBeNull();
  });

  it("gives the low / high of the traded candles in the pre-open window 09:00–09:30 ET", () => {
    expect(rangeBetween(CANDLES, s("2026-11-23T14:00:00Z"), s("2026-11-23T14:30:00Z"))).toEqual({ low: 235, high: 255 });
    expect(rangeBetween(CANDLES, 0, 1)).toBeNull();
  });
});

describe("sparkline", () => {
  it("scales around C_fri and spans the box", () => {
    const sp = sparkline(CANDLES, s("2026-11-20T20:00:00Z"), s("2026-11-23T15:35:00Z"), 200, 1000, 200)!;
    expect(sp.d.startsWith("M")).toBe(true);
    expect(sp.minVs).toBeCloseTo(0, 12); // the lowest close is C_fri itself
    expect(sp.maxVs).toBeCloseTo(253 / 200 - 1, 12);
    expect(sp.baseY).toBeCloseTo(192, 6); // bottom padding: C_fri is the minimum
    expect(sp.y(253)).toBeCloseTo(8, 6);
    expect(sp.x(s("2026-11-20T20:00:00Z"))).toBe(0);
    expect(sp.x(s("2026-11-24T00:00:00Z"))).toBe(1000);
    expect(sparkline(CANDLES.slice(0, 1), 0, Infinity, 200)).toBeNull();
  });
});

describe("labels", () => {
  it("formats weekends, ET clocks, prices, USD and ages", () => {
    expect(weekendLabel({ close_date: "2026-11-20", open_date: "2026-11-23" })).toBe("Fri Nov 20 → Mon Nov 23, 2026");
    expect(weekendShortLabel({ close_date: "2026-11-20", open_date: "2026-11-23" })).toBe("Nov 20–23, 2026");
    expect(weekendShortLabel({ close_date: "2026-11-27", open_date: "2026-11-30" })).toBe("Nov 27–30, 2026");
    expect(weekendShortLabel({ close_date: "2025-12-31", open_date: "2026-01-05" })).toBe("Dec 31, 2025 – Jan 5, 2026");
    expect(weekendLabel({ close_date: "2026-04-02", open_date: "2026-04-06" })).toBe("Thu Apr 2 → Mon Apr 6, 2026");
    expect(etClock("2026-11-23T14:30:00Z")).toBe("Mon 09:30 ET");
    expect(etClock("2026-07-06T13:30:00Z")).toBe("Mon 09:30 ET"); // EDT
    expect(formatPrice(123.45678)).toBe("$123.46");
    expect(formatPrice(0.0012347)).toBe("$0.001235");
    expect(formatPrice(null)).toBe("n/a");
    expect(formatUsd(3_000_000, { compact: true })).toBe("$3.00M");
    expect(formatUsd(300_000, { compact: true })).toBe("$300k");
    expect(formatUsd(5000)).toBe("$5,000");
    expect(formatAge(0)).toBe("0 min");
    expect(formatAge(130)).toBe("2 h 10 min");
    expect(formatAge(null)).toBe("n/a");
  });
});

describe("receipts", () => {
  const receipt = (id: string, sha: string): ApiReceipt => ({
    id,
    source: "coingecko",
    endpoint: `/onchain/networks/solana/pools/${id}/ohlcv/minute`,
    params: { aggregate: 5 },
    fetched_at: "2026-12-03T16:47:50.455Z",
    sha256: sha,
    bytes: 10,
    status: 200,
    origin: "snapshot",
    snapshot_date: "2026-12-03",
    file: `cg/${id}.json.gz`,
  });
  const receipts = [receipt("a", "aa"), receipt("b", "bb")];

  it("resolves ids once, in order, and drops unknown ids and snapshot file paths", () => {
    const views = receiptViews(["b", "a", "b", "zzz"], receipts);
    expect(views.map((v) => v.sha256)).toEqual(["bb", "aa"]);
    expect(views[0]).toEqual({ endpoint: "/onchain/networks/solana/pools/b/ohlcv/minute", params: { aggregate: 5 }, fetched_at: "2026-12-03T16:47:50.455Z", sha256: "bb", origin: "snapshot" });
  });

  it("keeps the Verification and only the receipts it references", () => {
    const v: Verification = {
      id: "NVDAx.2026-11-21.sun19.g",
      label: "Monday gap g",
      value: 0.2,
      unit: "fraction",
      formula: "g = O_mon / C_fri − 1",
      calculation: "g = 240 / 200.00 − 1 = +20.00 %",
      inputs: [{ name: "O_mon", value: 240, receipt_ids: ["b"] }],
      sample: null,
      receipt_ids: ["a"],
      sources: [],
      notes: [],
    };
    const check = figureCheck(v, receipts)!;
    expect(check.calculation).toBe("g = 240 / 200.00 − 1 = +20.00 %");
    expect(check.receipts.map((r) => r.sha256)).toEqual(["aa", "bb"]);
    expect(check.verification).toBe(v);
    expect(figureCheck(undefined, receipts)).toBeNull();
  });
});
