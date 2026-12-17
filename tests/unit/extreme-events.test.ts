/**
 * Extreme events (A5c): the curated list and the "all / without extreme events"
 * statistics. Every expected number is a hand calculation.
 *
 * Fixture NVDAx, C_fri always 100 (the first five weekends are the stats.test.ts set):
 *   id          P_obs   O_mon    m       g       r                     |g − m|  |g|
 *   2026-10-17    95      98   −0.05   −0.02    98/95 − 1  =  0.03158   0.03    0.02
 *   2026-10-24   102     103    0.02    0.03   103/102 − 1 =  0.00980   0.01    0.03
 *   2026-10-31   101     101    0.01    0.01     0                     0       0.01
 *   2026-11-07    99      95   −0.01   −0.05    95/99 − 1  = −0.04040   0.04    0.05
 *   2026-11-14   103     104    0.03    0.04   104/103 − 1 =  0.00971   0.01    0.04
 *   2026-11-21   105     120    0.05    0.20   120/105 − 1 =  0.14286   0.15    0.20    ← extreme event
 * plus one excluded (2026-10-10, stale_c_fri) and one pending (2026-11-28).
 *
 * Without the event (n = 5), g sorted {−0.05, −0.02, 0.01, 0.03, 0.04}, type 7, h = 4q:
 *   P5 = −0.05 + 0.2·0.03 = −0.044, P50 = 0.01, P95 = 0.03 + 0.8·0.01 = 0.038, max 0.04 (2026-11-14),
 *   mean 0.01 / 5 = 0.002; g > 0 and r > 0: 3/5 → Wilson [0.2307, 0.8824];
 *   MAE_m = 0.09 / 5 = 0.018, MAE_0 = 0.15 / 5 = 0.03, skill = 0.4.
 * With the event (n = 6), g sorted {−0.05, −0.02, 0.01, 0.03, 0.04, 0.20}, h = 5q:
 *   P5 = −0.05 + 0.25·0.03 = −0.0425, P50 = (0.01 + 0.03) / 2 = 0.02,
 *   P95 = 0.04 + 0.75·(0.20 − 0.04) = 0.16, max 0.20 (2026-11-21), mean 0.21 / 6 = 0.035;
 *   g > 0 and r > 0: 4/6 → Wilson [0.29999, 0.90323];
 *   MAE_m = 0.24 / 6 = 0.04, MAE_0 = 0.35 / 6 = 0.0583333…, skill = 1 − 0.24 / 0.35 = 0.3142857…
 */
import { describe, expect, it } from "vitest";
import { weekendFor } from "@/lib/gap/calendar";
import {
  EXTREME_EVENTS,
  EXTREME_EVENT_BADGE,
  extremeEventsFor,
  findExtremeEvent,
  type ExtremeEvent,
} from "@/lib/gap/events";
import { type ExclusionReason, type WeekendObservation } from "@/lib/gap/metrics";
import { aggregate, aggregateVariants, summarize, summarizeVariants } from "@/lib/gap/stats";

function obs(
  weekendId: string,
  prices: { c: number; p: number; o: number } | null,
  status: WeekendObservation["status"] = "usable",
  exclusions: ExclusionReason[] = [],
  ticker: string | null = "NVDAx",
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

const EVENT_PRICES = { c: 100, p: 105, o: 120 };

const nvdax = [
  obs("2026-10-17", { c: 100, p: 95, o: 98 }),
  obs("2026-10-24", { c: 100, p: 102, o: 103 }),
  obs("2026-10-31", { c: 100, p: 101, o: 101 }),
  obs("2026-11-07", { c: 100, p: 99, o: 95 }),
  obs("2026-11-14", { c: 100, p: 103, o: 104 }),
  obs("2026-11-21", EVENT_PRICES),
  obs("2026-10-10", null, "excluded", ["stale_c_fri"]),
  obs("2026-11-28", null, "pending"),
];

describe("extreme-event list", () => {
  it("holds only NVDAx on the weekend of 2026-11-21 (Monday Nov 23)", () => {
    expect(EXTREME_EVENTS).toHaveLength(1);
    const [e] = EXTREME_EVENTS;
    expect(e).toMatchObject({ id: "nvdax-2026-11-21", ticker: "NVDAx", weekendId: "2026-11-21", verifiedAt: "2026-12-03" });
    expect(weekendFor(e.weekendId)).toMatchObject({ id: "2026-11-21", openDate: "2026-11-23" });
    expect(EXTREME_EVENT_BADGE).toBe("Extreme event");
  });

  it("every entry: weekend id is a Saturday, unique id, https sources with an SEC filing first, dated check", () => {
    const ids = new Set<string>();
    for (const e of EXTREME_EVENTS) {
      expect(weekendFor(e.weekendId).id).toBe(e.weekendId);
      expect(e.id).toBe(`${e.ticker.toLowerCase()}-${e.weekendId}`);
      expect(ids.has(e.id)).toBe(false);
      ids.add(e.id);
      expect(e.sources.length).toBeGreaterThan(0);
      for (const s of e.sources) expect(new URL(s.url).protocol).toBe("https:");
      expect(new URL(e.sources[0].url).hostname).toBe("www.sec.gov");
      expect(e.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("the NVDAx label states corporate facts only (no motives, investigations or politics; no vote wording: the 8-K says reinstated)", () => {
    const { label, sources } = EXTREME_EVENTS[0];
    expect(label).toBe(
      "On Sunday, Nov 22, 2026, NVIDIA's board reinstated Jensen Huang as President and CEO, effective immediately, after his resignation earlier in November; NVIDIA announced it on Monday, Nov 23.",
    );
    for (const word of ["vote", "voted", "investigat", "politic", "because", "reason", "allegation", "probe"]) {
      expect(label.toLowerCase()).not.toContain(word);
    }
    expect(sources.map((s) => s.url)).toEqual([
      "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000090/nvda-20261122.htm",
      "https://www.sec.gov/Archives/edgar/data/0001045810/000104581026000090/nov23pressrelease.htm",
      "https://www.sec.gov/Archives/edgar/data/0001045810/000104581026000082/nvda-20261111.htm",
      "https://nvidianews.nvidia.com/news/nvidia-board-reinstates-jensen-huang-as-president-ceo-and-board-director",
      "https://www.mprnews.org/story/2026/11/23/nvidia-board-unanimously-reinstates-jensen-huang-as-ceo-and-chairman-says",
    ]);
  });

  it("finds an event by ticker and weekend only", () => {
    expect(findExtremeEvent("NVDAx", "2026-11-21")?.id).toBe("nvdax-2026-11-21");
    expect(findExtremeEvent("TSLAx", "2026-11-21")).toBeNull();
    expect(findExtremeEvent("NVDAx", "2026-11-14")).toBeNull();
    expect(findExtremeEvent(null, "2026-11-21")).toBeNull();
    expect(extremeEventsFor("NVDAx").map((e) => e.id)).toEqual(["nvdax-2026-11-21"]);
    expect(extremeEventsFor("SPYx")).toEqual([]);
    const custom: ExtremeEvent[] = [{ ...EXTREME_EVENTS[0], id: "spyx-2026-01-03", ticker: "SPYx", weekendId: "2026-01-03" }];
    expect(findExtremeEvent("SPYx", "2026-01-03", custom)?.id).toBe("spyx-2026-01-03");
    expect(findExtremeEvent("NVDAx", "2026-11-21", custom)).toBeNull();
  });
});

describe("summarizeVariants (one ticker)", () => {
  const v = summarizeVariants(nvdax);

  it("n changes by exactly 1 and the event is listed as set aside with its numbers and sources", () => {
    expect(v.all.n).toBe(6);
    expect(v.withoutExtreme.n).toBe(5);
    expect(v.all.n - v.withoutExtreme.n).toBe(v.setAside.length);
    expect(v.setAside).toHaveLength(1);
    const [mark] = v.setAside;
    expect(mark).toMatchObject({ eventId: "nvdax-2026-11-21", ticker: "NVDAx", weekendId: "2026-11-21", verifiedAt: "2026-12-03" });
    expect(mark.label).toBe(EXTREME_EVENTS[0].label);
    expect(mark.sources).toEqual(EXTREME_EVENTS[0].sources);
    expect(mark.m).toBeCloseTo(0.05, 12);
    expect(mark.g).toBeCloseTo(0.2, 12);
    expect(mark.r).toBeCloseTo(120 / 105 - 1, 12);
  });

  it("P95 and max of g change: 0.16 / 0.20 (2026-11-21) with the event, 0.038 / 0.04 (2026-11-14) without", () => {
    expect(v.all.g?.p95).toBeCloseTo(0.16, 12);
    expect(v.withoutExtreme.g?.p95).toBeCloseTo(0.038, 12);
    expect(v.all.g?.max).toEqual({ value: expect.closeTo(0.2, 12), weekendId: "2026-11-21", ticker: "NVDAx" });
    expect(v.withoutExtreme.g?.max).toEqual({ value: expect.closeTo(0.04, 12), weekendId: "2026-11-14", ticker: "NVDAx" });
    expect(v.all.g?.n).toBe(6);
    expect(v.withoutExtreme.g?.n).toBe(5);
  });

  it("the rest of each distribution: P5, P50, mean, min", () => {
    expect(v.all.g?.p5).toBeCloseTo(-0.0425, 12);
    expect(v.all.g?.p50).toBeCloseTo(0.02, 12);
    expect(v.all.g?.mean).toBeCloseTo(0.21 / 6, 12);
    expect(v.withoutExtreme.g?.p5).toBeCloseTo(-0.044, 12);
    expect(v.withoutExtreme.g?.p50).toBeCloseTo(0.01, 12);
    expect(v.withoutExtreme.g?.mean).toBeCloseTo(0.002, 12);
    // The worst weekend is the same in both variants.
    expect(v.all.g?.min.weekendId).toBe("2026-11-07");
    expect(v.withoutExtreme.g?.min.weekendId).toBe("2026-11-07");
    expect(v.all.m?.max.weekendId).toBe("2026-11-21");
    expect(v.withoutExtreme.m?.max.weekendId).toBe("2026-11-14");
  });

  it("Wilson: 4/6 [0.29999, 0.90323] with the event, 3/5 [0.23072, 0.88238] without", () => {
    expect(v.all.mondayAboveFriday).toMatchObject({ k: 4, n: 6 });
    expect(v.all.mondayAboveFriday?.lo).toBeCloseTo(0.299993315138392, 12);
    expect(v.all.mondayAboveFriday?.hi).toBeCloseTo(0.9032285888942195, 12);
    expect(v.all.mondayAboveWeekend).toMatchObject({ k: 4, n: 6 });
    expect(v.withoutExtreme.mondayAboveFriday).toMatchObject({ k: 3, n: 5 });
    expect(v.withoutExtreme.mondayAboveFriday?.lo).toBeCloseTo(0.2307242812760128, 12);
    expect(v.withoutExtreme.mondayAboveFriday?.hi).toBeCloseTo(0.882379225767352, 12);
    expect(v.withoutExtreme.mondayAboveWeekend).toMatchObject({ k: 3, n: 5 });
  });

  it("MAE: 0.04 / 0.058333 / skill 0.314286 with the event; 0.018 / 0.03 / 0.4 without", () => {
    expect(v.all.mae?.n).toBe(6);
    expect(v.all.mae?.maeWeekendMove).toBeCloseTo(0.24 / 6, 12);
    expect(v.all.mae?.maeZero).toBeCloseTo(0.35 / 6, 12);
    expect(v.all.mae?.skill).toBeCloseTo(1 - 0.24 / 0.35, 10);
    expect(v.withoutExtreme.mae?.n).toBe(5);
    expect(v.withoutExtreme.mae?.maeWeekendMove).toBeCloseTo(0.018, 12);
    expect(v.withoutExtreme.mae?.maeZero).toBeCloseTo(0.03, 12);
    expect(v.withoutExtreme.mae?.skill).toBeCloseTo(0.4, 10);
  });

  it("never excludes the event: exclusions and pending are the same in both variants, the input is unchanged", () => {
    for (const s of [v.all, v.withoutExtreme]) {
      expect(s.nExcluded).toBe(1);
      expect(s.nPending).toBe(1);
      expect(s.excludedByReason).toEqual({ stale_c_fri: 1 });
      expect(s.excludedWeekends.map((e) => e.weekendId)).toEqual(["2026-10-10"]);
    }
    expect(nvdax[5].status).toBe("usable");
    expect(nvdax[5].exclusions).toEqual([]);
    expect(nvdax).toHaveLength(8);
  });

  it("`all` is exactly what summarize returns (backward compatible)", () => {
    expect(v.all).toEqual(summarize(nvdax));
  });

  it("without a flagged usable weekend both variants are equal and nothing is set aside", () => {
    const plain = nvdax.slice(0, 5);
    const p = summarizeVariants(plain);
    expect(p.setAside).toEqual([]);
    expect(p.withoutExtreme).toEqual(p.all);
  });

  it("a flagged weekend that is excluded or pending is already outside n and is not set aside", () => {
    const excluded = [...nvdax.slice(0, 5), obs("2026-11-21", EVENT_PRICES, "excluded", ["stale_o_mon"])];
    const e = summarizeVariants(excluded);
    expect(e.setAside).toEqual([]);
    expect(e.all.n).toBe(5);
    expect(e.withoutExtreme).toEqual(e.all);
    const pending = summarizeVariants([...nvdax.slice(0, 5), obs("2026-11-21", null, "pending")]);
    expect(pending.setAside).toEqual([]);
    expect(pending.withoutExtreme).toEqual(pending.all);
  });

  it("only the flagged ticker is set aside: TSLAx on the same weekend stays in both variants", () => {
    const tsla = summarizeVariants([obs("2026-11-21", { c: 100, p: 104, o: 110 }, "usable", [], "TSLAx")]);
    expect(tsla.setAside).toEqual([]);
    expect(tsla.withoutExtreme.n).toBe(1);
  });

  it("observations without a ticker match through `options.ticker`; a custom list replaces the default", () => {
    const untagged = nvdax.map((o) => ({ ...o, ticker: null }));
    expect(summarizeVariants(untagged).setAside).toEqual([]);
    const tagged = summarizeVariants(untagged, { ticker: "NVDAx" });
    expect(tagged.setAside.map((e) => e.weekendId)).toEqual(["2026-11-21"]);
    expect(tagged.withoutExtreme.n).toBe(5);
    const none = summarizeVariants(nvdax, { events: [] });
    expect(none.setAside).toEqual([]);
    expect(none.withoutExtreme.n).toBe(6);
  });

  it("is plain JSON (A6 can serve it as is)", () => {
    expect(JSON.parse(JSON.stringify(v))).toEqual(v);
  });
});

describe("aggregateVariants (several tickers)", () => {
  const spy = [
    obs("2026-11-14", { c: 100, p: 99, o: 92 }, "usable", [], "SPYx"), // g = −0.08 (worst)
    obs("2026-11-21", { c: 100, p: 101, o: 103 }, "usable", [], "SPYx"), // g = 0.03, same weekend, not flagged
  ];
  const a = aggregateVariants({ NVDAx: nvdax, SPYx: spy });

  it("pooled n 8 → 7, max g 0.2 (NVDAx) → 0.04 (NVDAx 2026-11-14), worst g unchanged (SPYx)", () => {
    expect(a.all.n).toBe(8);
    expect(a.withoutExtreme.n).toBe(7);
    expect(a.setAside.map((e) => `${e.ticker} ${e.weekendId}`)).toEqual(["NVDAx 2026-11-21"]);
    expect(a.all.g?.max).toEqual({ value: expect.closeTo(0.2, 12), weekendId: "2026-11-21", ticker: "NVDAx" });
    expect(a.withoutExtreme.g?.max).toEqual({ value: expect.closeTo(0.04, 12), weekendId: "2026-11-14", ticker: "NVDAx" });
    expect(a.all.g?.min).toEqual({ value: expect.closeTo(-0.08, 12), weekendId: "2026-11-14", ticker: "SPYx" });
    expect(a.withoutExtreme.g?.min).toEqual(a.all.g?.min);
    // g > 0: NVDAx 0.03, 0.01, 0.04 (+ 0.2) and SPYx 0.03 → 5/8 with, 4/7 without.
    expect(a.all.mondayAboveFriday).toMatchObject({ k: 5, n: 8 });
    expect(a.withoutExtreme.mondayAboveFriday).toMatchObject({ k: 4, n: 7 });
    // Pooled g sorted {−0.08, −0.05, −0.02, 0.01, 0.03, 0.03, 0.04, 0.2}, h = 7q → P95 = 0.04 + 0.65·0.16 = 0.144;
    // without it {−0.08, −0.05, −0.02, 0.01, 0.03, 0.03, 0.04}, h = 6q → P95 = 0.03 + 0.7·0.01 = 0.037.
    expect(a.all.g?.p95).toBeCloseTo(0.144, 12);
    expect(a.withoutExtreme.g?.p95).toBeCloseTo(0.037, 12);
  });

  it("keeps the aggregate fields in both variants and `all` equals aggregate()", () => {
    expect(a.all).toEqual(aggregate({ NVDAx: nvdax, SPYx: spy }));
    expect(a.withoutExtreme).toMatchObject({ tickers: ["NVDAx", "SPYx"], independent: false });
    expect(a.withoutExtreme.note).toBe(a.all.note);
    expect(a.withoutExtreme.nExcluded).toBe(a.all.nExcluded);
    expect(a.withoutExtreme.nPending).toBe(a.all.nPending);
  });

  it("labels observations with the map key, and drops a ticker whose only usable weekend was set aside", () => {
    const onlyEvent = aggregateVariants({ NVDAx: [obs("2026-11-21", EVENT_PRICES, "usable", [], null)], SPYx: spy });
    expect(onlyEvent.setAside.map((e) => e.ticker)).toEqual(["NVDAx"]);
    expect(onlyEvent.all.tickers).toEqual(["NVDAx", "SPYx"]);
    expect(onlyEvent.withoutExtreme.tickers).toEqual(["SPYx"]);
    expect(onlyEvent.withoutExtreme.n).toBe(2);
  });
});
