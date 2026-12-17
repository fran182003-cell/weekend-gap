/**
 * Internal API builders (A6) on a small fixture snapshot written with SnapshotWriter.
 *
 * Fixture (synthetic flat 5-min candles; times UTC, EST weekends):
 * - NVDAx 2026-11-21 (pool A): C_fri 200.00 at Fri 20:55, P_obs (Sun 19:00 ET = Mon 00:00) 210, O_mon 240 at
 *   Mon 14:30 → m = 210/200.00 − 1 = +5.000 %, g = 240/200.00 − 1 = +20.000 %, r = 240/210 − 1 = +14.286 %.
 *   Flagged as an extreme event (lib/gap/events.ts).
 * - NVDAx 2026-11-14: pool A has the most volume in [t_close − 5 min, t_open] (5,000 + 5,000; its 20:30 candle is
 *   before that window) but its last trade before the Friday close is at 20:30 (25 min > 10: stale); pool B
 *   (1,000 + 10 + 10) is fresh at the three points: 120 / 121.2 / 118.8.
 *   Default criterion: pool B (fallback), g = 118.8/120 − 1 = −1 %. Strict: pool A, excluded `stale_c_fri`.
 * - TSLAx 2026-11-21 (pool T): 400 / 404 / 396 → m = +1 %, r = 396/404 − 1 = −1.980 %, g = −1 %.
 * Counts by hand: default all n = 3 (NVDAx 2, TSLAx 1), without extreme events n = 2, strict all n = 2 (NVDAx 11-14
 * excluded), strict without extreme n = 1. r > 0 only on NVDAx 11-21 (NVDAx 11-14: 118.8 < 121.2; TSLAx: 396 < 404)
 * → default all k = 1 of 3.
 *
 * Observed cost (B1), trades.json written with costWindowRecord from synthetic address-free trades:
 * - NVDAx 2026-11-21 (pool A): weekend window, 12 alternating buys / sells every 10 s of 14.7 NVDAx (~$2,000:
 *   $1k–5k) at 210 × (1 ± 0.1 %) → spread 0.2 %, cost 0.1 %; Monday window, the same at 240 × (1 ± 0.2 %) →
 *   cost 0.2 %. r_net($1k–5k) = (240 / 210) × (1 − 0.002) / (1 + 0.001) − 1. Pool A fee "0.04" (pool body).
 * - TSLAx 2026-11-21 (pool T): weekend window only, $0–1k trades → no exit cost, no net result.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildBoard, buildHealth, buildTicker } from "@/lib/api/build";
import { parseObservation, parseTicker, parseWeekend } from "@/lib/api/params";
import { CgClient } from "@/lib/cg/client";
import { cgEndpoints } from "@/lib/cg/endpoints";
import { loadSnapshot, SnapshotWriter, type Snapshot } from "@/lib/data/snapshot";
import { DataSource } from "@/lib/data/source";
import { universeRequests } from "@/lib/data/universe";
import { WINDOW_INDEX_FILE, buildIndexEntry, dailyHistoryRequest, emptyWindowIndex, poolsToKeep, weekendWindow, windowMeta, windowRequest, windowSeries } from "@/lib/data/windows";
import { weekendFor } from "@/lib/gap/calendar";
import type { CostTrade } from "@/lib/gap/cost";
import { TRADES_INDEX_FILE, costWindowRange, costWindowRecord, emptyTradesIndex, poolFeeOf, type CostWindowKind, type TradePageReceipt } from "@/lib/data/trades";
import type { Candle } from "@/lib/gap/points";
import { syntheticAddress } from "./base58";
import { c, sha256 } from "./gap-fixtures";

const NVDA_MINT = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";
const TSLA_MINT = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const POOL_A = syntheticAddress(11);
const POOL_B = syntheticAddress(12);
const POOL_T = syntheticAddress(13);
// Built at runtime so the repo never contains a string shaped like a CoinGecko key.
const FAKE_KEY = ["CG", "thisIsNotARealKeyButLooksLikeOne"].join("-");

const rwaBody = (mint: string, symbol: string) =>
  JSON.stringify({ id: symbol, tokens: [{ id: `${symbol}-xstock`, symbol, platforms: { solana: mint }, issuer_details: { name: "xStocks" } }] });

const poolsBody = (mint: string, symbol: string, pools: { address: string; reserve: number }[]) =>
  JSON.stringify({
    data: pools.map((p) => ({
      attributes: { address: p.address, name: `${symbol} / USDC`, pool_created_at: "2025-06-30T00:00:00Z", reserve_in_usd: String(p.reserve), volume_usd: { h24: "1000" } },
      relationships: { base_token: { data: { id: `solana_${mint}` } }, quote_token: { data: { id: `solana_${USDC}` } }, dex: { data: { id: "raydium-clmm" } } },
    })),
    included: [
      { id: `solana_${mint}`, attributes: { address: mint, symbol } },
      { id: `solana_${USDC}`, attributes: { address: USDC, symbol: "USDC" } },
    ],
  });

const ohlcvBody = (candles: Candle[]) => JSON.stringify({ data: { attributes: { ohlcv_list: [...candles].reverse() } } });

const WINDOWS: { ticker: string; weekend: string; pools: Record<string, Candle[]> }[] = [
  {
    ticker: "NVDAx",
    weekend: "2026-11-21",
    pools: {
      [POOL_A]: [c("2026-11-20T20:55:00Z", 200, 1000), c("2026-11-23T00:00:00Z", 210, 50), c("2026-11-23T14:30:00Z", 240, 900_000)],
    },
  },
  {
    ticker: "NVDAx",
    weekend: "2026-11-14",
    pools: {
      [POOL_A]: [c("2026-11-13T20:30:00Z", 119, 100), c("2026-11-16T00:00:00Z", 121, 5000), c("2026-11-16T14:30:00Z", 118, 5000)],
      [POOL_B]: [c("2026-11-13T20:55:00Z", 120, 1000), c("2026-11-16T00:00:00Z", 121.2, 10), c("2026-11-16T14:30:00Z", 118.8, 10)],
    },
  },
  {
    ticker: "TSLAx",
    weekend: "2026-11-21",
    pools: {
      [POOL_T]: [c("2026-11-20T20:55:00Z", 400, 1000), c("2026-11-23T00:00:00Z", 404, 50), c("2026-11-23T14:30:00Z", 396, 2000)],
    },
  },
];

let dir: string;
let snap: Snapshot;
const windowIds = new Map<string, string>();

function status(mode: "snapshot" | "auto", withKey = false) {
  const client = withKey ? new CgClient({ apiKey: FAKE_KEY }) : null;
  return new DataSource({ mode, client, snapshot: snap, rpc: null }).status();
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "wg-api-"));
  const w = new SnapshotWriter(dir, { snapshotDate: "2026-12-03", generator: "test" });
  const at = "2026-12-03T12:00:00.000Z";
  const put = (req: { endpoint: string; params: Record<string, unknown> }, body: string, meta?: Record<string, string | number>, id?: string) =>
    w.put({ source: "coingecko", endpoint: req.endpoint, params: req.params, body, fetched_at: at, status: 200, ...(meta ? { meta } : {}) }, id ? { id } : {});
  put(universeRequests.rwa("nvidia"), rwaBody(NVDA_MINT, "NVDAx"), { kind: "rwa" });
  put(universeRequests.rwa("tesla"), rwaBody(TSLA_MINT, "TSLAx"), { kind: "rwa" });
  put(universeRequests.tokenPools(NVDA_MINT, 1), poolsBody(NVDA_MINT, "NVDAx", [{ address: POOL_A, reserve: 500_000 }, { address: POOL_B, reserve: 60_000 }]), { kind: "token_pools" });
  put(universeRequests.tokenPools(TSLA_MINT, 1), poolsBody(TSLA_MINT, "TSLAx", [{ address: POOL_T, reserve: 900_000 }]), { kind: "token_pools" });

  put(cgEndpoints.rwaMarketChart("nvidia", { days: "100", interval: "hourly" }), JSON.stringify({ tokenized_prices: [[1763758800000, 201], [1763910000000, 230]] }), {
    kind: "rwa_market_chart",
    rwa: "nvidia",
  });
  put(dailyHistoryRequest(POOL_A, 1764763200), ohlcvBody([c("2026-11-20T00:00:00Z", 200, 9e6), c("2026-11-23T00:00:00Z", 166, 4e7)]), {
    kind: "ohlcv_day_history",
    ticker: "NVDAx",
    pool: POOL_A,
  });

  const index = emptyWindowIndex(50_000);
  for (const win of WINDOWS) {
    const weekend = weekendFor(win.weekend);
    const plan = weekendWindow(weekend);
    const series = Object.entries(win.pools).map(([pool, candles]) => windowSeries(pool, [JSON.parse(ohlcvBody(candles))], plan));
    const decision = poolsToKeep(weekend, series, { ticker: win.ticker, forceAll: win.ticker === "NVDAx" && win.weekend === "2026-11-21" });
    const pages = new Map<string, { before_timestamp: number; limit: number; sha256: string; bytes: number; status: number; fetched_at: string }[]>();
    for (const [pool, candles] of Object.entries(win.pools)) {
      const body = ohlcvBody(candles);
      const id = `ohlcv5m-${win.ticker}-${win.weekend}-${pool}-p0`;
      put(windowRequest(pool, plan.pages[0]), body, windowMeta(win.ticker, win.weekend, pool, 0, 1, plan.until) as Record<string, string | number>, id);
      windowIds.set(`${win.ticker}|${win.weekend}|${pool}`, id);
      pages.set(pool, [{ ...plan.pages[0], sha256: sha256(body), bytes: body.length, status: 200, fetched_at: at }]);
    }
    index.entries[`${win.ticker}:${win.weekend}`] = buildIndexEntry(win.ticker, weekend, decision, pages);
  }
  // Observed cost (B1).
  const trades = emptyTradesIndex();
  const feeBody = JSON.stringify({ data: { attributes: { name: "NVDAx / USDC", pool_fee_percentage: "0.04" }, relationships: { dex: { data: { id: "raydium-clmm" } } } } });
  const feeEntry = put(cgEndpoints.pool(POOL_A), feeBody, { kind: "pool", pool: POOL_A }, `pool-${POOL_A}`);
  trades.pools[POOL_A] = { ...poolFeeOf(JSON.parse(feeBody)), entry_id: feeEntry.id };
  const alternating = (start: number, n: number, mid: number, half: number, base: number): CostTrade[] =>
    Array.from({ length: n }, (_, i) => {
      const side = i % 2 === 0 ? "buy" : "sell";
      const price = mid * (side === "buy" ? 1 + half : 1 - half);
      return { at: start + i * 10, side, price, base, usd: price * base, anomalous: false };
    });
  const page = (kind: CostWindowKind, n: number): TradePageReceipt => ({
    endpoint: `/onchain/networks/solana/pools/x/trades/range`,
    params: { per_page: 300, include_anomalous: true, window: kind },
    page: 0,
    cursor_sha256: null,
    fetched_at: at,
    status: 200,
    sha256: sha256(`${kind}-${n}`),
    bytes: 1000,
    trades: n,
  });
  const record = (weekendId: string, kind: CostWindowKind, list: CostTrade[]) => {
    const range = costWindowRange(weekendFor(weekendId), kind);
    return costWindowRecord(kind, range, [page(kind, list.length)], list, 0, true);
  };
  const nvW = costWindowRange(weekendFor("2026-11-21"), "weekend").from.getTime() / 1000;
  const nvM = costWindowRange(weekendFor("2026-11-21"), "monday_open").from.getTime() / 1000;
  trades.entries["NVDAx:2026-11-21"] = {
    ticker: "NVDAx",
    weekend: "2026-11-21",
    pool: POOL_A,
    windows: {
      weekend: record("2026-11-21", "weekend", alternating(nvW, 12, 210, 0.001, 14.7)),
      monday_open: record("2026-11-21", "monday_open", alternating(nvM, 12, 240, 0.002, 12.6)),
    },
  };
  trades.entries["TSLAx:2026-11-21"] = {
    ticker: "TSLAx",
    weekend: "2026-11-21",
    pool: POOL_T,
    windows: { weekend: record("2026-11-21", "weekend", alternating(nvW, 12, 404, 0.0005, 1)) },
  };
  w.save();
  writeFileSync(join(dir, WINDOW_INDEX_FILE), JSON.stringify(index));
  writeFileSync(join(dir, TRADES_INDEX_FILE), JSON.stringify(trades));
  snap = loadSnapshot(dir);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("params", () => {
  it("validates obs, weekend and ticker", () => {
    expect(parseObservation(null)).toEqual({ ok: true, value: "sun19" });
    expect(parseObservation("sat12")).toEqual({ ok: true, value: "sat12" });
    expect(parseObservation("toString").ok).toBe(false);
    expect(parseWeekend("2026-11-22")).toEqual({ ok: true, value: "2026-11-21" });
    expect(parseWeekend("2026-11-21")).toEqual({ ok: true, value: "2026-11-21" });
    expect(parseWeekend("2026-11-20").ok).toBe(false);
    expect(parseWeekend("2026-02-30").ok).toBe(false);
    expect(parseWeekend("../etc").ok).toBe(false);
    expect(parseWeekend(undefined)).toEqual({ ok: true, value: null });
    expect(parseTicker("nvda")).toMatchObject({ ok: true, value: { ticker: "NVDAx" } });
    expect(parseTicker("TSLAx")).toMatchObject({ ok: true, value: { ticker: "TSLAx" } });
    expect(parseTicker("DOGE").ok).toBe(false);
    expect(parseTicker("../../x").ok).toBe(false);
  });
});

describe("buildBoard", () => {
  it("serves the latest weekend by default, one row per ticker in universe order, with receipts", async () => {
    const res = await buildBoard({ status: status("snapshot"), snapshot: snap }, { weekend: null, obs: "sun19" });
    if (!res.ok) throw new Error(res.body.message);
    const b = res.body;
    expect(b.mode).toMatchObject({ requested: "snapshot", effective: "snapshot", has_key: false, history: "snapshot", snapshot_date: "2026-12-03" });
    expect(b.snapshot_date).toBe("2026-12-03");
    expect(b.default_weekend).toBe("2026-11-21");
    expect(b.weekend).toMatchObject({ id: "2026-11-21", t_close: "2026-11-20T21:00:00.000Z", t_open: "2026-11-23T14:30:00.000Z" });
    expect(b.weekends.map((w) => w.id)).toEqual(["2026-11-21", "2026-11-14"]);
    expect(b.observation).toEqual({ id: "sun19", label: "Sunday 19:00 ET", at: "2026-11-23T00:00:00.000Z" });
    expect(b.rows.map((r) => r.ticker)).toEqual(["TSLAx", "NVDAx"]);

    const nvda = b.rows[1];
    expect(nvda.status).toBe("usable");
    expect(nvda.points?.c_fri.price).toBe(200);
    expect(nvda.points?.p_obs.price).toBe(210);
    expect(nvda.points?.o_mon.price).toBe(240);
    expect(nvda.metrics.g).toBeCloseTo(240 / 200 - 1, 12);
    expect(nvda.extreme_event?.id).toBe("nvdax-2026-11-21");
    expect(nvda.extreme_event?.badge).toBe("Extreme event");
    expect(nvda.pool).toMatchObject({ address: POOL_A, rank: 1, fallback: false, reserve_usd_today: 500_000 });

    const id = windowIds.get(`NVDAx|2026-11-21|${POOL_A}`)!;
    expect(nvda.receipt_ids).toEqual([id]);
    const receipt = b.receipts.find((r) => r.id === id)!;
    expect(receipt).toMatchObject({ source: "coingecko", origin: "snapshot", snapshot_date: "2026-12-03", fetched_at: "2026-12-03T12:00:00.000Z" });
    expect(receipt.endpoint).toBe(`/onchain/networks/solana/pools/${POOL_A}/ohlcv/minute`);
    expect(receipt.sha256).toBe(sha256(ohlcvBody(WINDOWS[0].pools[POOL_A])));

    // V1: g = 240.00 / 200.00 − 1 with both inputs and the receipt.
    const g = nvda.verify.g!;
    expect(g.formula).toBe("g = O_mon / C_fri − 1");
    expect(g.calculation).toBe("g = 240.00 / 200.00 − 1 = +20.00 %");
    expect(g.inputs.map((i) => [i.name, i.value, i.at])).toEqual([
      ["O_mon", 240, "2026-11-23T14:30:00.000Z"],
      ["C_fri", 200, "2026-11-20T20:55:00.000Z"],
    ]);
    expect(g.receipt_ids).toEqual([id]);
    expect(nvda.verify.r?.calculation).toBe("r = 240.00 / 210.00 − 1 = +14.29 %");
    expect(nvda.verify.m?.calculation).toBe("m = 210.00 / 200.00 − 1 = +5.00 %");
    expect(b.attribution).toBe("On-chain data provided by GeckoTerminal");
  });

  it("pools every weekend: default vs strict, with and without extreme events, hand-counted", async () => {
    const res = await buildBoard({ status: status("snapshot"), snapshot: snap }, { weekend: "2026-11-14", obs: "sun19" });
    if (!res.ok) throw new Error(res.body.message);
    const { aggregate, by_ticker } = res.body.stats;
    expect(res.body.weekend.id).toBe("2026-11-14");
    expect(aggregate.default.all.n).toBe(3);
    expect(aggregate.default.withoutExtreme.n).toBe(2);
    expect(aggregate.default.setAside.map((e) => e.eventId)).toEqual(["nvdax-2026-11-21"]);
    expect(aggregate.default.all.nFallbackPool).toBe(1);
    expect(aggregate.strict.all.n).toBe(2);
    expect(aggregate.strict.all.excludedByReason).toEqual({ stale_c_fri: 1 });
    expect(aggregate.strict.withoutExtreme.n).toBe(1);
    expect(aggregate.default.all.mondayAboveWeekend).toMatchObject({ k: 1, n: 3 });
    expect(by_ticker.NVDAx.all.n).toBe(2);
    expect(by_ticker.TSLAx.all.n).toBe(1);

    expect(aggregate.comparison.differs).toBe(true);
    expect(aggregate.comparison.changed).toHaveLength(1);
    expect(aggregate.comparison.changed[0]).toMatchObject({
      ticker: "NVDAx",
      weekend_id: "2026-11-14",
      default: { status: "usable", pool: POOL_B },
      strict: { status: "excluded", pool: POOL_A, exclusions: ["stale_c_fri"] },
    });

    // The row of the fallback weekend says so and carries the strict result.
    const nvda = res.body.rows.find((r) => r.ticker === "NVDAx")!;
    expect(nvda.pool).toMatchObject({ address: POOL_B, rank: 2, fallback: true, top_pool: POOL_A });
    expect(nvda.strict).toMatchObject({ status: "excluded", pool: POOL_A });
    expect(nvda.metrics.g).toBeCloseTo(-0.01, 12);
    expect(nvda.verify.g?.notes.join(" ")).toContain("Fallback pool");
    expect(nvda.candidates.map((x) => [x.pool, x.rank, x.measured, x.stored])).toEqual([
      [POOL_A, 1, false, true],
      [POOL_B, 2, true, true],
    ]);

    const v = aggregate.verify["default.all.mondayAboveWeekend"];
    expect(v.calculation).toMatch(/^1 \/ 3 = 33\.3 % \(95 % CI /);
    expect(v.sample).toMatchObject({ n: 3, excluded: 0, fallback_pool: 1, set_aside: 0, small_sample: true });
    expect(v.sources[0]).toMatchObject({ endpoint: "/onchain/networks/solana/pools/{pool}/ohlcv/minute", responses: 3, snapshot_date: "2026-12-03" });
    const vNo = aggregate.verify["default.withoutExtreme.g.min"];
    expect(vNo.sample).toMatchObject({ n: 2, set_aside: 1 });
    expect(vNo.calculation).toBe("min = −1.00 % (NVDAx, weekend of 2026-11-14)");
    expect(vNo.notes.join(" ")).toContain("NVDAx 2026-11-21");
    expect(aggregate.verify["strict.all.g.p50"].sample).toMatchObject({ n: 2, excluded: 1, excluded_by_reason: { stale_c_fri: 1 } });
  });

  it("answers 404 with the recorded weekends, and 503 without a snapshot", async () => {
    const res = await buildBoard({ status: status("snapshot"), snapshot: snap }, { weekend: "2026-11-07", obs: "sun19" });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: "weekend_not_recorded", available: ["2026-11-21", "2026-11-14"] });
    const none = await buildBoard({ status: status("snapshot"), snapshot: null }, { weekend: null, obs: "sun19" });
    expect(none.ok ? 200 : none.status).toBe(503);
  });
});

describe("buildTicker", () => {
  it("lists every weekend newest first, with per-ticker stats, events and the weekend detail", async () => {
    const res = await buildTicker({ status: status("snapshot"), snapshot: snap }, { ticker: "NVDAx", obs: "sun19", weekend: "2026-11-14" });
    if (!res.ok) throw new Error(res.body.message);
    const t = res.body;
    expect(t.ticker).toMatchObject({ ticker: "NVDAx", underlying: "NVDA", mint: NVDA_MINT, name: "NVIDIA xStock" });
    expect(t.ticker.pools.map((p) => p.address)).toEqual([POOL_A, POOL_B]);
    expect(t.weekends.map((w) => w.weekend_id)).toEqual(["2026-11-21", "2026-11-14"]);
    expect(t.stats.default.all.n).toBe(2);
    expect(t.stats.default.withoutExtreme.n).toBe(1);
    expect(t.stats.strict.all.n).toBe(1);
    expect(t.stats.comparison.differs).toBe(true);
    expect(t.extreme_events.map((e) => e.id)).toEqual(["nvdax-2026-11-21"]);
    expect(t.stats.verify["default.all.g.p95"].sample?.n).toBe(2);
    expect(t.chart.hourly).toBeNull();
    expect(t.chart.daily).toMatchObject({ pool: POOL_A, timeframe: "day" });
    expect(t.chart.daily?.candles.map((x) => x[4])).toEqual([200, 166]);
    expect(t.rwa_market_chart).toMatchObject({ rwa_id: "nvidia", prices: [[1763758800000, 201], [1763910000000, 230]] });
    for (const id of [...t.chart.daily!.receipt_ids, ...t.rwa_market_chart!.receipt_ids]) expect(t.receipts.some((r) => r.id === id)).toBe(true);

    expect(t.detail?.series.map((s) => [s.pool, s.rank, s.measured, s.candles.length])).toEqual([
      [POOL_A, 1, false, 3],
      [POOL_B, 2, true, 3],
    ]);
    expect(t.detail?.row.weekend_id).toBe("2026-11-14");
    expect(t.detail?.row.verify.g?.calculation).toBe("g = 118.80 / 120.00 − 1 = −1.00 %");
    // Selected and extreme-event weekends keep their verification in the list.
    expect(Object.keys(t.weekends[0].verify)).toEqual(["m", "g", "r"]);
    expect(Object.keys(t.weekends[1].verify)).toEqual(["m", "g", "r"]);
    const plain = await buildTicker({ status: status("snapshot"), snapshot: snap }, { ticker: "NVDAx", obs: "sun19", weekend: null });
    if (!plain.ok) throw new Error(plain.body.message);
    expect(plain.body.weekends[1].verify).toEqual({});
    expect(plain.body.detail).toBeNull();
    for (const s of t.detail!.series) for (const id of s.receipt_ids) expect(t.receipts.some((r) => r.id === id)).toBe(true);
  });

  it("404s on a ticker or weekend that is not recorded", async () => {
    const a = await buildTicker({ status: status("snapshot"), snapshot: snap }, { ticker: "SPYx", obs: "sun19", weekend: null });
    expect(a.ok ? 200 : a.status).toBe(404);
    const b = await buildTicker({ status: status("snapshot"), snapshot: snap }, { ticker: "TSLAx", obs: "sun19", weekend: "2026-11-14" });
    expect(b.ok ? 200 : b.status).toBe(404);
  });

  it("measures another observation time (Saturday 12:00 ET)", async () => {
    const res = await buildTicker({ status: status("snapshot"), snapshot: snap }, { ticker: "TSLAx", obs: "sat12", weekend: null });
    if (!res.ok) throw new Error(res.body.message);
    // P_obs Sat 12:00 ET = 17:00Z: the last trade is Friday 20:55 (> 60 min) → stale.
    expect(res.body.observation.id).toBe("sat12");
    expect(res.body.weekends[0]).toMatchObject({ status: "excluded", exclusions: ["stale_p_obs"], coverage_note: null });
  });
});

describe("buildHealth", () => {
  it("reports the mode and the snapshot, without a key", async () => {
    const h = await buildHealth({ status: status("snapshot"), snapshot: snap });
    expect(h).toMatchObject({ ok: true, mode: { requested: "snapshot", effective: "snapshot", has_key: false }, plan: null });
    expect(h.snapshot).toEqual({ available: true, date: "2026-12-03", entries: snap.entries.length, weekends: 2, tickers: ["TSLAx", "NVDAx"] });
  });

  it("says a key is configured without ever returning it", async () => {
    const h = await buildHealth({ status: status("auto", true), snapshot: snap });
    expect(h.mode).toMatchObject({ requested: "auto", effective: "live", has_key: true });
    expect(h.plan).toBe("pro");
    const json = JSON.stringify(h);
    expect(json).not.toContain(FAKE_KEY);
    expect(json).not.toMatch(/CG-[A-Za-z0-9]/);
    const board = await buildBoard({ status: status("auto", true), snapshot: snap }, { weekend: null, obs: "sun19" });
    expect(JSON.stringify(board)).not.toContain(FAKE_KEY);
  });

  it("is not ok without a snapshot in snapshot mode", async () => {
    const h = await buildHealth({ status: status("snapshot"), snapshot: null });
    expect(h.ok).toBe(false);
    expect(h.snapshot.available).toBe(false);
  });
});

describe("observed cost (B1)", () => {
  it("board rows carry the cost of both windows, the net result per size and verification with page receipts", async () => {
    const res = await buildBoard({ status: status("snapshot"), snapshot: snap }, { weekend: "2026-11-21", obs: "sun19" });
    if (!res.ok) throw new Error(res.body.message);
    const b = res.body;
    const nvda = b.rows.find((r) => r.ticker === "NVDAx")!;
    const cost = nvda.cost!;
    expect(cost.pool).toBe(POOL_A);
    expect(cost.fee).toMatchObject({ pool: POOL_A, pool_fee_percentage: 0.04 });
    expect(cost.fee.receipt_ids).toEqual([`pool-${POOL_A}`]);
    expect(cost.weekend?.buckets.map((x) => x.bucket)).toEqual(["0-1k", "1k-5k", "5k-25k", "25k+"]);
    const wk = cost.weekend!.buckets[1];
    expect(wk).toMatchObject({ label: "$1k–5k", n_buys: 6, n_sells: 6, matched_buys: 5, matched_sells: 5, status: "ok" });
    expect(wk.spread).toBeCloseTo(0.002, 12);
    expect(wk.cost).toBeCloseTo(0.001, 12);
    expect(cost.monday_open!.buckets[1].cost).toBeCloseTo(0.002, 12);
    expect(cost.weekend!.buckets[0]).toMatchObject({ status: "insufficient_trades", spread: null });

    // r_net for $1k–5k, by hand; $0–1k has no cost this weekend nor a ticker median → null, never invented.
    const r = 240 / 210 - 1;
    const net = cost.net.find((n) => n.bucket === "1k-5k")!;
    expect(net).toMatchObject({ side: "buy_weekend", entry_source: "this_weekend", exit_source: "this_weekend" });
    expect(net.gross).toBeCloseTo(r, 12);
    expect(net.net).toBeCloseTo(((1 + r) * (1 - 0.002)) / 1.001 - 1, 9);
    expect(cost.net.find((n) => n.bucket === "0-1k")).toMatchObject({ entry_cost: null, entry_source: null, net: null });

    // Verification: cost and net with their receipts (no file: the trade bodies are not stored).
    expect(Object.keys(cost.verify).sort()).toEqual(["cost.monday_open.1k-5k", "cost.weekend.1k-5k", "net.1k-5k"]);
    const v = cost.verify["cost.weekend.1k-5k"];
    expect(v.value).toBeCloseTo(0.001, 12);
    expect(v.calculation).toBe("cost = max(0, (+0.200 % + 0.200 %) / 2 / 2) = 0.100 %");
    expect(v.notes.join(" ")).toContain("not stored");
    expect(cost.verify["net.1k-5k"].calculation).toBe("r_net = (1 + 14.286 %) · (1 − 0.200 %) / (1 + 0.100 %) − 1 = +13.943 %");
    for (const id of [...cost.weekend!.receipt_ids, ...cost.monday_open!.receipt_ids]) {
      const rc = b.receipts.find((x) => x.id === id)!;
      expect(rc).toMatchObject({ source: "coingecko", origin: "snapshot", status: 200 });
      expect(rc.file).toBeUndefined();
      expect(rc.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(b.receipts.some((x) => x.id === `pool-${POOL_A}`)).toBe(true);

    // TSLAx: weekend window only → no exit cost, no net result; no fee recorded for its pool.
    const tsla = b.rows.find((r) => r.ticker === "TSLAx")!.cost!;
    expect(tsla.monday_open).toBeNull();
    expect(tsla.weekend!.buckets[0].status).toBe("ok");
    expect(tsla.net.every((n) => n.net === null)).toBe(true);
    expect(tsla.fee).toMatchObject({ pool_fee_percentage: null, receipt_ids: [] });
    expect(tsla.fee.note).toContain("no fee");

    // Per ticker: medians over the usable weekends with trade windows (NVDAx: 2 usable, 1 recorded); verify only for the weekend window.
    const cs = b.stats.cost_by_ticker.NVDAx;
    expect(cs).toMatchObject({ ticker: "NVDAx", weekends_usable: 2, weekends_recorded: 1 });
    expect(cs.windows.weekend.buckets[1]).toMatchObject({ label: "$1k–5k", n: 1, insufficient: 0 });
    expect(cs.windows.weekend.buckets[1].median_cost).toBeCloseTo(0.001, 12);
    expect(cs.windows.weekend.buckets[0]).toMatchObject({ n: 0, insufficient: 1, median_cost: null });
    expect(Object.keys(cs.verify).every((k) => k.startsWith("weekend."))).toBe(true);
    const mv = cs.verify["weekend.1k-5k"];
    expect(mv.sample).toMatchObject({ n: 1, excluded: 0, small_sample: true });
    expect(mv.sources[0]).toMatchObject({ endpoint: "/onchain/networks/solana/pools/{pool}/trades/range", responses: 1, snapshot_date: "2026-12-03" });
    expect(cs.pool_fees.map((f) => f.pool)).toEqual([POOL_A]);

    // No trader address field anywhere in the response.
    const text = JSON.stringify(b);
    expect(text).not.toContain("tx_from_address");
    expect(text).not.toContain("tx_hash");
  });

  it("ticker: cost summary for both windows; cost detail only on the selected weekend; no cost at other observation times", async () => {
    const res = await buildTicker({ status: status("snapshot"), snapshot: snap }, { ticker: "NVDAx", obs: "sun19", weekend: "2026-11-14" });
    if (!res.ok) throw new Error(res.body.message);
    const t = res.body;
    expect(t.cost?.weekends_recorded).toBe(1);
    expect(Object.keys(t.cost!.verify)).toContain("monday_open.1k-5k");
    const w21 = t.weekends.find((w) => w.weekend_id === "2026-11-21")!;
    expect(w21.cost?.weekend?.receipt_ids).toEqual([]);
    expect(w21.cost?.verify).toEqual({});
    expect(w21.cost?.net.find((n) => n.bucket === "1k-5k")?.net).not.toBeNull();
    // 2026-11-14 is measured on pool B and has no trade windows: no cost.
    expect(t.weekends.find((w) => w.weekend_id === "2026-11-14")!.cost).toBeNull();

    const sel = await buildTicker({ status: status("snapshot"), snapshot: snap }, { ticker: "NVDAx", obs: "sun19", weekend: "2026-11-21" });
    if (!sel.ok) throw new Error(sel.body.message);
    expect(Object.keys(sel.body.detail!.row.cost!.verify)).toContain("net.1k-5k");
    for (const id of sel.body.detail!.row.cost!.weekend!.receipt_ids) expect(sel.body.receipts.some((r) => r.id === id)).toBe(true);

    const sat = await buildTicker({ status: status("snapshot"), snapshot: snap }, { ticker: "NVDAx", obs: "sat12", weekend: null });
    if (!sat.ok) throw new Error(sat.body.message);
    expect(sat.body.weekends.every((w) => w.cost === null)).toBe(true);
    // The ticker summary is always about the Sunday 19:00 ET windows.
    expect(sat.body.cost?.weekends_recorded).toBe(1);
  });
});
