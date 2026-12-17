// Gap data read back from the recorded snapshot (A6): universe, weekend windows, observations per ticker /
// observation time / criterion, and the receipts of every response used. Server only.
//
// Completed weekends always come from the snapshot (design D3): the same hashed bodies in every mode, so the
// statistics are reproducible with `npm run verify-snapshot`. Live data for the weekend in progress is A12.
import "server-only";

import { existsSync, readFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";

import { LRUCache } from "lru-cache";

import type { Receipt } from "../cg/receipt";
import type { Snapshot, SnapshotEntry } from "../data/snapshot";
import { UNIVERSE, minReserveUsd, resolveUniverse, type PoolInfo, type Universe, type UniverseEntry } from "../data/universe";
import { TRADES_INDEX_FILE, tradesKey, type TradesIndex, type TradesIndexEntry } from "../data/trades";
import { WINDOW_INDEX_FILE, WINDOW_META_KIND, windowKey, windowSeries, type WindowIndex, type WindowIndexEntry } from "../data/windows";
import { weekendFor, type MarketWeekend, type ObservationPoint } from "../gap/calendar";
import { computeLowFacts, type LowFacts } from "../gap/low-facts";
import { analyzeSeries, measureAnalyses, type PoolAnalysis, type WeekendObservation } from "../gap/metrics";
import type { Candle, PoolSeries } from "../gap/points";
import type { ApiReceipt } from "./types";

export type Criterion = "default" | "strict";

const WINDOW_ENDPOINT_TEMPLATE = "/onchain/networks/solana/pools/{pool}/ohlcv/minute";

export interface WindowSourceSummary {
  endpoint: string;
  params: Record<string, unknown>;
  responses: number;
  first_fetched_at: string | null;
  last_fetched_at: string | null;
}

/** Gap data read from a recorded snapshot. One instance per snapshot (see `gapDataFor`). */
export class GapData {
  readonly snapshot: Snapshot;
  readonly universe: Universe;
  readonly index: WindowIndex | null;
  /** trades.json (observed cost, B1), or null when the snapshot has none. */
  readonly trades: TradesIndex | null;
  /** `ticker:weekend` → stored 5-minute window entries. */
  private readonly windows = new Map<string, SnapshotEntry[]>();
  /** ticker → recorded weekend ids, oldest first. */
  private readonly weekendsByTicker = new Map<string, string[]>();
  private readonly seriesCache = new LRUCache<string, PoolSeries[]>({ max: 1200 });
  private readonly analysisCache = new LRUCache<string, PoolAnalysis[]>({ max: 1200 });
  private readonly obsCache = new Map<string, WeekendObservation[]>();

  private constructor(snapshot: Snapshot, universe: Universe, index: WindowIndex | null, trades: TradesIndex | null) {
    this.snapshot = snapshot;
    this.universe = universe;
    this.index = index;
    this.trades = trades;
    for (const e of snapshot.entries) {
      if (e.meta?.kind !== WINDOW_META_KIND || e.status !== 200) continue;
      const key = windowKey(String(e.meta.ticker), String(e.meta.weekend));
      this.windows.set(key, [...(this.windows.get(key) ?? []), e]);
    }
    const sets = new Map<string, Set<string>>();
    const add = (ticker: string, weekend: string) => {
      if (!sets.has(ticker)) sets.set(ticker, new Set());
      sets.get(ticker)!.add(weekend);
    };
    for (const key of this.windows.keys()) {
      const [ticker, weekend] = key.split(":");
      add(ticker, weekend);
    }
    // Weekends where pools existed but none traded have no stored body: they are still measured ("no trades").
    for (const entry of Object.values(index?.entries ?? {})) {
      if (entry.candidates.length > 0) add(entry.ticker, entry.weekend);
    }
    for (const [ticker, set] of sets) this.weekendsByTicker.set(ticker, [...set].sort());
  }

  static async open(snapshot: Snapshot): Promise<GapData> {
    const index = readWindowIndex(snapshot.dir);
    const universe = await resolveUniverse((req) => snapshot.lookup("coingecko", req.endpoint, req.params)?.data ?? null, {
      minReserveUsd: index?.min_reserve_usd ?? minReserveUsd(process.env.MIN_RESERVE_USD),
    });
    return new GapData(snapshot, universe, index, readTradesIndex(snapshot.dir));
  }

  /** Universe entries with recorded weekends, in display order. */
  tickers(): UniverseEntry[] {
    return this.universe.entries.filter((e) => (this.weekendsByTicker.get(e.ticker)?.length ?? 0) > 0);
  }

  entry(ticker: string): UniverseEntry | undefined {
    return this.universe.entries.find((e) => e.ticker === ticker);
  }

  weekendsFor(ticker: string): string[] {
    return this.weekendsByTicker.get(ticker) ?? [];
  }

  /** Every recorded weekend id, oldest first. */
  allWeekends(): string[] {
    const all = new Set<string>();
    for (const list of this.weekendsByTicker.values()) for (const w of list) all.add(w);
    return [...all].sort();
  }

  indexEntry(ticker: string, weekendId: string): WindowIndexEntry | null {
    return this.index?.entries[windowKey(ticker, weekendId)] ?? null;
  }

  poolInfo(ticker: string, pool: string): PoolInfo | null {
    return this.entry(ticker)?.pools.find((p) => p.pool === pool) ?? null;
  }

  /** Stored entries of one pool's window pages, page order. */
  windowEntries(ticker: string, weekendId: string, pool?: string): SnapshotEntry[] {
    const list = this.windows.get(windowKey(ticker, weekendId)) ?? [];
    return list
      .filter((e) => pool === undefined || e.meta?.pool === pool)
      .sort((a, b) => Number(a.meta?.page) - Number(b.meta?.page));
  }

  /** The stored 5-minute series of every stored pool (pool id order; the engine ranks them). */
  series(ticker: string, weekendId: string): PoolSeries[] {
    const key = windowKey(ticker, weekendId);
    const hit = this.seriesCache.get(key);
    if (hit) return hit;
    const out: PoolSeries[] = [];
    const byPool = new Map<string, SnapshotEntry[]>();
    for (const e of this.windowEntries(ticker, weekendId)) {
      const pool = String(e.meta?.pool);
      byPool.set(pool, [...(byPool.get(pool) ?? []), e]);
    }
    for (const pool of [...byPool.keys()].sort()) {
      const list = byPool.get(pool)!;
      const until = Number(list[0].meta?.data_until);
      out.push(windowSeries(pool, list.map((e) => this.snapshot.read(e).data), { until }));
    }
    this.seriesCache.set(key, out);
    return out;
  }

  /** Start of the first stored candle of the window (unix s) over the stored pools, or null. */
  firstCandle(ticker: string, weekendId: string): number | null {
    const firsts = this.series(ticker, weekendId).flatMap((s) => s.candles.slice(0, 1).map((c) => c[0]));
    return firsts.length ? Math.min(...firsts) : null;
  }

  /** The engine's view of every stored pool of a weekend (pool id order). */
  analyses(ticker: string, weekendId: string): PoolAnalysis[] {
    const key = windowKey(ticker, weekendId);
    const hit = this.analysisCache.get(key);
    if (hit) return hit;
    const weekend = weekendFor(weekendId);
    const out = this.series(ticker, weekendId).map((s) => analyzeSeries(weekend, s));
    this.analysisCache.set(key, out);
    return out;
  }

  observation(ticker: string, weekendId: string, obs: ObservationPoint, criterion: Criterion): WeekendObservation {
    return measureAnalyses(weekendFor(weekendId), this.analyses(ticker, weekendId), {
      ticker,
      observation: obs,
      poolFallback: criterion === "default",
    });
  }

  /** The default-criterion observation (Sunday 19:00 ET) when only the pools accepted by `keep` exist (sensitivity tables). */
  observationKeeping(ticker: string, weekendId: string, keep: (pool: string) => boolean): WeekendObservation {
    return measureAnalyses(
      weekendFor(weekendId),
      this.analyses(ticker, weekendId).filter((a) => keep(a.pool)),
      { ticker, observation: "sun19", poolFallback: true },
    );
  }

  /** Every recorded weekend of a ticker, oldest first (memoised). */
  observations(ticker: string, obs: ObservationPoint, criterion: Criterion): WeekendObservation[] {
    const key = `${ticker}|${obs}|${criterion}`;
    let list = this.obsCache.get(key);
    if (!list) {
      list = this.weekendsFor(ticker).map((w) => this.observation(ticker, w, obs, criterion));
      this.obsCache.set(key, list);
    }
    return list;
  }

  /** Weekend low of a stored pool (candle facts). Null when not available. */
  lowFacts(ticker: string, weekendId: string, pool: string): LowFacts | null {
    const series = this.series(ticker, weekendId).find((x) => x.pool === pool);
    return series ? computeLowFacts(weekendFor(weekendId), series) : null;
  }

  receipt(entry: SnapshotEntry): ApiReceipt {
    const r: Receipt = this.snapshot.receipt(entry);
    return { id: entry.id, ...r };
  }

  /** Summary of the window responses behind a set of observations (their measured pools). */
  windowSources(observations: readonly WeekendObservation[]): WindowSourceSummary {
    let n = 0;
    let first: string | null = null;
    let last: string | null = null;
    for (const o of observations) {
      if (!o.pool || o.ticker === null) continue;
      for (const e of this.windowEntries(o.ticker, o.weekendId, o.pool)) {
        n++;
        if (first === null || e.fetched_at < first) first = e.fetched_at;
        if (last === null || e.fetched_at > last) last = e.fetched_at;
      }
    }
    return {
      endpoint: WINDOW_ENDPOINT_TEMPLATE,
      params: { aggregate: 5, currency: "usd", include_empty_intervals: true, token: "base" },
      responses: n,
      first_fetched_at: first,
      last_fetched_at: last,
    };
  }

  /** Repo-relative path of the manifest (null when the snapshot lives outside the working directory). */
  manifestPath(cwd = process.cwd()): string | null {
    return this.repoPath("manifest.json", cwd);
  }

  /** Repo-relative path of a file of the snapshot directory (null outside the working directory). */
  repoPath(name: string, cwd = process.cwd()): string | null {
    const rel = relative(cwd, join(this.snapshot.dir, name));
    return rel.startsWith("..") || rel.startsWith(sep) ? null : rel.split(sep).join("/");
  }

  /** Observed-cost record of one ticker and weekend (trades.json), if recorded. */
  costEntry(ticker: string, weekendId: string): TradesIndexEntry | null {
    return this.trades?.entries[tradesKey(ticker, weekendId)] ?? null;
  }

  /** Daily or hourly history candles recorded for the largest pool of a ticker. */
  history(ticker: string, timeframe: "day" | "hour"): { pool: string; candles: Candle[]; entries: SnapshotEntry[] } | null {
    const primary = this.entry(ticker)?.pools[0]?.pool;
    const kind = timeframe === "day" ? "ohlcv_day_history" : "ohlcv_hour_history";
    const entries = this.snapshot
      .filter((e) => e.meta?.kind === kind && e.meta.ticker === ticker && e.status === 200 && (primary === undefined || e.meta.pool === primary))
      .sort((a, b) => Number(a.meta?.page ?? 0) - Number(b.meta?.page ?? 0));
    if (entries.length === 0) return null;
    const pool = String(entries[0].meta?.pool);
    const series = windowSeries(pool, entries.map((e) => this.snapshot.read(e).data), { until: 0 });
    return { pool, candles: [...series.candles], entries };
  }

  /** `/rwas/{id}/market_chart` recorded for this RWA id, if any. */
  rwaMarketChart(rwaId: string): { prices: [number, number][]; entry: SnapshotEntry } | null {
    const entry = this.snapshot.filter((e) => e.meta?.kind === "rwa_market_chart" && e.meta.rwa === rwaId && e.status === 200)[0];
    if (!entry) return null;
    // The RWA endpoint names the series `tokenized_prices` (aggregated price of the tokenized versions).
    const data = this.snapshot.read<{ tokenized_prices?: unknown; prices?: unknown }>(entry).data;
    const raw = Array.isArray(data?.tokenized_prices) ? data.tokenized_prices : data?.prices;
    const prices = Array.isArray(raw)
      ? (raw as unknown[]).filter(
          (p): p is [number, number] => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]),
        ).map((p) => [p[0], p[1]] as [number, number])
      : [];
    return { prices, entry };
  }

  snapshotName(): string {
    return basename(this.snapshot.dir);
  }
}

function readWindowIndex(dir: string): WindowIndex | null {
  const path = join(dir, WINDOW_INDEX_FILE);
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as WindowIndex;
    return raw && raw.format === 1 && raw.entries && typeof raw.entries === "object" ? raw : null;
  } catch {
    return null;
  }
}

function readTradesIndex(dir: string): TradesIndex | null {
  const path = join(dir, TRADES_INDEX_FILE);
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as TradesIndex;
    return raw && raw.format === 1 && raw.entries && typeof raw.entries === "object" && raw.pools ? raw : null;
  } catch {
    return null;
  }
}

const GLOBAL_KEY = Symbol.for("weekend-gap.gap-data");
type GlobalWithGapData = typeof globalThis & { [GLOBAL_KEY]?: { key: string; data: Promise<GapData> } };

/** The GapData of a snapshot, built once per snapshot directory and manifest version. */
export function gapDataFor(snapshot: Snapshot): Promise<GapData> {
  const g = globalThis as GlobalWithGapData;
  const key = `${snapshot.dir}|${snapshot.manifest.updated_at}|${snapshot.entries.length}`;
  if (g[GLOBAL_KEY]?.key !== key) {
    const data = GapData.open(snapshot);
    g[GLOBAL_KEY] = { key, data };
    data.catch(() => {
      if (g[GLOBAL_KEY]?.data === data) delete g[GLOBAL_KEY];
    });
  }
  return g[GLOBAL_KEY]!.data;
}

/** Display order of the universe, for sorting rows. */
export function universeOrder(ticker: string): number {
  const i = UNIVERSE.findIndex((u) => u.ticker === ticker);
  return i === -1 ? UNIVERSE.length : i;
}

export function weekendInfo(w: MarketWeekend) {
  return {
    id: w.id,
    close_date: w.closeDate,
    open_date: w.openDate,
    t_close: w.tClose.toISOString(),
    t_open: w.tOpen.toISOString(),
    long: w.long,
    early_close: w.earlyClose,
    holidays: w.holidays.map((h) => ({ date: h.date, name: h.name })),
    duration_hours: w.durationHours,
  };
}
