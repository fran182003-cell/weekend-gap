// Builder of GET /api/live (A12a). Server only; the route adds the clock minute, caching and HTTP status.
//
// While NYSE is closed (weekend window or mid-week holiday) it fetches, for every candidate pool of every ticker, the
// 5-minute candles from t_close − 60 min to now (same request shape as the snapshot windows) and measures the window
// in progress with the same engine as the history (`measureWeekend` with `asOf` = now: volume ranking, fallback pool,
// staleness). Each row gives C_fri, the latest traded price, m_now = last / C_fri − 1 and, after the observation time,
// P_obs and m. While the market is open (or overnight), or without live CoinGecko data (DATA_MODE=snapshot, no key,
// rejected key), it makes no request and answers `live.state = "replay"` with the reason and the next window.
//
// The API key is only used inside lib/cg (through the data source); errors become codes, never messages.
import "server-only";

import { CgError } from "../cg/client";
import type { CgRequest } from "../cg/endpoints";
import { ohlcvCandles } from "../cg/schemas";
import { DataUnavailableError, type CallOptions, type DataSourceStatus, type SourceResult } from "../data/source";
import type { Snapshot } from "../data/snapshot";
import { poolExistsBefore, resolveUniverse, type Universe, type UniverseEntry } from "../data/universe";
import { CalendarRangeError, OBSERVATION_POINTS, formatEt, marketStatus, observationTime, type MarketStatus, type ObservationPoint } from "../gap/calendar";
import { EXCLUSION_LABELS, measureWeekend, relativeChange, type WeekendObservation } from "../gap/metrics";
import { lastTradedCandle, normalizeCandles, type Candle, type PoolSeries } from "../gap/points";
import { apiMode, pointView } from "../api/build";
import { gapDataFor, weekendInfo } from "../api/gap-data";
import { ONCHAIN_ATTRIBUTION, type ApiReceipt, type Verification } from "../api/types";
import { metricVerification, pct, price as fmtPrice } from "../api/verify";
import {
  LIVE_CACHE_SECONDS,
  LIVE_STALE_AFTER_MIN,
  type LiveCandidate,
  type LiveErrorCode,
  type LiveMarket,
  type LivePrice,
  type LiveReason,
  type LiveResponse,
  type LiveRow,
  type LiveStatus,
  type LiveWindow,
} from "./types";
import { closedWindowAt, liveRequest, livePlan, nextClosedWindow, type ClosedWindow, type LivePlan } from "./window";

/** What the builder needs from the data source (`DataSource` satisfies it). */
export interface LiveSource {
  cg<T = unknown>(req: CgRequest, options?: CallOptions): Promise<SourceResult<T>>;
  status(): DataSourceStatus;
}

export interface LiveContext {
  source: LiveSource;
  snapshot: Snapshot | null;
  /** Pool list; default: the recorded universe of the snapshot (no request), else fetched through `source`. */
  universe?: Universe | null;
  /** The instant to compute for (the route passes the start of the clock minute). */
  now: Date;
  /** Wall clock for `generated_at` (default: `now`). */
  clock?: () => Date;
}

/** TTL of the newest page (moves with the clock) and of older, complete pages of a long weekend. */
const NEWEST_PAGE_TTL_MS = LIVE_CACHE_SECONDS * 1000;
const COMPLETE_PAGE_TTL_MS = 6 * 3600 * 1000;
/** The pool list rarely changes; when it must be fetched (no snapshot), keep it for an hour. */
const UNIVERSE_TTL_MS = 3600 * 1000;

const toSec = (d: Date) => Math.floor(d.getTime() / 1000);
const isoOf = (sec: number) => new Date(sec * 1000).toISOString();

// ---------------------------------------------------------------------------------------------------------------
// Market block
// ---------------------------------------------------------------------------------------------------------------

function liveWindow(w: ClosedWindow): LiveWindow {
  return { kind: w.kind, ...weekendInfo(w.window), t_close_et: formatEt(w.window.tClose), t_open_et: formatEt(w.window.tOpen) };
}

function marketBlock(now: Date, status: MarketStatus, current: ClosedWindow | null, next: ClosedWindow): LiveMarket {
  const t = now.getTime();
  const openAt = current ? current.window.tOpen : status.nextOpen;
  return {
    phase: status.phase,
    closed: current !== null,
    holiday: status.holiday,
    session_close: status.sessionClose?.toISOString() ?? null,
    next_open: status.nextOpen?.toISOString() ?? null,
    window: current ? liveWindow(current) : null,
    next_window: liveWindow(next),
    seconds_to_next_window: Math.round((next.window.tClose.getTime() - t) / 1000),
    seconds_to_open: openAt ? Math.round((openAt.getTime() - t) / 1000) : null,
  };
}

const EMPTY_MARKET: LiveMarket = {
  phase: null,
  closed: false,
  holiday: null,
  session_close: null,
  next_open: null,
  window: null,
  next_window: null,
  seconds_to_next_window: null,
  seconds_to_open: null,
};

function replayLabel(reason: LiveReason, market: LiveMarket): string {
  const next = market.next_window ? ` Next window: ${market.next_window.t_close_et}.` : "";
  switch (reason) {
    case "market_open":
      return `Market open: the gap is closed.${next} Showing the recorded Replay.`;
    case "market_overnight":
      return `NYSE is closed between two weekday sessions (no weekend gap).${next} Showing the recorded Replay.`;
    case "snapshot_mode":
      return "Live prices are off (DATA_MODE=snapshot): showing recorded data.";
    case "no_key":
      return "Live prices need a CoinGecko API key on the server: showing recorded data.";
    case "auth_failed":
      return "The CoinGecko API key was rejected: showing recorded data.";
    case "no_universe":
      return "No pool list is available (no snapshot and the API did not answer): showing recorded data.";
    case "calendar_out_of_range":
      return "This date is outside the NYSE calendar in the app (2025–2027): Live mode is off.";
  }
}

function liveLabel(w: ClosedWindow): string {
  const what = w.kind === "holiday" ? `NYSE holiday (${w.window.holidays.map((h) => h.name).join(", ")})` : w.window.long ? "long weekend" : "weekend";
  return `LIVE · NYSE closed (${what}) until ${formatEt(w.window.tOpen)}. Latest 5-minute onchain candles, refreshed every ${LIVE_CACHE_SECONDS} s.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------------------------------------------

/** Error → code. Never the message (it could carry a path or a URL). */
export function liveErrorCode(err: unknown): LiveErrorCode {
  if (err instanceof Error && err.name === "CgError") {
    switch ((err as CgError).kind) {
      case "rate_limited":
        return "rate_limited";
      case "upstream":
        return "upstream_error";
      case "network":
        return "network_error";
      case "auth":
        return "auth_failed";
      case "no_key":
        return "no_key";
      case "client":
        return "client_error";
      case "invalid_body":
        return "invalid_body";
    }
  }
  if (err instanceof Error && err.name === "DataUnavailableError") {
    switch ((err as DataUnavailableError).fallback) {
      case "auth_failed":
        return "auth_failed";
      case "no_key":
        return "no_key";
      case "rate_limited":
        return "rate_limited";
      case "upstream_error":
        return "upstream_error";
      case "network_error":
        return "network_error";
      default:
        return "not_available";
    }
  }
  if (err instanceof Error && err.name === "ZodError") return "invalid_body";
  return "internal_error";
}

interface PoolFetch {
  pool: string;
  name: string | null;
  series: PoolSeries | null;
  receipts: ApiReceipt[];
  origins: Set<"live" | "snapshot">;
  error: LiveErrorCode | null;
}

async function fetchPool(source: LiveSource, ticker: string, pool: UniverseEntry["pools"][number], plan: LivePlan): Promise<PoolFetch> {
  const out: PoolFetch = { pool: pool.pool, name: pool.name, series: null, receipts: [], origins: new Set(), error: null };
  try {
    const results = await Promise.all(
      plan.pages.map((page) => source.cg(liveRequest(pool.pool, page), { ttlMs: page.complete ? COMPLETE_PAGE_TTL_MS : NEWEST_PAGE_TTL_MS })),
    );
    const candles: Candle[] = [];
    results.forEach((r, i) => {
      // The API never returns candles after the anchor; drop any so "now" cannot see the future.
      candles.push(...ohlcvCandles(r.data).filter((c) => c[0] <= plan.anchor));
      out.receipts.push({ id: `live/${ticker}/${pool.pool}/p${i}`, ...r.receipt });
      out.origins.add(r.origin);
    });
    out.series = { pool: pool.pool, label: pool.name, candles: normalizeCandles(candles), dataUntil: plan.dataUntil };
  } catch (err) {
    out.error = liveErrorCode(err);
    out.receipts = [];
  }
  return out;
}

function livePrice(candles: readonly Candle[], anchor: number): LivePrice | null {
  const last = lastTradedCandle(normalizeCandles(candles), anchor);
  if (!last) return null;
  const age = (anchor - last[0]) / 60;
  return { price: last[4], candle_start: isoOf(last[0]), age_min: age, in_progress: last[0] === anchor, stale: age > LIVE_STALE_AFTER_MIN };
}

function nowVerification(ticker: string, o: WeekendObservation, last: LivePrice, mNow: number, receiptIds: string[], asOf: string): Verification | null {
  const c = o.points?.c_fri;
  if (!c || c.price === null) return null;
  const notes = [`Pool ${o.pool} (volume rank ${o.poolRank ?? "?"} in the window so far).`];
  if (o.fallbackPool) notes.push(`Fallback pool: the top-volume pool ${o.topPool} had no recent trade at C_fri.`);
  if (last.in_progress) notes.push("The 5-minute candle containing the current minute is still open: its close is the latest trade so far.");
  if (last.stale) notes.push(`The latest trade is ${last.age_min} min old (more than ${LIVE_STALE_AFTER_MIN} min).`);
  return {
    id: `live.${ticker}.m_now`,
    label: `Live weekend move m_now (${ticker}, ${asOf})`,
    value: mNow,
    unit: "fraction",
    formula: "m_now = P_last / C_fri − 1",
    calculation: `m_now = ${fmtPrice(last.price)} / ${fmtPrice(c.price)} − 1 = ${pct(mNow)}`,
    inputs: [
      {
        name: "P_last",
        value: last.price,
        detail: "close of the latest 5-min candle with volume > 0 at or before now",
        at: last.candle_start,
        receipt_ids: receiptIds,
      },
      {
        name: "C_fri",
        value: c.price,
        detail: `close of the last traded 5-min candle at or before the one starting at t_close − 5 min (reference candle ${c.refStartIso}; last trade ${c.ageMin ?? "?"} min before)`,
        at: c.lastTradeStart !== null ? isoOf(c.lastTradeStart) : null,
        receipt_ids: receiptIds,
      },
    ],
    sample: null,
    receipt_ids: receiptIds,
    sources: [],
    notes,
  };
}

async function liveRow(source: LiveSource, entry: UniverseEntry, w: ClosedWindow, plan: LivePlan, obs: ObservationPoint, asOfSec: number): Promise<{ row: LiveRow; receipts: ApiReceipt[] }> {
  const asOfDate = new Date(asOfSec * 1000);
  const pools = entry.pools.filter((p) => poolExistsBefore(p, asOfDate));
  const fetched = await Promise.all(pools.map((p) => fetchPool(source, entry.ticker, p, plan)));
  const ok = fetched.filter((f) => f.series !== null);
  const failed = fetched.filter((f) => f.error !== null);
  const receipts = fetched.flatMap((f) => f.receipts);
  const origins = new Set(ok.flatMap((f) => [...f.origins]));
  const origin: LiveRow["origin"] = origins.size === 0 ? null : origins.size > 1 ? "mixed" : [...origins][0];

  const base: LiveRow = {
    ticker: entry.ticker,
    underlying: entry.underlying,
    status: "error",
    error: failed[0]?.error ?? (pools.length === 0 ? "not_available" : null),
    pool: null,
    c_fri: null,
    p_obs: null,
    last: null,
    m_now: null,
    m: null,
    path: null,
    window_status: null,
    exclusions: [],
    exclusion_labels: [],
    candidates: fetched.map((f) => ({ pool: f.pool, name: f.name, rank: null, volume_usd: null, chosen: false, last: null, error: f.error })),
    warnings: failed.length > 0 && ok.length > 0 ? ["pool_unavailable"] : [],
    origin,
    receipt_ids: [],
    verify: {},
  };
  if (ok.length === 0) return { row: base, receipts };

  const series = ok.map((f) => f.series!);
  const holiday = w.kind === "holiday";
  const o = measureWeekend(w.window, series, {
    ticker: entry.ticker,
    observation: obs,
    asOf: asOfSec,
    // A holiday window has no weekend observation time: P_obs is not used (and must not move the pool choice).
    ...(holiday ? { limits: { p_obs: Number.POSITIVE_INFINITY } } : {}),
  });

  const candidates: LiveCandidate[] = o.candidates.map((c) => ({
    pool: c.pool,
    name: c.label ?? null,
    rank: c.rank,
    volume_usd: c.volumeUsd,
    chosen: c.chosen,
    last: livePrice(series.find((s) => s.pool === c.pool)?.candles ?? [], plan.anchor),
    error: null,
  }));
  for (const f of failed) candidates.push({ pool: f.pool, name: f.name, rank: null, volume_usd: null, chosen: false, last: null, error: f.error });

  if (!o.pool || !o.points) {
    return { row: { ...base, status: "no_trades", error: null, window_status: o.status, exclusions: [...o.exclusions], exclusion_labels: o.exclusions.map((x) => EXCLUSION_LABELS[x]), candidates }, receipts };
  }

  const measured = ok.find((f) => f.pool === o.pool)!;
  const receiptIds = measured.receipts.map((r) => r.id);
  const last = livePrice(measured.series!.candles, plan.anchor);
  const cFri = o.points.c_fri.status === "ok" ? o.points.c_fri.price : null;
  const mNow = last ? relativeChange(last.price, cFri) : null;
  const info = entry.pools.find((p) => p.pool === o.pool) ?? null;
  const verify: LiveRow["verify"] = {};
  if (last && mNow !== null) {
    const v = nowVerification(entry.ticker, o, last, mNow, receiptIds, isoOf(asOfSec));
    if (v) verify.m_now = v;
  }
  if (!holiday) {
    const v = metricVerification(o, "m", receiptIds, `live.${entry.ticker}.${o.weekendId}.${obs}`);
    if (v) verify.m = v;
  }
  const warnings: LiveRow["warnings"] = [...base.warnings];
  if (last?.stale) warnings.push("stale_price");

  return {
    row: {
      ...base,
      status: "live",
      error: null,
      pool: {
        address: o.pool,
        name: info?.name ?? null,
        dex: info?.dex ?? null,
        rank: o.poolRank,
        window_volume_usd: o.poolVolumeUsd,
        reserve_usd_today: info?.reserveUsd ?? null,
        top_pool: o.topPool,
        fallback: o.fallbackPool,
      },
      c_fri: pointView(o.points.c_fri),
      p_obs: holiday ? null : pointView(o.points.p_obs),
      last,
      m_now: mNow,
      m: holiday ? null : o.metrics.m,
      path: o.path
        ? { low: o.path.low, low_at: o.path.lowAtIso, high: o.path.high, high_at: o.path.highAtIso, m_low: o.path.mLow, m_high: o.path.mHigh, traded_candles: o.path.tradedCandles }
        : null,
      window_status: o.status,
      exclusions: [...o.exclusions],
      exclusion_labels: o.exclusions.map((x) => EXCLUSION_LABELS[x]),
      candidates,
      warnings,
      receipt_ids: receiptIds,
      verify,
    },
    receipts,
  };
}

async function universeFor(ctx: LiveContext): Promise<Universe | null> {
  if (ctx.universe !== undefined) return ctx.universe;
  if (ctx.snapshot) return (await gapDataFor(ctx.snapshot)).universe;
  try {
    return await resolveUniverse(async (req) => {
      try {
        return (await ctx.source.cg(req, { ttlMs: UNIVERSE_TTL_MS })).data;
      } catch {
        return null;
      }
    });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Response
// ---------------------------------------------------------------------------------------------------------------

export async function buildLive(ctx: LiveContext, options: { obs: ObservationPoint }): Promise<LiveResponse> {
  const now = ctx.now;
  const asOfSec = toSec(now);
  const status0 = ctx.source.status();
  const head = {
    api: 1 as const,
    kind: "live" as const,
    as_of: now.toISOString(),
    attribution: ONCHAIN_ATTRIBUTION,
  };
  const respond = (market: LiveMarket, live: LiveStatus, rows: LiveRow[], receipts: ApiReceipt[]): LiveResponse => {
    const status = ctx.source.status();
    return {
      ...head,
      mode: apiMode(status),
      snapshot_date: status.snapshotDate,
      generated_at: (ctx.clock?.() ?? now).toISOString(),
      market,
      live,
      rows,
      receipts: [...receipts].sort((a, b) => a.id.localeCompare(b.id)),
    };
  };
  const replay = (market: LiveMarket, reason: LiveReason, rows: LiveRow[] = [], receipts: ApiReceipt[] = []) =>
    respond(market, { state: "replay", reason, label: replayLabel(reason, market), observation: null, refresh_after_s: LIVE_CACHE_SECONDS }, rows, receipts);

  let status: MarketStatus;
  let current: ClosedWindow | null;
  let next: ClosedWindow;
  try {
    status = marketStatus(now);
    current = closedWindowAt(now, status);
    next = nextClosedWindow(now, status);
  } catch (err) {
    if (err instanceof CalendarRangeError) return replay(EMPTY_MARKET, "calendar_out_of_range");
    throw err;
  }
  const market = marketBlock(now, status, current, next);

  if (!current) return replay(market, status.phase === "open" ? "market_open" : "market_overnight");
  if (status0.requested === "snapshot") return replay(market, "snapshot_mode");
  if (!status0.hasKey) return replay(market, "no_key");
  if (status0.fallbackReason === "auth_failed") return replay(market, "auth_failed");

  const universe = await universeFor(ctx);
  if (!universe || universe.entries.length === 0) return replay(market, "no_universe");

  const plan = livePlan(current.window, asOfSec);
  const built = await Promise.all(universe.entries.map((e) => liveRow(ctx.source, e, current, plan, options.obs, asOfSec)));
  const rows = built.map((b) => b.row);
  const receipts = built.flatMap((b) => b.receipts);

  // The key can be rejected during this build (auto mode then serves the snapshot from here on).
  const after = ctx.source.status();
  if (after.fallbackReason === "auth_failed" || rows.every((r) => r.status === "error" && r.error === "auth_failed")) {
    return replay(market, "auth_failed", rows, receipts);
  }

  const observation =
    current.kind === "weekend"
      ? { id: options.obs, label: OBSERVATION_POINTS[options.obs].label, at: observationTime(current.window, options.obs).toISOString() }
      : null;
  return respond(market, { state: "live", reason: null, label: liveLabel(current), observation, refresh_after_s: LIVE_CACHE_SECONDS }, rows, receipts);
}
