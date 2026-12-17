// Builders of the internal API responses (A6). Server only; the route handlers add caching and HTTP status.
//
// Each builder takes the data-source status (for `mode`) and the GapData of the snapshot, so tests can build
// responses from a fixture snapshot without environment variables.
import "server-only";

import type { DataSourceStatus } from "../data/source";
import { OBSERVATION_POINTS, observationTime, weekendFor, type ObservationPoint } from "../gap/calendar";
import { EXTREME_EVENT_BADGE, extremeEventsFor, findExtremeEvent, type ExtremeEvent } from "../gap/events";
import { EXCLUSION_LABELS, type WeekendObservation } from "../gap/metrics";
import type { PointKind, PricePoint } from "../gap/points";
import { aggregateVariants, summarizeVariants, type GapStats, type GapStatsVariants } from "../gap/stats";
import { KNOWN_SOLANA_TOKENS, type UniverseEntry } from "../data/universe";
import { gapDataFor, universeOrder, weekendInfo, type Criterion, type GapData } from "./gap-data";
import {
  API_VERSION,
  ONCHAIN_ATTRIBUTION,
  type ApiError,
  type ApiMode,
  type ApiReceipt,
  type BoardResponse,
  type CriterionComparison,
  type ExtremeEventView,
  type HealthResponse,
  type ObservationInfo,
  type CostStatsView,
  type PointView,
  type StatsBlock,
  type StrictView,
  type TickerResponse,
  type TickerSummary,
  type VerifySourceSummary,
  type WeekendDetail,
  type WeekendRow,
} from "./types";
import { metricVerification, variantVerifications } from "./verify";
import { costMedians, costStats, rowCost, type CostMedians } from "./cost";
import type { Snapshot } from "../data/snapshot";

export type ApiResult<T> = { ok: true; body: T } | { ok: false; status: number; body: ApiError };

export interface BuildContext {
  status: DataSourceStatus;
  snapshot: Snapshot | null;
  /** Clock (tests). */
  now?: () => Date;
}

export function apiMode(status: DataSourceStatus): ApiMode {
  return {
    requested: status.requested,
    effective: status.effective,
    has_key: status.hasKey,
    fallback_reason: status.fallbackReason,
    history: "snapshot",
    snapshot_date: status.snapshotDate,
  };
}

function fail(status: number, error: ApiError["error"], message: string, available?: string[]): ApiResult<never> {
  return { ok: false, status, body: { api: API_VERSION, error, message, ...(available ? { available } : {}) } };
}

const NO_SNAPSHOT_MESSAGE =
  "No recorded snapshot is available (SNAPSHOT_DIR, default data/snapshot/latest). Set COINGECKO_PRO_API_KEY in .env, run `npm run snapshot` and restart the app.";

// ---------------------------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------------------------

export function pointView(p: PricePoint): PointView {
  return {
    kind: p.kind,
    status: p.status,
    price: p.price,
    ref_at: p.refStartIso,
    last_trade_at: p.lastTradeStart !== null ? new Date(p.lastTradeStart * 1000).toISOString() : null,
    age_min: p.ageMin,
    limit_min: p.limitMin,
  };
}

function strictView(o: WeekendObservation): StrictView {
  return { status: o.status, exclusions: [...o.exclusions], pool: o.pool, metrics: { ...o.metrics } };
}

function sameMeasurement(a: WeekendObservation, b: WeekendObservation): boolean {
  return JSON.stringify(strictView(a)) === JSON.stringify(strictView(b));
}

export function eventView(e: ExtremeEvent): ExtremeEventView {
  return { id: e.id, badge: EXTREME_EVENT_BADGE, label: e.label, sources: e.sources.map((s) => ({ ...s })), verified_at: e.verifiedAt };
}

const STALE = new Set(["stale_c_fri", "stale_p_obs", "stale_o_mon"]);

/**
 * Lower-volume pools that traded but were not stored, when they could have priced an excluded weekend at a
 * non-default observation time (the snapshot stores only what the Sunday 19:00 ET observation needs). 0 otherwise.
 */
export function unstoredFresherPools(data: GapData, o: WeekendObservation): number {
  if (o.observation === "sun19" || o.status !== "excluded" || !o.exclusions.some((x) => STALE.has(x)) || o.ticker === null) return 0;
  const idx = data.indexEntry(o.ticker, o.weekendId);
  return idx ? idx.candidates.filter((c) => !c.stored && c.volume_usd > 0).length : 0;
}

class ReceiptBag {
  private readonly map = new Map<string, ApiReceipt>();
  add(list: ApiReceipt[]): string[] {
    for (const r of list) this.map.set(r.id, r);
    return list.map((r) => r.id);
  }
  list(): ApiReceipt[] {
    return [...this.map.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
}

function buildRow(
  data: GapData,
  entry: UniverseEntry,
  o: WeekendObservation,
  strict: WeekendObservation,
  bag: ReceiptBag,
  cost: { medians: CostMedians | null; detail: boolean },
): WeekendRow {
  const ticker = entry.ticker;
  const receiptIds = o.pool ? bag.add(data.windowEntries(ticker, o.weekendId, o.pool).map((e) => data.receipt(e))) : [];
  const info = o.pool ? data.poolInfo(ticker, o.pool) : null;
  const idx = data.indexEntry(ticker, o.weekendId);
  const stored = new Set(data.series(ticker, o.weekendId).map((s) => s.pool));
  const event = findExtremeEvent(ticker, o.weekendId);

  let coverage: string | null = null;
  const unstored = unstoredFresherPools(data, { ...o, ticker });
  if (unstored > 0) {
    coverage = `The snapshot stores the pools needed for the Sunday 19:00 ET observation; ${unstored} lower-volume pool(s) were not stored, so a fresher pool at this observation time cannot be ruled out.`;
  }

  const verify: WeekendRow["verify"] = {};
  for (const metric of ["m", "g", "r"] as const) {
    const v = metricVerification(o, metric, receiptIds, `${ticker}.${o.weekendId}.${o.observation}`);
    if (v) verify[metric] = v;
  }

  // Pools listed in windows.json but not stored also appear, as quality-control context.
  const candidates: WeekendRow["candidates"] = o.candidates.map((c) => ({
    pool: c.pool,
    rank: c.rank,
    volume_usd: c.volumeUsd,
    status: c.status,
    exclusions: [...c.exclusions],
    g: c.g,
    measured: c.chosen,
    stored: stored.has(c.pool),
  }));
  for (const c of idx?.candidates ?? []) {
    if (c.stored || c.volume_usd <= 0 || candidates.some((x) => x.pool === c.pool)) continue;
    candidates.push({ pool: c.pool, rank: c.rank, volume_usd: c.volume_usd, status: c.status, exclusions: [...c.exclusions], g: c.g, measured: false, stored: false });
  }
  candidates.sort((a, b) => a.rank - b.rank);

  return {
    ticker,
    underlying: entry.underlying,
    weekend_id: o.weekendId,
    observation: o.observation,
    status: o.status,
    exclusions: [...o.exclusions],
    exclusion_labels: o.exclusions.map((x) => EXCLUSION_LABELS[x]),
    pool: o.pool
      ? {
          address: o.pool,
          name: info?.name ?? null,
          dex: info?.dex ?? null,
          rank: o.poolRank,
          window_volume_usd: o.poolVolumeUsd,
          reserve_usd_today: info?.reserveUsd ?? null,
          top_pool: o.topPool,
          fallback: o.fallbackPool,
        }
      : null,
    points: o.points
      ? (Object.fromEntries((["c_fri", "p_obs", "o_mon"] as const).map((k) => [k, pointView(o.points![k])])) as Record<PointKind, PointView>)
      : null,
    metrics: { ...o.metrics },
    path: o.path
      ? {
          low: o.path.low,
          low_at: o.path.lowAtIso,
          high: o.path.high,
          high_at: o.path.highAtIso,
          m_low: o.path.mLow,
          m_high: o.path.mHigh,
          traded_candles: o.path.tradedCandles,
        }
      : null,
    candidates,
    extreme_event: event ? eventView(event) : null,
    strict: sameMeasurement(o, strict) ? null : strictView(strict),
    coverage_note: coverage,
    receipt_ids: receiptIds,
    verify,
    // The trade windows sit around Sunday 19:00 ET: they are the entry cost of that observation time only.
    cost: o.observation === "sun19" ? rowCost(data, o, cost.medians, bag, cost.detail) : null,
  };
}

/** Usable weekends of a ticker at Sunday 19:00 ET, default criterion: the sample of its cost figures. */
function costSample(data: GapData, ticker: string): WeekendObservation[] {
  return data.observations(ticker, "sun19", "default").filter((o) => o.status === "usable");
}

// ---------------------------------------------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------------------------------------------

function compare(defaults: readonly WeekendObservation[], stricts: readonly WeekendObservation[], nDefault: number, nStrict: number): CriterionComparison {
  const strictBy = new Map(stricts.map((o) => [`${o.ticker}|${o.weekendId}`, o]));
  const changed: CriterionComparison["changed"] = [];
  for (const d of defaults) {
    const s = strictBy.get(`${d.ticker}|${d.weekendId}`);
    if (s && !sameMeasurement(d, s)) changed.push({ ticker: d.ticker ?? "", weekend_id: d.weekendId, default: strictView(d), strict: strictView(s) });
  }
  changed.sort((a, b) => (a.weekend_id === b.weekend_id ? a.ticker.localeCompare(b.ticker) : a.weekend_id < b.weekend_id ? -1 : 1));
  const differs = changed.length > 0;
  const summary = differs
    ? `The strict criterion (always the top-volume pool) changes ${changed.length} weekend(s): n = ${nStrict} instead of ${nDefault}; the default measures a fresher lower-volume pool when the top pool had no recent trade.`
    : `The strict criterion gives the same measurement on every weekend (n = ${nDefault}).`;
  return { differs, summary, n_default: nDefault, n_strict: nStrict, changed };
}

function sourceSummary(data: GapData, observations: readonly WeekendObservation[], detail: string | null): VerifySourceSummary {
  const s = data.windowSources(observations);
  return { ...s, snapshot_date: data.snapshot.date, manifest: data.manifestPath(), detail };
}

function statsBlock<S extends GapStats>(
  data: GapData,
  def: GapStatsVariants<S>,
  strict: GapStatsVariants<S>,
  defaultObs: readonly WeekendObservation[],
  strictObs: readonly WeekendObservation[],
  scope: string,
  detail: string | null,
): StatsBlock<S> {
  const notes = [`${ONCHAIN_ATTRIBUTION}. Snapshot recorded on ${data.snapshot.date}.`];
  return {
    default: def,
    strict,
    comparison: compare(defaultObs, strictObs, def.all.n, strict.all.n),
    verify: {
      ...variantVerifications(def, { criterion: "default", scope, sources: [sourceSummary(data, defaultObs, detail)], notes }),
      ...variantVerifications(strict, { criterion: "strict", scope, sources: [sourceSummary(data, strictObs, detail)], notes }),
    },
  };
}

function observationInfo(obs: ObservationPoint, weekendId: string | null): ObservationInfo {
  return { id: obs, label: OBSERVATION_POINTS[obs].label, at: weekendId ? observationTime(weekendFor(weekendId), obs).toISOString() : null };
}

function tickerSummary(e: UniverseEntry): TickerSummary {
  const name = KNOWN_SOLANA_TOKENS[e.ticker]?.mint === e.mint ? KNOWN_SOLANA_TOKENS[e.ticker].name : null;
  return { ticker: e.ticker, underlying: e.underlying, name, mint: e.mint, rwa_id: e.rwaId, asset_type: e.assetType };
}

// ---------------------------------------------------------------------------------------------------------------
// /api/board
// ---------------------------------------------------------------------------------------------------------------

export async function buildBoard(ctx: BuildContext, params: { weekend: string | null; obs: ObservationPoint }): Promise<ApiResult<BoardResponse>> {
  if (!ctx.snapshot) return fail(503, "no_snapshot", NO_SNAPSHOT_MESSAGE);
  const data = await gapDataFor(ctx.snapshot);
  const weekends = data.allWeekends();
  if (weekends.length === 0) return fail(503, "no_snapshot", "The snapshot has no recorded weekend windows.");
  const latest = weekends[weekends.length - 1];
  const weekendId = params.weekend ?? latest;
  if (!weekends.includes(weekendId)) {
    return fail(404, "weekend_not_recorded", `Weekend ${weekendId} is not in the snapshot of ${data.snapshot.date}.`, [...weekends].reverse());
  }

  const bag = new ReceiptBag();
  const tickers = data.tickers();
  const rows: WeekendRow[] = [];
  const byTickerDefault: Record<string, WeekendObservation[]> = {};
  const byTickerStrict: Record<string, WeekendObservation[]> = {};
  const byTicker: Record<string, GapStatsVariants> = {};
  const costByTicker: Record<string, CostStatsView> = {};
  for (const e of tickers) {
    const def = data.observations(e.ticker, params.obs, "default");
    const strict = data.observations(e.ticker, params.obs, "strict");
    byTickerDefault[e.ticker] = def;
    byTickerStrict[e.ticker] = strict;
    byTicker[e.ticker] = summarizeVariants(def, { ticker: e.ticker });
    const sample = costSample(data, e.ticker);
    const cs = costStats(data, e.ticker, sample, bag, ["weekend"]);
    if (cs) costByTicker[e.ticker] = cs;
    const i = def.findIndex((o) => o.weekendId === weekendId);
    if (i !== -1) rows.push(buildRow(data, e, def[i], strict[i], bag, { medians: costMedians(data, e.ticker, sample), detail: true }));
  }
  rows.sort((a, b) => universeOrder(a.ticker) - universeOrder(b.ticker));

  const allDefault = Object.values(byTickerDefault).flat();
  const allStrict = Object.values(byTickerStrict).flat();
  const label = OBSERVATION_POINTS[params.obs].label;
  const aggregate = statsBlock(
    data,
    aggregateVariants(byTickerDefault),
    aggregateVariants(byTickerStrict),
    allDefault,
    allStrict,
    `${tickers.length} tickers pooled, ${label}`,
    `/api/ticker/{ticker}?obs=${params.obs}`,
  );
  const now = (ctx.now ?? (() => new Date()))();
  return {
    ok: true,
    body: {
      api: API_VERSION,
      kind: "board",
      mode: apiMode(ctx.status),
      snapshot_date: data.snapshot.date,
      generated_at: now.toISOString(),
      attribution: ONCHAIN_ATTRIBUTION,
      observation: observationInfo(params.obs, weekendId),
      weekend: weekendInfo(weekendFor(weekendId)),
      weekends: [...weekends].reverse().map((id) => {
        const w = weekendFor(id);
        return { id, close_date: w.closeDate, open_date: w.openDate, long: w.long };
      }),
      default_weekend: latest,
      tickers: tickers.map(tickerSummary),
      rows,
      stats: { aggregate, by_ticker: byTicker, cost_by_ticker: costByTicker },
      receipts: bag.list(),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// /api/ticker/[symbol]
// ---------------------------------------------------------------------------------------------------------------

export async function buildTicker(
  ctx: BuildContext,
  params: { ticker: string; obs: ObservationPoint; weekend: string | null },
): Promise<ApiResult<TickerResponse>> {
  if (!ctx.snapshot) return fail(503, "no_snapshot", NO_SNAPSHOT_MESSAGE);
  const data = await gapDataFor(ctx.snapshot);
  const entry = data.entry(params.ticker);
  const recorded = data.weekendsFor(params.ticker);
  if (!entry || recorded.length === 0) return fail(404, "unknown_ticker", `${params.ticker} is not in the snapshot of ${data.snapshot.date}.`);
  if (params.weekend !== null && !recorded.includes(params.weekend)) {
    return fail(404, "weekend_not_recorded", `Weekend ${params.weekend} is not recorded for ${params.ticker}.`, [...recorded].reverse());
  }

  const bag = new ReceiptBag();
  const def = data.observations(params.ticker, params.obs, "default");
  const strict = data.observations(params.ticker, params.obs, "strict");
  const sample = costSample(data, params.ticker);
  const medians = costMedians(data, params.ticker, sample);
  // The history table does not need the per-row verification (it would triple the payload); the selected weekend
  // (`detail.row`) and the extreme-event weekends keep it. Cost detail (page receipts, cost verification) only for
  // the selected weekend.
  const full = def
    .map((o, i) => buildRow(data, entry, o, strict[i], bag, { medians, detail: o.weekendId === params.weekend }))
    .reverse();
  const keepVerify = (r: WeekendRow) => r.weekend_id === params.weekend || r.extreme_event !== null;
  const rows = full.map((r) => (keepVerify(r) ? r : { ...r, verify: {} }));
  const label = OBSERVATION_POINTS[params.obs].label;
  const stats = statsBlock(
    data,
    summarizeVariants(def, { ticker: params.ticker }),
    summarizeVariants(strict, { ticker: params.ticker }),
    def,
    strict,
    `${params.ticker}, ${label}`,
    "weekends[].receipt_ids in this response",
  );

  const chartSeries = (timeframe: "day" | "hour") => {
    const h = data.history(params.ticker, timeframe);
    return h ? { pool: h.pool, timeframe, candles: h.candles, receipt_ids: bag.add(h.entries.map((e) => data.receipt(e))) } : null;
  };
  const rwa = data.rwaMarketChart(entry.rwaId);

  let detail: WeekendDetail | null = null;
  if (params.weekend !== null) {
    const i = def.findIndex((o) => o.weekendId === params.weekend);
    const o = def[i];
    const row = full.find((r) => r.weekend_id === params.weekend)!;
    const rank = new Map(o.candidates.map((c) => [c.pool, c.rank]));
    const w = weekendFor(params.weekend);
    const series = data
      .series(params.ticker, params.weekend)
      .map((s) => ({
        pool: s.pool,
        rank: rank.get(s.pool) ?? null,
        measured: s.pool === o.pool,
        candles: [...s.candles],
        receipt_ids: bag.add(data.windowEntries(params.ticker, params.weekend!, s.pool).map((e) => data.receipt(e))),
      }))
      .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
    const first = data.firstCandle(params.ticker, params.weekend);
    const until = data.series(params.ticker, params.weekend)[0]?.dataUntil;
    detail = {
      weekend: weekendInfo(w),
      row,
      series,
      window: {
        from: first !== null ? new Date(first * 1000).toISOString() : w.tClose.toISOString(),
        until: until ? new Date(until * 1000).toISOString() : w.tOpen.toISOString(),
      },
    };
  }

  const now = (ctx.now ?? (() => new Date()))();
  return {
    ok: true,
    body: {
      api: API_VERSION,
      kind: "ticker",
      mode: apiMode(ctx.status),
      snapshot_date: data.snapshot.date,
      generated_at: now.toISOString(),
      attribution: ONCHAIN_ATTRIBUTION,
      observation: observationInfo(params.obs, params.weekend),
      ticker: {
        ...tickerSummary(entry),
        pools: entry.pools.map((p) => ({ address: p.pool, name: p.name, dex: p.dex, reserve_usd_today: p.reserveUsd, created_at: p.createdAt, quote: p.quoteSymbol })),
      },
      weekends: rows,
      stats,
      extreme_events: extremeEventsFor(params.ticker).map(eventView),
      chart: { hourly: chartSeries("hour"), daily: chartSeries("day") },
      rwa_market_chart: rwa ? { rwa_id: entry.rwaId, prices: rwa.prices, receipt_ids: bag.add([data.receipt(rwa.entry)]) } : null,
      detail,
      cost: costStats(data, params.ticker, sample, bag),
      receipts: bag.list(),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// /api/health
// ---------------------------------------------------------------------------------------------------------------

export async function buildHealth(ctx: BuildContext): Promise<HealthResponse> {
  let snapshot: HealthResponse["snapshot"] = { available: false, date: null, entries: 0, weekends: 0, tickers: [] };
  if (ctx.snapshot) {
    try {
      const data = await gapDataFor(ctx.snapshot);
      snapshot = {
        available: true,
        date: ctx.snapshot.date,
        entries: ctx.snapshot.entries.length,
        weekends: data.allWeekends().length,
        tickers: data.tickers().map((e) => e.ticker),
      };
    } catch {
      snapshot = { available: false, date: ctx.snapshot.date, entries: ctx.snapshot.entries.length, weekends: 0, tickers: [] };
    }
  }
  const mode = apiMode(ctx.status);
  return {
    api: API_VERSION,
    ok: snapshot.available || mode.effective === "live",
    mode,
    plan: ctx.status.plan,
    snapshot,
    solana: { rpc: ctx.status.solana.rpc },
    checked_at: (ctx.now ?? (() => new Date()))().toISOString(),
  };
}

export type { Criterion };
