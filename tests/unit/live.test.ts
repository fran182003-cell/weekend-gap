/**
 * Live overlay (A12a): lib/live/window.ts, lib/live/build.ts and GET /api/live, with a simulated clock and invented
 * candles. No network and no real key.
 *
 * The fake CoinGecko API answers 5-minute OHLCV requests with the hand-written candles below (round, made-up prices), cut
 * to what the API could have returned at the simulated instant: only candles that had closed by then, at or before
 * `before_timestamp`, at most `limit` of them, newest first. Pools without candles answer 404.
 *
 * - NVDAx, weekend of 2026-11-21 (EST): C_fri 200 (20:55Z); Sat 12:30 ET: last 206 (17:25Z); P_obs (Sun 19:00 ET) 210;
 *   Sun 19:30 ET: last 208 (Mon 00:25Z).
 * - AAPLx, Good Friday 2026-04-03 (EDT): C_fri 150 (Thu 19:55Z); Fri 12:00 ET: last 151 (15:55Z); Mon 08:00 ET: last 153.
 * - GOOGLx, same weekend: the pool with the most volume by Sunday last traded 60 min before the close (stale C_fri), so the
 *   other one is measured: C_fri 120.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ cacheLife: () => {} }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));

import { CgClient } from "@/lib/cg/client";
import { type Snapshot } from "@/lib/data/snapshot";
import { DataSource, resetDataSource, type DataMode } from "@/lib/data/source";
import { resolveUniverse, universeTicker, type Universe, type UniverseEntry } from "@/lib/data/universe";
import { buildLive } from "@/lib/live/build";
import type { LiveResponse, LiveRow } from "@/lib/live/types";
import { closedWindowAt, holidayWindow, livePlan, nextClosedWindow } from "@/lib/live/window";
import { marketStatus, weekendFor } from "@/lib/gap/calendar";
import type { Candle } from "@/lib/gap/points";
import { GET } from "@/app/api/live/route";
import { countingLimiter, fakeSleep } from "./cg-helpers";
import { poolAddress, SAMPLE_DIR, sampleSnapshot } from "./samples";
import { c } from "./gap-fixtures";

// Built at runtime so the repo never contains a string shaped like a CoinGecko key.
const FAKE_KEY = ["CG", "liveTestKeyThatIsNotReal0000"].join("-");

const POOL = {
  nvda: poolAddress("NVDAx", 0),
  nvda2: poolAddress("NVDAx", 1),
  nvda3: poolAddress("NVDAx", 2),
  aapl: poolAddress("AAPLx", 0),
  googlTop: poolAddress("GOOGLx", 0),
  googlFallback: poolAddress("GOOGLx", 1),
  tsla: poolAddress("TSLAx", 0),
  tsla2: poolAddress("TSLAx", 1),
};

const sec = (iso: string) => Date.parse(iso) / 1000;

let snapshot: Snapshot;
let universe: Universe;
/** pool → invented 5-min candles. */
const recorded = new Map<string, Map<number, Candle>>();

function addCandles(pool: string, candles: readonly Candle[]) {
  if (!recorded.has(pool)) recorded.set(pool, new Map());
  const m = recorded.get(pool)!;
  for (const k of candles) if (!m.has(k[0]) || k[5] > m.get(k[0])![5]) m.set(k[0], k);
}

beforeAll(async () => {
  snapshot = sampleSnapshot;
  addCandles(POOL.nvda, [
    c("2026-11-20T20:55:00Z", 200, 1000),
    c("2026-11-21T17:00:00Z", 205, 500),
    c("2026-11-21T17:25:00Z", 206, 400),
    c("2026-11-23T00:00:00Z", 210, 300),
    c("2026-11-23T00:25:00Z", 208, 200),
  ]);
  for (const p of [POOL.nvda2, POOL.nvda3]) addCandles(p, [c("2026-11-20T20:55:00Z", 201, 10), c("2026-11-21T17:20:00Z", 207, 10)]);
  for (const p of [POOL.tsla, POOL.tsla2]) addCandles(p, [c("2026-11-20T20:55:00Z", 400, p === POOL.tsla ? 900 : 90), c("2026-11-21T17:20:00Z", 404, 50)]);
  addCandles(POOL.aapl, [c("2026-04-02T19:55:00Z", 150, 1000), c("2026-04-03T15:55:00Z", 151, 100), c("2026-04-06T11:55:00Z", 153, 100)]);
  addCandles(POOL.googlTop, [c("2026-04-02T18:55:00Z", 119, 1000), c("2026-04-04T15:00:00Z", 125, 9000), c("2026-04-05T11:50:00Z", 126, 100)]);
  addCandles(POOL.googlFallback, [c("2026-04-02T19:55:00Z", 120, 1000), c("2026-04-03T15:50:00Z", 121, 500), c("2026-04-05T11:50:00Z", 122, 100)]);
  universe = await resolveUniverse((req) => snapshot.lookup("coingecko", req.endpoint, req.params)?.data ?? null);
});

afterEach(() => {
  vi.useRealTimers();
  resetDataSource();
});

type Override = { status: number; body?: string } | "network-error";

interface Seen {
  pool: string;
  before: number;
  limit: number;
  auth: boolean;
}

/** Fake CoinGecko over the invented candles, as the API would have answered at `now`. */
function fakeApi(now: Date, overrides: Record<string, Override> = {}) {
  const seen: Seen[] = [];
  const nowSec = now.getTime() / 1000;
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const match = /\/onchain\/networks\/solana\/pools\/([^/]+)\/ohlcv\/minute$/.exec(url.pathname);
    const pool = match?.[1] ?? "";
    const before = Number(url.searchParams.get("before_timestamp"));
    const limit = Number(url.searchParams.get("limit"));
    seen.push({ pool, before, limit, auth: new Headers(init?.headers).get("x-cg-pro-api-key") === FAKE_KEY });
    const o = Object.entries(overrides).find(([p]) => pool.startsWith(p))?.[1];
    if (o === "network-error") throw new TypeError("fetch failed");
    if (o) return new Response(o.body ?? "{}", { status: o.status });
    const store = recorded.get(pool);
    if (!match || !store) return new Response(JSON.stringify({ errors: [{ status: "404", title: "Not Found" }] }), { status: 404 });
    const list = [...store.values()]
      .filter((k) => k[0] + 300 <= nowSec && k[0] <= before)
      .sort((a, b) => b[0] - a[0])
      .slice(0, limit);
    return new Response(JSON.stringify({ data: { id: "x", type: "ohlcv_request_response", attributes: { ohlcv_list: list } }, meta: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch, seen };
}

function entries(...tickers: string[]): Universe {
  return { ...universe, entries: tickers.map((t) => universe.entries.find((e) => e.ticker === t)!) };
}

function source(now: Date, opts: { mode?: DataMode; key?: boolean; overrides?: Record<string, Override> } = {}) {
  const api = fakeApi(now, opts.overrides);
  const client = opts.key === false ? null : new CgClient({ apiKey: FAKE_KEY, fetch: api.fetch, sleep: fakeSleep().sleep, limiter: countingLimiter().limiter });
  const ds = new DataSource({ mode: opts.mode ?? "auto", client, snapshot, rpc: null, cgCacheTtlMs: 60_000 });
  return { ds, seen: api.seen };
}

async function live(nowIso: string, tickers: string[] | Universe, opts: Parameters<typeof source>[1] & { obs?: "sun19" | "sun12" | "sat12" } = {}) {
  const now = new Date(nowIso);
  const { ds, seen } = source(now, opts);
  const u = Array.isArray(tickers) ? entries(...tickers) : tickers;
  const body = await buildLive({ source: ds, snapshot, universe: u, now }, { obs: opts.obs ?? "sun19" });
  return { body, seen, ds, now, u };
}

const row = (body: LiveResponse, ticker: string): LiveRow => body.rows.find((r) => r.ticker === ticker)!;

// ---------------------------------------------------------------------------------------------------------------

describe("windows (pure)", () => {
  it("Saturday: inside the weekend window of 2026-11-21", () => {
    const now = new Date("2026-11-21T17:30:00Z");
    const w = closedWindowAt(now);
    expect(w?.kind).toBe("weekend");
    expect(w?.window.id).toBe("2026-11-21");
    expect(w?.window.tClose.toISOString()).toBe("2026-11-20T21:00:00.000Z");
    expect(w?.window.tOpen.toISOString()).toBe("2026-11-23T14:30:00.000Z");
  });

  it("Good Friday: a long weekend window from Thursday's close", () => {
    const w = closedWindowAt(new Date("2026-04-03T16:00:00Z"));
    expect(w).toMatchObject({ kind: "weekend" });
    expect(w?.window).toMatchObject({ id: "2026-04-04", closeDate: "2026-04-02", openDate: "2026-04-06", long: true });
    expect(w?.window.holidays).toEqual([{ date: "2026-04-03", name: "Good Friday" }]);
  });

  it("Thanksgiving Thursday: a mid-week holiday window (Wed close → Fri open), not a weekend", () => {
    const now = new Date("2026-11-26T17:00:00Z");
    expect(marketStatus(now).phase).toBe("holiday");
    const w = closedWindowAt(now);
    expect(w?.kind).toBe("holiday");
    expect(w?.window).toMatchObject({ id: "2026-11-26", closeDate: "2026-11-25", openDate: "2026-11-27", earlyClose: false });
    expect(w?.window.tClose.toISOString()).toBe("2026-11-25T21:00:00.000Z");
    expect(w?.window.tOpen.toISOString()).toBe("2026-11-27T14:30:00.000Z");
    expect(w?.window.durationHours).toBe(41.5);
    expect(() => holidayWindow("2026-11-25")).toThrow(TypeError); // a trading day
    expect(() => holidayWindow("2026-11-28")).toThrow(TypeError); // a Saturday
  });

  it("Wednesday: open and overnight are not windows; the next window is the weekend, or a mid-week holiday first", () => {
    const open = new Date("2026-12-02T16:00:00Z"); // Wed 11:00 ET
    expect(closedWindowAt(open)).toBeNull();
    expect(closedWindowAt(new Date("2026-12-03T03:00:00Z"))).toBeNull(); // Wed 22:00 ET
    expect(nextClosedWindow(open)).toMatchObject({ kind: "weekend", window: { id: "2026-12-05" } });
    // The day before Thanksgiving: the holiday window starts first (Wed 16:00 ET), before the weekend (early close Fri).
    const next = nextClosedWindow(new Date("2026-11-25T16:00:00Z"));
    expect(next.kind).toBe("holiday");
    expect(next.window.id).toBe("2026-11-26");
    // Good Friday belongs to its weekend: from Wednesday 2026-04-01 the next window is that long weekend.
    expect(nextClosedWindow(new Date("2026-04-01T15:00:00Z"))).toMatchObject({ kind: "weekend", window: { id: "2026-04-04" } });
  });

  it("pages: one page on a normal weekend, a fixed complete page plus the moving one on a long weekend", () => {
    const sat = livePlan(weekendFor("2026-11-21"), sec("2026-11-21T17:32:10Z"));
    expect(sat.anchor).toBe(sec("2026-11-21T17:30:00Z"));
    expect(sat.from).toBe(sec("2026-11-20T20:00:00Z"));
    expect(sat.pages).toEqual([{ before_timestamp: sat.anchor, limit: (sat.anchor - sat.from) / 300 + 1, complete: false }]);
    expect(sat.dataUntil).toBe(sec("2026-11-21T17:32:10Z"));

    // Thu 2026-04-02 19:00Z → Mon 2026-04-06 12:00Z = 89 h = 1068 intervals → 1069 candles → 1000 + 69.
    const mon = livePlan(weekendFor("2026-04-04"), sec("2026-04-06T12:00:00Z"));
    expect(mon.pages).toEqual([
      { before_timestamp: sec("2026-04-06T12:00:00Z"), limit: 69, complete: false },
      { before_timestamp: sec("2026-04-02T19:00:00Z") + 999 * 300, limit: 1000, complete: true },
    ]);
    // Five minutes later only the newest page moves.
    const later = livePlan(weekendFor("2026-04-04"), sec("2026-04-06T12:05:00Z"));
    expect(later.pages[1]).toEqual(mon.pages[1]);
    expect(later.pages[0].limit).toBe(70);
    expect(() => livePlan(weekendFor("2026-04-04"), sec("2026-04-02T19:59:00Z"))).toThrow(RangeError);
  });
});

describe("buildLive: Saturday (weekend window, live data)", () => {
  it("NVDAx: C_fri, latest price and m_now from the candles, with live receipts", async () => {
    const { body, seen } = await live("2026-11-21T17:30:00Z", ["NVDAx", "TSLAx"]);
    expect(body.kind).toBe("live");
    expect(body.live).toMatchObject({ state: "live", reason: null, refresh_after_s: 60 });
    expect(body.live.label).toMatch(/^LIVE · NYSE closed \(weekend\) until Mon 2026-11-23 09:30 ET/);
    expect(body.live.observation).toEqual({ id: "sun19", label: "Sunday 19:00 ET", at: "2026-11-23T00:00:00.000Z" });
    expect(body.market).toMatchObject({ phase: "weekend", closed: true, window: { kind: "weekend", id: "2026-11-21", t_close: "2026-11-20T21:00:00.000Z" } });
    expect(body.market.seconds_to_open).toBe(sec("2026-11-23T14:30:00Z") - sec("2026-11-21T17:30:00Z"));
    expect(body.mode).toMatchObject({ requested: "auto", effective: "live", has_key: true });

    const nvda = row(body, "NVDAx");
    expect(nvda.status).toBe("live");
    expect(nvda.pool?.address).toBe(POOL.nvda);
    expect(nvda.pool?.fallback).toBe(false);
    expect(nvda.c_fri).toMatchObject({ status: "ok", ref_at: "2026-11-20T20:55:00.000Z", price: 200 });
    expect(nvda.p_obs).toMatchObject({ status: "pending", price: null });
    expect(nvda.m).toBeNull();
    expect(nvda.last).toEqual({ price: 206, candle_start: "2026-11-21T17:25:00.000Z", age_min: 5, in_progress: false, stale: false });
    expect(nvda.m_now).toBeCloseTo(206 / 200 - 1, 12);
    expect(nvda.window_status).toBe("pending");
    expect(nvda.verify.m_now?.calculation).toBe("m_now = 206.00 / 200.00 − 1 = +3.00 %");
    expect(nvda.verify.m).toBeUndefined();
    expect(nvda.candidates).toHaveLength(3);
    expect(nvda.candidates.filter((x) => x.chosen).map((x) => x.pool)).toEqual([POOL.nvda]);

    // Receipts: listed once, referenced by id, live origin, the measured pool's pages.
    const ids = new Set(body.receipts.map((r) => r.id));
    expect(nvda.receipt_ids.length).toBe(1);
    for (const id of [...nvda.receipt_ids, ...nvda.verify.m_now!.receipt_ids]) expect(ids.has(id)).toBe(true);
    const rec = body.receipts.find((r) => r.id === nvda.receipt_ids[0])!;
    expect(rec).toMatchObject({ source: "coingecko", origin: "live", endpoint: `/onchain/networks/solana/pools/${POOL.nvda}/ohlcv/minute`, status: 200 });
    expect(rec.params).toMatchObject({ aggregate: 5, before_timestamp: sec("2026-11-21T17:30:00Z"), limit: 259, currency: "usd", token: "base" });
    expect(rec.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(nvda.origin).toBe("live");

    // TSLAx: two pools, one measured.
    const tsla = row(body, "TSLAx");
    expect(tsla.status).toBe("live");
    expect(tsla.candidates).toHaveLength(2);
    expect(tsla.warnings).toEqual([]);

    // One request per candidate pool, never after "now", with the key header, within the API limit.
    expect(seen).toHaveLength(5);
    for (const s of seen) {
      expect(s.before).toBe(sec("2026-11-21T17:30:00Z"));
      expect(s.limit).toBeLessThanOrEqual(1000);
      expect(s.auth).toBe(true);
    }
    expect(JSON.stringify(body)).not.toContain(FAKE_KEY);
  });

  it("caches: a second build in the same minute sends no request", async () => {
    const now = new Date("2026-11-21T17:30:00Z");
    const { ds, seen } = source(now);
    await buildLive({ source: ds, snapshot, universe: entries("NVDAx"), now }, { obs: "sun19" });
    const first = seen.length;
    await buildLive({ source: ds, snapshot, universe: entries("NVDAx"), now }, { obs: "sat12" });
    expect(first).toBe(3);
    expect(seen.length).toBe(first);
  });

  it("Sunday after 19:00 ET: P_obs and m are filled, with their verification", async () => {
    const { body } = await live("2026-11-23T00:30:00Z", ["NVDAx"]);
    const nvda = row(body, "NVDAx");
    expect(nvda.p_obs).toMatchObject({ status: "ok", ref_at: "2026-11-23T00:00:00.000Z", price: 210 });
    expect(nvda.m).toBeCloseTo(210 / 200 - 1, 12);
    expect(nvda.verify.m?.calculation).toBe("m = 210.00 / 200.00 − 1 = +5.00 %");
    expect(nvda.last?.price).toBe(208);
    // With Saturday 12:00 ET as the observation time, P_obs is that candle instead.
    const sat = await live("2026-11-23T00:30:00Z", ["NVDAx"], { obs: "sat12" });
    expect(row(sat.body, "NVDAx").p_obs?.ref_at).toBe("2026-11-21T17:00:00.000Z");
    expect(sat.body.live.observation?.id).toBe("sat12");
  });
});

describe("buildLive: NYSE holidays", () => {
  it("Good Friday (long weekend): C_fri from Thursday's close; fallback pool when the top pool is stale", async () => {
    const { body } = await live("2026-04-03T16:00:00Z", ["AAPLx", "GOOGLx"]);
    expect(body.live.state).toBe("live");
    expect(body.live.label).toMatch(/long weekend/);
    expect(body.market.window).toMatchObject({ kind: "weekend", id: "2026-04-04", long: true, holidays: [{ date: "2026-04-03", name: "Good Friday" }] });

    const aapl = row(body, "AAPLx");
    expect(aapl.pool?.address.startsWith(POOL.aapl)).toBe(true);
    expect(aapl.c_fri).toMatchObject({ status: "ok", ref_at: "2026-04-02T19:55:00.000Z", price: 150 });
    expect(aapl.last).toMatchObject({ price: 151, candle_start: "2026-04-03T15:55:00.000Z" });

    // By Friday noon the pool with the most volume since the close is the one with a fresh close, so it is the top pool (no fallback).
    expect(row(body, "GOOGLx").pool).toMatchObject({ rank: 1, fallback: false });
    expect(row(body, "GOOGLx").pool?.address.startsWith(POOL.googlFallback)).toBe(true);

    // By Easter Sunday the other pool has more volume, but its C_fri is stale: the fallback pool is measured.
    const sun = await live("2026-04-05T12:00:00Z", ["GOOGLx"]);
    const googl = row(sun.body, "GOOGLx");
    expect(googl.pool?.address.startsWith(POOL.googlFallback)).toBe(true);
    expect(googl.pool).toMatchObject({ rank: 2, fallback: true });
    expect(googl.pool?.top_pool?.startsWith(POOL.googlTop)).toBe(true);
    expect(googl.c_fri?.price).toBe(120);
    expect(googl.verify.m_now?.notes.join(" ")).toMatch(/Fallback pool/);
  });

  it("Good Friday weekend on Monday before the open: two pages (the long window passes 1000 candles)", async () => {
    const { body, seen } = await live("2026-04-06T12:00:00Z", ["AAPLx"]);
    const aapl = row(body, "AAPLx");
    expect(aapl.status).toBe("live");
    expect(aapl.c_fri?.price).toBe(150);
    expect(aapl.last?.price).toBe(153);
    const forPool = seen.filter((s) => s.pool.startsWith(POOL.aapl));
    expect(forPool.map((s) => s.limit).sort((a, b) => a - b)).toEqual([69, 1000]);
    expect(aapl.receipt_ids).toHaveLength(2);
  });

  it("Thanksgiving Thursday (mid-week holiday): m_now against Wednesday's close, no P_obs", async () => {
    const pool = "TgivingPoo1111111111111111111111111111111111";
    addCandles(pool, [c("2026-11-25T20:50:00Z", 99, 500), c("2026-11-25T20:55:00Z", 100, 1000), c("2026-11-26T16:50:00Z", 103, 500)]);
    const tsla = universeTicker("TSLAx")!;
    const entry: UniverseEntry = {
      ...tsla,
      mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
      tokenId: null,
      tokenSymbol: null,
      issuer: "xStocks",
      pools: [{ pool, name: "TSLAx / USDC", dex: "test", baseIsMint: true, quoteSymbol: "USDC", stableQuote: true, reserveUsd: 1e6, createdAt: "2025-07-01T00:00:00Z" }],
    };
    const { body } = await live("2026-11-26T17:00:00Z", { minReserveUsd: 50_000, entries: [entry], missing: [] });
    expect(body.market).toMatchObject({ phase: "holiday", closed: true, holiday: "Thanksgiving Day", window: { kind: "holiday", id: "2026-11-26" } });
    expect(body.live.state).toBe("live");
    expect(body.live.observation).toBeNull();
    expect(body.live.label).toMatch(/NYSE holiday \(Thanksgiving Day\)/);
    const r = row(body, "TSLAx");
    expect(r.c_fri).toMatchObject({ status: "ok", price: 100, ref_at: "2026-11-25T20:55:00.000Z" });
    expect(r.last).toEqual({ price: 103, candle_start: "2026-11-26T16:50:00.000Z", age_min: 10, in_progress: false, stale: false });
    expect(r.m_now).toBeCloseTo(0.03, 12);
    expect(r.p_obs).toBeNull();
    expect(r.m).toBeNull();
    expect(r.verify.m).toBeUndefined();
    expect(r.verify.m_now?.calculation).toBe("m_now = 103.00 / 100.00 − 1 = +3.00 %");
  });
});

describe("buildLive: market open, overnight and no live data (no request at all)", () => {
  it("Wednesday 11:00 ET: replay, market open, countdown to Friday 16:00 ET", async () => {
    const { body, seen } = await live("2026-12-02T16:00:00Z", ["NVDAx"]);
    expect(body.live).toMatchObject({ state: "replay", reason: "market_open", observation: null });
    expect(body.live.label).toBe("Market open: the gap is closed. Next window: Fri 2026-12-04 16:00 ET (EST). Showing the recorded Replay.");
    expect(body.market).toMatchObject({ phase: "open", closed: false, window: null, session_close: "2026-12-02T21:00:00.000Z", next_open: null });
    expect(body.market.next_window).toMatchObject({ kind: "weekend", id: "2026-12-05", t_close: "2026-12-04T21:00:00.000Z" });
    expect(body.market.seconds_to_next_window).toBe(53 * 3600);
    expect(body.rows).toEqual([]);
    expect(seen).toHaveLength(0);
  });

  it("Wednesday 22:00 ET: overnight is not a window", async () => {
    const { body, seen } = await live("2026-12-03T03:00:00Z", ["NVDAx"]);
    expect(body.live).toMatchObject({ state: "replay", reason: "market_overnight" });
    expect(body.market).toMatchObject({ phase: "overnight", closed: false, next_open: "2026-12-03T14:30:00.000Z" });
    expect(body.market.seconds_to_open).toBe(11.5 * 3600);
    expect(seen).toHaveLength(0);
  });

  it("Wednesday before Thanksgiving: the next window is the holiday", async () => {
    const { body } = await live("2026-11-25T16:00:00Z", ["NVDAx"]);
    expect(body.market.next_window).toMatchObject({ kind: "holiday", id: "2026-11-26", t_close: "2026-11-25T21:00:00.000Z", t_close_et: "Wed 2026-11-25 16:00 ET (EST)" });
    expect(body.market.seconds_to_next_window).toBe(5 * 3600);
  });

  it("Saturday without a key (auto), in DATA_MODE=snapshot and in live mode without a key: labelled replay", async () => {
    const noKey = await live("2026-11-21T17:30:00Z", ["NVDAx"], { key: false });
    expect(noKey.body.live).toMatchObject({ state: "replay", reason: "no_key" });
    expect(noKey.body.market.closed).toBe(true);
    expect(noKey.body.mode).toMatchObject({ effective: "snapshot", has_key: false, fallback_reason: "no_key" });
    expect(noKey.body.rows).toEqual([]);
    expect(noKey.seen).toHaveLength(0);

    const snap = await live("2026-11-21T17:30:00Z", ["NVDAx"], { mode: "snapshot" });
    expect(snap.body.live).toMatchObject({ state: "replay", reason: "snapshot_mode" });
    expect(snap.body.live.label).toMatch(/DATA_MODE=snapshot/);
    expect(snap.seen).toHaveLength(0);

    const liveNoKey = await live("2026-11-21T17:30:00Z", ["NVDAx"], { mode: "live", key: false });
    expect(liveNoKey.body.live).toMatchObject({ state: "replay", reason: "no_key" });
  });

  it("outside the calendar in code (2028): replay, no market data, no request", async () => {
    const { body, seen } = await live("2028-06-03T17:00:00Z", ["NVDAx"]);
    expect(body.live).toMatchObject({ state: "replay", reason: "calendar_out_of_range" });
    expect(body.market.phase).toBeNull();
    expect(seen).toHaveLength(0);
  });
});

describe("buildLive: failures (codes, never messages)", () => {
  it("rejected key (401): replay with auth_failed, rows carry the code, the key never appears", async () => {
    const { body, ds } = await live("2026-11-21T17:30:00Z", ["NVDAx", "TSLAx"], { overrides: { "": { status: 401, body: `{"error":"bad key ${FAKE_KEY}"}` } } });
    expect(body.live).toMatchObject({ state: "replay", reason: "auth_failed" });
    expect(body.rows.every((r) => r.status === "error" && r.error === "auth_failed")).toBe(true);
    expect(body.receipts).toEqual([]);
    expect(ds.status().fallbackReason).toBe("auth_failed");
    expect(JSON.stringify(body)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(body)).not.toContain("bad key");
  });

  it("one pool rate-limited (429 after retries): the row stays live and says the ranking may be incomplete", async () => {
    const { body } = await live("2026-11-21T17:30:00Z", ["TSLAx"], { overrides: { [POOL.tsla2]: { status: 429 } } });
    const tsla = row(body, "TSLAx");
    expect(tsla.status).toBe("live");
    expect(tsla.warnings).toContain("pool_unavailable");
    expect(tsla.candidates.find((x) => x.pool === POOL.tsla2)).toMatchObject({ error: "rate_limited", rank: null, chosen: false });
  });

  it("every pool of a ticker unreachable or malformed: error row with a code", async () => {
    const bad = JSON.stringify({ data: { attributes: { ohlcv_list: [["x", 1, 1, 1, 1, 1]] } } });
    const { body } = await live("2026-11-21T17:30:00Z", ["NVDAx", "TSLAx"], {
      overrides: { [POOL.nvda]: { status: 200, body: bad }, [POOL.nvda2]: { status: 200, body: bad }, [POOL.nvda3]: { status: 200, body: bad }, [POOL.tsla]: "network-error" },
    });
    const nvda = row(body, "NVDAx");
    expect(nvda).toMatchObject({ status: "error", error: "invalid_body", c_fri: null, last: null, m_now: null, receipt_ids: [] });
    expect(body.live.state).toBe("live"); // other tickers still live
    const tsla = row(body, "TSLAx");
    expect(tsla.candidates.find((x) => x.pool === POOL.tsla)?.error).toBe("network_error");
    expect(JSON.stringify(body)).not.toMatch(/fetch failed|ZodError/);
  });

  it("pool not recorded (404 from the fake API): client_error on that candidate only", async () => {
    const aapl = universe.entries.find((e) => e.ticker === "AAPLx")!;
    const ghost = "NotRecordedPoo1111111111111111111111111111111";
    const u: Universe = { ...universe, entries: [{ ...aapl, pools: [...aapl.pools, { ...aapl.pools[0], pool: ghost, name: "ghost" }] }] };
    const { body } = await live("2026-04-03T16:00:00Z", u);
    const r = row(body, "AAPLx");
    expect(r.status).toBe("live");
    expect(r.candidates.filter((x) => x.error !== null)).toEqual([{ pool: ghost, name: "ghost", rank: null, volume_usd: null, chosen: false, last: null, error: "client_error" }]);
    expect(r.warnings).toEqual(["pool_unavailable"]);
  });
});

describe("GET /api/live", () => {
  const saved = { DATA_MODE: process.env.DATA_MODE, SNAPSHOT_DIR: process.env.SNAPSHOT_DIR, COINGECKO_PRO_API_KEY: process.env.COINGECKO_PRO_API_KEY };

  beforeAll(() => {
    process.env.DATA_MODE = "snapshot";
    process.env.SNAPSHOT_DIR = SAMPLE_DIR;
    delete process.env.COINGECKO_PRO_API_KEY;
    resetDataSource();
  });

  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetDataSource();
  });

  const call = (query = "") => GET(Object.assign(new Request(`http://localhost/api/live${query}`), { nextUrl: new URL(`http://localhost/api/live${query}`) }) as never);

  it("Saturday, snapshot mode without a key: 200, labelled replay, cached 60 s", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-21T17:30:42Z"));
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=60");
    const body = (await res.json()) as LiveResponse;
    expect(body.as_of).toBe("2026-11-21T17:30:00.000Z");
    expect(body.live).toMatchObject({ state: "replay", reason: "snapshot_mode" });
    expect(body.market).toMatchObject({ phase: "weekend", closed: true });
    expect(body.mode).toMatchObject({ requested: "snapshot", effective: "snapshot" });
  });

  it("Wednesday: market open with the next window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-02T16:00:05Z"));
    const body = (await (await call("?obs=sun12")).json()) as LiveResponse;
    expect(body.live.reason).toBe("market_open");
    expect(body.market.next_window?.id).toBe("2026-12-05");
  });

  it("400 for a bad obs, with no-store", async () => {
    const res = await call("?obs=<script>");
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.error).toBe("bad_request");
    expect(JSON.stringify(body)).not.toContain("script");
  });
});
