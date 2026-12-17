/**
 * Statistics tests. Every expected number is a hand calculation:
 * - Wilson 95 % (z = 1.959963984540054): 5/10 → [0.2366, 0.7634], 0/10 → [0, 0.2775],
 *   3/5 → [0.2307, 0.8824] (textbook values, e.g. Newcombe 1998, method 3).
 * - Type-7 percentiles on {−0.05, −0.02, 0.01, 0.03, 0.04}: h = 4q →
 *   P5 = −0.05 + 0.2·0.03 = −0.044, P50 = 0.01, P95 = 0.03 + 0.8·0.01 = 0.038.
 */
import { describe, expect, it } from "vitest";
import { type ExclusionReason, type WeekendObservation } from "@/lib/gap/metrics";
import {
  AGGREGATE_NOTE,
  SMALL_SAMPLE_N,
  aggregate,
  distribution,
  maeComparison,
  quantile,
  quantileSorted,
  summarize,
  wilson,
} from "@/lib/gap/stats";

/** Minimal observation for stats-only tests (summarize only reads status, metrics, ids and exclusions). */
function obs(
  weekendId: string,
  prices: { c: number; p: number; o: number } | null,
  status: WeekendObservation["status"] = "usable",
  exclusions: ExclusionReason[] = [],
  ticker: string | null = "TSLAx",
): WeekendObservation {
  const metrics = prices
    ? { m: prices.p / prices.c - 1, g: prices.o / prices.c - 1, r: prices.o / prices.p - 1 }
    : { m: null, g: null, r: null };
  return {
    ticker,
    weekendId,
    closeDate: weekendId,
    openDate: weekendId,
    tCloseIso: "",
    tOpenIso: "",
    long: false,
    earlyClose: false,
    observation: "sun19",
    observedAtIso: "",
    pool: "P",
    poolLabel: null,
    poolVolumeUsd: 1,
    poolRank: 1,
    topPool: "P",
    fallbackPool: false,
    candidates: [],
    points: null,
    metrics,
    path: null,
    status,
    exclusions,
  };
}

/**
 * Five usable weekends (C_fri always 100):
 *   id          P_obs  O_mon   m      g      r
 *   2026-01-03   95     98   −0.05  −0.02   98/95 − 1  =  0.0315789…
 *   2026-01-10  102    103    0.02   0.03  103/102 − 1 =  0.0098039…
 *   2026-01-17  101    101    0.01   0.01    0 (tie: not "above")
 *   2026-01-24   99     95   −0.01  −0.05   95/99 − 1  = −0.0404040…
 *   2026-01-31  103    104    0.03   0.04  104/103 − 1 =  0.0097087…
 * plus two excluded (one with two reasons) and one pending.
 */
const ticker = [
  obs("2026-01-03", { c: 100, p: 95, o: 98 }),
  obs("2026-01-10", { c: 100, p: 102, o: 103 }),
  obs("2026-01-17", { c: 100, p: 101, o: 101 }),
  obs("2026-01-24", { c: 100, p: 99, o: 95 }),
  obs("2026-01-31", { c: 100, p: 103, o: 104 }),
  obs("2026-02-07", null, "excluded", ["stale_c_fri", "stale_o_mon"]),
  obs("2025-12-27", null, "excluded", ["stale_p_obs"]),
  obs("2026-02-14", null, "pending"),
];

describe("wilson", () => {
  it("matches the textbook 95 % intervals", () => {
    const a = wilson(5, 10);
    expect(a?.p).toBe(0.5);
    expect(a?.lo).toBeCloseTo(0.236593090512564, 12);
    expect(a?.hi).toBeCloseTo(0.7634069094874361, 12);
    const b = wilson(0, 10);
    expect(b?.lo).toBe(0);
    expect(b?.hi).toBeCloseTo(0.2775327998628892, 12);
    const c = wilson(10, 10);
    expect(c?.lo).toBeCloseTo(1 - 0.2775327998628892, 12);
    expect(c?.hi).toBe(1);
    const d = wilson(3, 5);
    expect(d?.lo).toBeCloseTo(0.2307242812760128, 12);
    expect(d?.hi).toBeCloseTo(0.882379225767352, 12);
  });

  it("returns null for n = 0 and rejects impossible counts", () => {
    expect(wilson(0, 0)).toBeNull();
    expect(() => wilson(3, 2)).toThrow(RangeError);
    expect(() => wilson(-1, 2)).toThrow(RangeError);
    expect(() => wilson(1.5, 2)).toThrow(RangeError);
  });
});

describe("type-7 percentiles", () => {
  const g = [0.03, -0.02, 0.01, -0.05, 0.04];
  it("interpolates linearly between order statistics", () => {
    expect(quantile(g, 0.05)).toBeCloseTo(-0.044, 15);
    expect(quantile(g, 0.5)).toBeCloseTo(0.01, 15);
    expect(quantile(g, 0.95)).toBeCloseTo(0.038, 15);
    expect(quantile(g, 0)).toBe(-0.05);
    expect(quantile(g, 1)).toBe(0.04);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([7], 0.05)).toBe(7);
    expect(quantileSorted([], 0.5)).toBeNull();
  });

  it("does not mutate its input and rejects q outside [0, 1]", () => {
    const copy = [...g];
    quantile(g, 0.5);
    expect(g).toEqual(copy);
    expect(() => quantile(g, 1.2)).toThrow(RangeError);
    expect(() => quantile(g, Number.NaN)).toThrow(RangeError);
  });
});

describe("distribution and MAE", () => {
  it("reports mean, P5/P50/P95 and the dated extremes (ties keep the earliest weekend)", () => {
    const d = distribution([
      { value: 0.01, weekendId: "2026-01-10", ticker: "A" },
      { value: -0.03, weekendId: "2026-01-17", ticker: "A" },
      { value: -0.03, weekendId: "2026-01-03", ticker: "B" },
    ]);
    expect(d?.n).toBe(3);
    expect(d?.mean).toBeCloseTo(-0.05 / 3, 15);
    expect(d?.min).toEqual({ value: -0.03, weekendId: "2026-01-03", ticker: "B" });
    expect(d?.max).toEqual({ value: 0.01, weekendId: "2026-01-10", ticker: "A" });
    expect(distribution([])).toBeNull();
  });

  it("MAE of m as forecast of g vs zero: |g−m| = .03,.01,0,.04,.01 → .018; |g| → .03; skill 0.4", () => {
    const mae = maeComparison([
      { m: -0.05, g: -0.02 },
      { m: 0.02, g: 0.03 },
      { m: 0.01, g: 0.01 },
      { m: -0.01, g: -0.05 },
      { m: 0.03, g: 0.04 },
    ]);
    expect(mae?.n).toBe(5);
    expect(mae?.maeWeekendMove).toBeCloseTo(0.018, 15);
    expect(mae?.maeZero).toBeCloseTo(0.03, 15);
    expect(mae?.skill).toBeCloseTo(0.4, 12);
    expect(maeComparison([{ m: 0.01, g: 0 }])?.skill).toBeNull();
    expect(maeComparison([])).toBeNull();
  });
});

describe("summarize (one ticker)", () => {
  const s = summarize(ticker);

  it("counts n, excluded (by reason) and pending separately", () => {
    expect(s.n).toBe(5);
    expect(s.nExcluded).toBe(2);
    expect(s.nPending).toBe(1);
    expect(s.excludedByReason).toEqual({ stale_c_fri: 1, stale_o_mon: 1, stale_p_obs: 1 });
    expect(s.excludedWeekends.map((e) => e.weekendId)).toEqual(["2025-12-27", "2026-02-07"]);
    expect(s.smallSample).toBe(true);
    expect(s.nFallbackPool).toBe(0);
    expect(s.fallbackWeekends).toEqual([]);
  });

  it("counts the usable weekends measured on a fallback pool (excluded and pending ones do not count)", () => {
    const fb = (o: WeekendObservation): WeekendObservation => ({ ...o, pool: "SMALL", topPool: "BIG", poolRank: 2, fallbackPool: true });
    const list = [
      ...ticker.slice(0, 3),
      fb(ticker[3]), // usable 2026-01-24
      fb(ticker[4]), // usable 2026-01-31
      fb(ticker[5]), // excluded 2026-02-07
      fb(ticker[7]), // pending 2026-02-14
    ];
    const f = summarize(list);
    expect(f.n).toBe(5);
    expect(f.nFallbackPool).toBe(2);
    expect(f.fallbackWeekends).toEqual([
      { weekendId: "2026-01-24", ticker: "TSLAx", pool: "SMALL", topPool: "BIG" },
      { weekendId: "2026-01-31", ticker: "TSLAx", pool: "SMALL", topPool: "BIG" },
    ]);
    // The numbers themselves do not change: same five usable weekends.
    expect(f.g?.p50).toBeCloseTo(0.01, 12);
    expect(aggregate({ TSLAx: list, SPYx: [fb(obs("2026-01-03", { c: 100, p: 99, o: 98 }, "usable", [], "SPYx"))] }).nFallbackPool).toBe(3);
  });

  it("g: P5 −0.044, P50 0.01, P95 0.038, mean 0.002, worst −0.05 on 2026-01-24", () => {
    expect(s.g?.p5).toBeCloseTo(-0.044, 12);
    expect(s.g?.p50).toBeCloseTo(0.01, 12);
    expect(s.g?.p95).toBeCloseTo(0.038, 12);
    expect(s.g?.mean).toBeCloseTo(0.002, 12);
    expect(s.g?.min.weekendId).toBe("2026-01-24");
    expect(s.g?.min.value).toBeCloseTo(-0.05, 12);
    expect(s.g?.max.weekendId).toBe("2026-01-31");
  });

  it("r: worst −0.0404 on 2026-01-24; Monday above the weekend price 3/5 (the tie is not above)", () => {
    expect(s.r?.min.value).toBeCloseTo(95 / 99 - 1, 12);
    expect(s.r?.min.weekendId).toBe("2026-01-24");
    expect(s.mondayAboveWeekend).toMatchObject({ k: 3, n: 5, p: 0.6 });
    expect(s.mondayAboveWeekend?.lo).toBeCloseTo(0.2307242812760128, 12);
    expect(s.mondayAboveFriday).toMatchObject({ k: 3, n: 5 });
    expect(s.mae?.skill).toBeCloseTo(0.4, 10);
  });

  it("has no numbers without usable weekends, only the exclusions", () => {
    const empty = summarize([obs("2026-02-07", null, "excluded", ["no_trades"])]);
    expect(empty).toMatchObject({ n: 0, nExcluded: 1, g: null, r: null, m: null, mondayAboveWeekend: null, mae: null });
  });

  it("drops the small-sample flag at n = 20", () => {
    const twenty = Array.from({ length: SMALL_SAMPLE_N }, (_, i) =>
      obs(`2026-${String(Math.floor(i / 4) + 1).padStart(2, "0")}-${String((i % 4) * 7 + 1).padStart(2, "0")}`, {
        c: 100,
        p: 100,
        o: 101,
      }),
    );
    expect(summarize(twenty).smallSample).toBe(false);
    expect(summarize(twenty.slice(1)).smallSample).toBe(true);
  });
});

describe("aggregate (several tickers)", () => {
  it("pools observations, keeps the ticker of the worst case and flags non-independence", () => {
    const spy = [
      obs("2026-01-03", { c: 100, p: 99, o: 92 }, "usable", [], "SPYx"), // g = −0.08 (worst)
      obs("2026-01-10", { c: 100, p: 100, o: 101 }, "usable", [], "SPYx"), // g = 0.01
    ];
    const dead = [obs("2026-01-03", null, "excluded", ["no_trades"], "XYZx")];
    const agg = aggregate({ TSLAx: ticker, SPYx: spy, XYZx: dead });
    expect(agg.n).toBe(7);
    expect(agg.nExcluded).toBe(3);
    expect(agg.tickers).toEqual(["SPYx", "TSLAx"]);
    expect(agg.independent).toBe(false);
    expect(agg.note).toBe(AGGREGATE_NOTE);
    expect(agg.g?.min).toEqual({ value: expect.closeTo(-0.08, 12), weekendId: "2026-01-03", ticker: "SPYx" });
    // g > 0: 0.03, 0.01, 0.04 (TSLAx) + 0.01 (SPYx) = 4 of 7.
    expect(agg.mondayAboveFriday).toMatchObject({ k: 4, n: 7 });
    expect(agg.mondayAboveFriday?.lo).toBeCloseTo(0.2504583645276572, 12);
    expect(agg.mondayAboveFriday?.hi).toBeCloseTo(0.8417801447485302, 12);
  });

  it("labels observations with the map key when they have no ticker", () => {
    const agg = aggregate({ AAPLx: [obs("2026-01-03", { c: 100, p: 100, o: 97 }, "usable", [], null)] });
    expect(agg.g?.min.ticker).toBe("AAPLx");
  });
});
