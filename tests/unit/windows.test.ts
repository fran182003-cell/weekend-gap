/**
 * Weekend windows and the pools the snapshot keeps (lib/data/windows.ts).
 *
 * Window sizes are worked out by hand from the NYSE calendar (all times UTC):
 * - 2026-11-21 (EST): t_close Fri 11-20 21:00, t_open Mon 11-23 14:30 → window Fri 20:00 to Mon 15:35 = 67 h 35 min
 *   = 811 five-minute candles, one page anchored at the last candle (Mon 15:30, `before_timestamp` is inclusive).
 * - 2026-01-17 (MLK, long): Fri 01-16 21:00 → Tue 01-20 14:30 → window Fri 20:00 to Tue 15:35 = 91 h 35 min = 1099
 *   candles: page 0 = 1000 candles anchored Tue 15:30; page 1 = 99 candles anchored 1000 × 5 min = 83 h 20 min
 *   earlier, Sat 01-17 04:10, whose 99th candle back is Fri 20:00.
 * - 2025-11-01 (DST ends Sun 11-02): t_close Fri 10-31 20:00 (EDT), t_open Mon 11-03 14:30 (EST) → 19:00 to 15:35
 *   = 68 h 35 min = 823 candles.
 * - 2026-11-28 (early close 13:00 ET): Fri 11-27 18:00 → Mon 11-30 14:30 → 17:00 to 15:35 = 70 h 35 min = 847.
 *
 * Keep rule: synthetic pools on the DST weekend of 2026-03-07 (references C_fri Fri 20:55Z, P_obs Sun 23:00Z,
 * O_mon Mon 13:30Z), same candles as tests/unit/pool-fallback.test.ts, volumes in the window written next to each.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { weekendFor } from "@/lib/gap/calendar";
import { measureWeekend } from "@/lib/gap/metrics";
import type { Candle, PoolSeries } from "@/lib/gap/points";
import { SnapshotWriter, loadSnapshot } from "@/lib/data/snapshot";
import {
  buildIndexEntry,
  checkWindowEntry,
  dailyHistoryRequest,
  hourlyHistoryRequests,
  poolsToKeep,
  recordedWindowSeries,
  sameMeasurement,
  weekendWindow,
  windowMeta,
  windowRequest,
  windowSeries,
  type IndexedPage,
} from "@/lib/data/windows";
import { syntheticAddress } from "./base58";
import { c, sec } from "./gap-fixtures";

describe("weekendWindow", () => {
  it("plans one page of 811 candles for a normal weekend (2026-11-21)", () => {
    const win = weekendWindow(weekendFor("2026-11-21"));
    expect(win.from).toBe(sec("2026-11-20T20:00:00Z"));
    expect(win.until).toBe(sec("2026-11-23T15:35:00Z"));
    expect(win.candles).toBe(811);
    expect(win.pages).toEqual([{ before_timestamp: sec("2026-11-23T15:30:00Z"), limit: 811 }]);
  });

  it("plans two contiguous pages for a long weekend (MLK, 2026-01-17)", () => {
    const win = weekendWindow(weekendFor("2026-01-17"));
    expect(win.candles).toBe(1099);
    expect(win.pages).toEqual([
      { before_timestamp: sec("2026-01-20T15:30:00Z"), limit: 1000 },
      { before_timestamp: sec("2026-01-17T04:10:00Z"), limit: 99 },
    ]);
    // Oldest candle of page 1 = the window start.
    expect(win.pages[1].before_timestamp - (win.pages[1].limit - 1) * 300).toBe(win.from);
  });

  it("follows the DST change and early closes", () => {
    expect(weekendWindow(weekendFor("2025-11-01"))).toMatchObject({ from: sec("2025-10-31T19:00:00Z"), until: sec("2025-11-03T15:35:00Z"), candles: 823 });
    expect(weekendWindow(weekendFor("2026-11-28"))).toMatchObject({ from: sec("2026-11-27T17:00:00Z"), candles: 847 });
  });

  it("builds deterministic requests (USD, stock as base, empty intervals)", () => {
    const page = weekendWindow(weekendFor("2026-11-21")).pages[0];
    expect(windowRequest(syntheticAddress(7), page)).toEqual({
      endpoint: `/onchain/networks/solana/pools/${syntheticAddress(7)}/ohlcv/minute`,
      params: { aggregate: 5, before_timestamp: page.before_timestamp, limit: 811, currency: "usd", include_empty_intervals: true, token: "base" },
    });
    expect(() => windowRequest("../etc", page)).toThrow(TypeError);
  });

  it("pages hourly history 1000 hours at a time and daily history in one call", () => {
    const cutoff = sec("2026-12-03T11:00:00Z");
    const reqs = hourlyHistoryRequests("POOL", cutoff, 100);
    expect(reqs.map((r) => [r.params.before_timestamp, r.params.limit])).toEqual([
      [cutoff, 1000],
      [cutoff - 1000 * 3600, 1000],
      [cutoff - 2000 * 3600, 400],
    ]);
    expect(hourlyHistoryRequests("POOL", cutoff, 0)).toEqual([]);
    expect(dailyHistoryRequest("POOL", cutoff).params).toMatchObject({ before_timestamp: cutoff, limit: 1000 });
  });
});

const DST = weekendFor("2026-03-07");
/** Stale at C_fri (last trade 20:35Z, 20 min old). Window volume 9,100. */
const BIG: Candle[] = [c("2026-03-06T20:35:00Z", 400, 50_000), c("2026-03-08T22:30:00Z", 381, 100), c("2026-03-09T13:30:00Z", 392, 9_000)];
/** Stale at O_mon (last trade before 13:30Z is Sunday). Window volume 5,100. */
const MID: Candle[] = [c("2026-03-06T20:55:00Z", 401, 5000), c("2026-03-08T22:30:00Z", 379, 100), c("2026-03-09T13:45:00Z", 395, 700)];
/** Fresh everywhere: C_fri 400, P_obs 380, O_mon 390. Window volume 3,100. */
const SMALL: Candle[] = [c("2026-03-06T20:55:00Z", 400, 1000), c("2026-03-08T22:30:00Z", 380, 100), c("2026-03-09T13:30:00Z", 390, 2000)];
/** Fresh everywhere. Window volume 600. */
const TINY: Candle[] = [c("2026-03-06T20:55:00Z", 200, 100), c("2026-03-08T22:30:00Z", 210, 100), c("2026-03-09T13:30:00Z", 220, 400)];
/** Traded only before the window: zero window volume. */
const NONE: Candle[] = [c("2026-03-06T18:00:00Z", 400, 900)];

const until = sec("2026-03-09T14:35:00Z");
const s = (pool: string, candles: Candle[]): PoolSeries => ({ pool, candles, dataUntil: until });

describe("poolsToKeep", () => {
  it("keeps only the top pool when it is fresh", () => {
    const d = poolsToKeep(DST, [s("TINY", TINY), s("SMALL", SMALL)]);
    expect(d).toMatchObject({ rule: "prefix", keep: ["SMALL"] });
    expect(d.observation).toMatchObject({ pool: "SMALL", status: "usable", fallbackPool: false });
  });

  it("keeps every pool from the top one down to the first fresh one, in volume order, and no further", () => {
    const all = [s("TINY", TINY), s("SMALL", SMALL), s("MID", MID), s("BIG", BIG)];
    const d = poolsToKeep(DST, all, { ticker: "X" });
    expect(d.rule).toBe("prefix");
    expect(d.keep).toEqual(["BIG", "MID", "SMALL"]);
    expect(d.observation).toMatchObject({ pool: "SMALL", poolRank: 3, fallbackPool: true, status: "usable" });
    // Measuring only the kept pools gives the same measurement as measuring all of them.
    const kept = all.filter((x) => d.keep.includes(x.pool));
    expect(sameMeasurement(measureWeekend(DST, kept, { ticker: "X" }), d.observation)).toBe(true);
    // Dropping a pool in the middle would change it (SMALL would be rank 2, not 3): the rule may not skip any.
    const skipped = kept.filter((x) => x.pool !== "MID");
    expect(sameMeasurement(measureWeekend(DST, skipped, { ticker: "X" }), d.observation)).toBe(false);
  });

  it("keeps every traded pool when all of them are stale (the top one is measured and excluded)", () => {
    const d = poolsToKeep(DST, [s("MID", MID), s("BIG", BIG), s("NONE", NONE)]);
    expect(d.rule).toBe("all_stale");
    expect(d.keep).toEqual(["BIG", "MID"]);
    expect(d.observation).toMatchObject({ pool: "BIG", status: "excluded", exclusions: ["stale_c_fri"] });
  });

  it("keeps every traded pool when forced (NVDAx 2026-11-21) and nothing when no pool traded", () => {
    expect(poolsToKeep(DST, [s("TINY", TINY), s("SMALL", SMALL), s("NONE", NONE)], { forceAll: true })).toMatchObject({ rule: "forced_all", keep: ["SMALL", "TINY"] });
    expect(poolsToKeep(DST, [s("NONE", NONE)])).toMatchObject({ rule: "none", keep: [] });
    expect(poolsToKeep(DST, [])).toMatchObject({ rule: "none", keep: [] });
  });
});

describe("checkWindowEntry (verify-snapshot)", () => {
  const all = [s("TINY", TINY), s("SMALL", SMALL), s("MID", MID), s("BIG", BIG)];
  const decision = poolsToKeep(DST, all, { ticker: "X" });
  const page: IndexedPage = { before_timestamp: until - 300, limit: 811, sha256: "x", bytes: 1, status: 200, fetched_at: "2026-12-03T00:00:00Z" };
  const entry = buildIndexEntry("X", DST, decision, new Map(all.map((x) => [x.pool, [page]])));
  const kept = all.filter((x) => decision.keep.includes(x.pool));

  it("accepts the kept pools of a consistent entry", () => {
    expect(entry.candidates.map((x) => [x.pool, x.rank, x.stored])).toEqual([
      ["BIG", 1, true],
      ["MID", 2, true],
      ["SMALL", 3, true],
      ["TINY", 4, false],
    ]);
    expect(checkWindowEntry(entry, DST, kept)).toEqual([]);
  });

  it("flags a skipped rank, a stored pool the index does not list, and a wrong measured pool", () => {
    const gap = { ...entry, candidates: entry.candidates.map((x) => (x.pool === "MID" ? { ...x, stored: false } : x)) };
    expect(checkWindowEntry(gap, DST, kept.filter((x) => x.pool !== "MID")).join(" ")).toMatch(/skip a rank/);
    expect(checkWindowEntry(entry, DST, kept.slice(0, 2)).join(" ")).toMatch(/stored pools .* != index/);
    expect(checkWindowEntry({ ...entry, measured_pool: "BIG" }, DST, kept).join(" ")).toMatch(/measure SMALL, index says BIG/);
    const tooMany = buildIndexEntry("X", DST, { ...decision, keep: ["BIG", "MID", "SMALL", "TINY"] }, new Map());
    expect(checkWindowEntry(tooMany, DST, all).join(" ")).toMatch(/more pools stored than the rule keeps/);
  });
});

describe("recordedWindowSeries", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("reads a two-page window back from a gzip snapshot, oldest first, with dataUntil = window end", () => {
    const dir = mkdtempSync(join(tmpdir(), "wg-win-"));
    dirs.push(dir);
    const w = weekendFor("2026-01-17");
    const win = weekendWindow(w);
    const p0: Candle[] = [c("2026-01-20T14:30:00Z", 190, 50), c("2026-01-17T04:10:00Z", 186, 5)];
    const p1: Candle[] = [c("2026-01-17T04:05:00Z", 186, 0), c("2026-01-16T20:55:00Z", 186.5, 9)];
    const writer = new SnapshotWriter(dir, { snapshotDate: "2026-12-03" });
    [p0, p1].forEach((list, i) => {
      const req = windowRequest("POOLA", win.pages[i]);
      writer.put(
        {
          source: "coingecko",
          endpoint: req.endpoint,
          params: req.params,
          body: JSON.stringify({ data: { attributes: { ohlcv_list: list } } }),
          fetched_at: "2026-12-03T12:00:00Z",
          status: 200,
          meta: windowMeta("NVDAx", w.id, "POOLA", i, 2, win.until),
        },
        { gzip: true },
      );
    });
    writer.save();
    const snap = loadSnapshot(dir);
    expect(snap.verify().failed).toEqual([]);
    const series = recordedWindowSeries(snap, "NVDAx", w.id);
    expect(series).toHaveLength(1);
    expect(series[0].dataUntil).toBe(win.until);
    expect(series[0].candles.map((x) => x[0])).toEqual([sec("2026-01-16T20:55:00Z"), sec("2026-01-17T04:05:00Z"), sec("2026-01-17T04:10:00Z"), sec("2026-01-20T14:30:00Z")]);
    expect(recordedWindowSeries(snap, "NVDAx", "2026-01-24")).toEqual([]);
    expect(windowSeries("POOLA", [], win).candles).toEqual([]);
  });
});
