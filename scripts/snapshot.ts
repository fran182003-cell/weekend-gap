// Records the real CoinGecko and Solana RPC responses the app serves in snapshot mode (tasks A3 / A13).
//
//   npm run snapshot                          full snapshot into data/snapshot/<UTC date>/, then data/snapshot/latest
//   npm run snapshot -- --plan                makes and records only the universe calls; counts the rest
//   npm run snapshot -- --tickers=NVDAx --weekends=2026-11-21,2025-07-12 --out=/tmp/snap/2026-12-03 --no-latest
//
// Options: --out=DIR · --date=YYYY-MM-DD · --tickers=A,B · --weekends=SAT,SAT (Saturday ids) · --from=SAT ·
// --only=universe,history,windows,trades,rwa,solana · --hourly-days=N (default 100) · --rwa-charts=id,id (default nvidia)
// · --max-mb=N (default 20) · --no-latest · --plan
//
// What it records (raw bodies, verbatim; manifest.json has endpoint, params, fetched_at, status, sha256 and size of
// every body, gzip-stored with the sha256 of the uncompressed body):
//   universe  /rwas/list, /rwas/{id}?tokens=true (7 xStocks), tokens/{mint}/pools pages 1 and 2
//   history   daily candles of every candidate pool (whole history) and hourly candles of the last N days of each
//             ticker's largest pool (charts and the cross-venue check of B5)
//   windows   5-minute candles of every completed weekend since 2025-06-28: every candidate pool is requested; the
//             pools from the top-volume one down to the measured one (fallback-pool rule, A5b) are stored, the rest
//             listed with their sha256 in windows.json (lib/data/windows.ts). NVDAx 2026-11-21 keeps every pool.
//   trades    observed cost (B1): `trades/range` of the measured pool of every usable weekend in two windows (Sunday
//             18:00–20:00 ET around P_obs, and the first 30 min after the Monday open), cursor-paged. No trades body is
//             stored (they list the signer of every swap): trades.json keeps address-free aggregates per size bucket
//             and the receipt of every page (endpoint, params, fetched_at, status, sha256, size; the cursor only as
//             its sha256). Also `/onchain/networks/solana/pools/{pool}` of each measured pool (pool_fee_percentage).
//   rwa       /rwas/{id}/market_chart (hourly, 100 days) for the contrast of docs/METHODOLOGY.md, section 7
//   solana    RPC getAccountInfo (jsonParsed) of every mint (Token-2022 extensions); for each demo wallet: its
//             account, its Token-2022 accounts, its accounts per universe mint and CoinGecko wallets/{addr}/balances.
//             DEMO_WALLETS is empty: no wallet of an anonymous person is recorded (no top holders, no balances, no
//             trade bodies with trader addresses); an entry without a public attribution source stops the run.
//
// Idempotent and resumable: a request already in the manifest is never repeated (its stored body is read back), the
// manifest is saved every 10 bodies and windows.json after every weekend, and the time cut-off of the first run is
// kept in run.json. The API key is read from .env and only travels in the request header (lib/cg/client.ts): it is
// never printed or written. Solana: read-only `get*` calls to SOLANA_RPC_URL or the public RPC; nothing is signed.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, renameSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";

import { CgError, cgClientFromEnv, type CgClient } from "../lib/cg/client";
import { cgEndpoints, type CgRequest } from "../lib/cg/endpoints";
import { sha256Hex } from "../lib/cg/hash";
import { completedWeekends, weekendFor, type MarketWeekend } from "../lib/gap/calendar";
import type { PoolSeries } from "../lib/gap/points";
import { rpcTransportFromEnv, type RpcTransport } from "../lib/data/source";
import { SnapshotWriter, type EntryMeta, type SnapshotEntry } from "../lib/data/snapshot";
import { DEMO_WALLETS, MAX_TOKEN_ACCOUNTS_BODY_BYTES, solanaReads, type RpcRead } from "../lib/data/solana-reads";
import { UNIVERSE, minReserveUsd, poolExistsBefore, resolveUniverse, universeRequests, universeTicker, type UniverseEntry } from "../lib/data/universe";
import {
  WINDOW_INDEX_FILE,
  buildIndexEntry,
  dailyHistoryRequest,
  emptyWindowIndex,
  hourlyHistoryRequests,
  poolsToKeep,
  sameMeasurement,
  weekendWindow,
  windowKey,
  windowMeta,
  windowRequest,
  windowSeries,
  type WindowIndex,
} from "../lib/data/windows";
import { measureWeekend } from "../lib/gap/metrics";
import { costTrades } from "../lib/data/trades-aggregate";
import {
  COST_WINDOW_KINDS,
  MAX_TRADE_PAGES,
  TRADES_INDEX_FILE,
  costWindowRecord,
  costWindowRange,
  emptyTradesIndex,
  poolFeeOf,
  tradesKey,
  tradesRequest,
  type CostWindowKind,
  type TradePageReceipt,
  type TradesIndex,
} from "../lib/data/trades";
import type { CostTrade } from "../lib/gap/cost";

try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the process environment is used as is.
}

// ---------------------------------------------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------------------------------------------

const FIRST_WEEKEND = "2025-06-28";
/** Weekends whose every candidate pool is stored (every NVDAx pool, as a cross-check). */
const KEEP_ALL_POOLS = new Set(["NVDAx:2026-11-21"]);
/** Pages of `wallets/{addr}/balances` read at most (as lib/solana/holdings.ts → MAX_BALANCE_PAGES). */
const WALLET_BALANCE_PAGES = 3;
const STAGES = ["universe", "history", "windows", "trades", "rwa", "solana"] as const;
type Stage = (typeof STAGES)[number];

const args = process.argv.slice(2);
const opt = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = (name: string) => args.includes(`--${name}`);
const list = (name: string) =>
  opt(name)
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const PLAN = flag("plan");
const date = opt("date") ?? new Date().toISOString().slice(0, 10);
const outDir = resolve(opt("out") ?? join("data", "snapshot", date));
const onlyStages = (list("only") ?? [...STAGES]) as Stage[];
const tickerFilter = list("tickers");
const weekendFilter = list("weekends");
const fromWeekend = opt("from") ?? FIRST_WEEKEND;
const hourlyDays = Number(opt("hourly-days") ?? 100);
const rwaCharts = list("rwa-charts") ?? ["nvidia"];
const maxMb = Number(opt("max-mb") ?? 20);
const partial = Boolean(tickerFilter || weekendFilter || opt("only") || opt("from"));
const writeLatest = !flag("no-latest") && !PLAN && !partial;

for (const s of onlyStages) if (!STAGES.includes(s)) fail(`unknown stage ${s} (stages: ${STAGES.join(", ")})`);
if (!Number.isFinite(hourlyDays) || hourlyDays < 0) fail("--hourly-days must be a number ≥ 0");

function fail(message: string): never {
  console.error(`snapshot: ${message}`);
  process.exit(1);
}

const tickers = tickerFilter
  ? tickerFilter.map((t) => universeTicker(t) ?? fail(`unknown ticker ${t} (universe: ${UNIVERSE.map((u) => u.ticker).join(", ")})`))
  : [...UNIVERSE];

// ---------------------------------------------------------------------------------------------------------------
// Run state
// ---------------------------------------------------------------------------------------------------------------

interface RunInfo {
  cutoff: number;
  cutoff_iso: string;
  created_at: string;
}

const runFile = join(outDir, "run.json");
const run: RunInfo = existsSync(runFile)
  ? (JSON.parse(readFileSync(runFile, "utf8")) as RunInfo)
  : (() => {
      const cutoff = Math.floor(Date.now() / 3_600_000) * 3600;
      return { cutoff, cutoff_iso: new Date(cutoff * 1000).toISOString(), created_at: new Date().toISOString() };
    })();

const writer = new SnapshotWriter(outDir, {
  snapshotDate: date,
  generator: "scripts/snapshot.ts",
  notes:
    "Raw responses of the CoinGecko API (data provided by CoinGecko, on-chain data provided by GeckoTerminal) and of " +
    "the Solana JSON-RPC, recorded for Weekend Gap. See data/README.md for terms of use and attribution.",
});

const client: CgClient | null = cgClientFromEnv();
let rpc: RpcTransport | null = null;

const counts = { cgCalls: 0, cgReused: 0, cgPlanned: 0, rpcCalls: 0, rpcReused: 0, rpcPlanned: 0, rpcSkipped: 0 };

function atomicWrite(path: string, text: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** Uncompressed body of a recorded entry (sha256 checked). */
function storedBody(entry: SnapshotEntry): string {
  const raw = readFileSync(join(outDir, entry.file ?? ""));
  const body = (entry.encoding === "gzip" ? gunzipSync(raw) : raw).toString("utf8");
  if (sha256Hex(body) !== entry.sha256) fail(`${entry.file}: sha256 does not match the manifest (delete it to re-record)`);
  return body;
}

interface Fetched {
  data: unknown;
  body: string;
  sha256: string;
  bytes: number;
  status: number;
  fetched_at: string;
  reused: boolean;
}

function needClient(): CgClient {
  if (!client) fail("COINGECKO_PRO_API_KEY is not set (put it in .env)");
  return client;
}

/** Fetches a CoinGecko request (or reads it back if recorded). Stores it unless `store` is false. */
async function cg(
  req: CgRequest,
  options: { store?: boolean; gzip?: boolean; id?: string; meta?: EntryMeta; evenInPlan?: boolean } = {},
): Promise<Fetched | null> {
  const entry = writer.has("coingecko", req.endpoint, req.params) ? writer.get("coingecko", req.endpoint, req.params) : undefined;
  if (entry) {
    counts.cgReused++;
    const body = storedBody(entry);
    return { data: JSON.parse(body), body, sha256: entry.sha256, bytes: entry.bytes, status: entry.status, fetched_at: entry.fetched_at, reused: true };
  }
  if (PLAN && !options.evenInPlan) {
    counts.cgPlanned++;
    return null;
  }
  const res = await needClient().request(req);
  counts.cgCalls++;
  const fetched: Fetched = {
    data: res.data,
    body: res.body,
    sha256: res.receipt.sha256,
    bytes: res.receipt.bytes,
    status: res.receipt.status,
    fetched_at: res.receipt.fetched_at,
    reused: false,
  };
  if (options.store !== false) store(req, fetched, options);
  return fetched;
}

function store(req: CgRequest, f: Fetched, options: { gzip?: boolean; id?: string; meta?: EntryMeta }): void {
  writer.put(
    { source: "coingecko", endpoint: req.endpoint, params: req.params, body: f.body, fetched_at: f.fetched_at, status: f.status, ...(options.meta ? { meta: options.meta } : {}) },
    { gzip: options.gzip ?? true, ...(options.id ? { id: options.id } : {}) },
  );
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One read-only RPC call with retries (public RPC limits); stored when it returns a JSON-RPC result. */
async function rpcRead(read: RpcRead, options: { id: string; meta?: EntryMeta; maxBytes?: number; gzip?: boolean }): Promise<unknown | null> {
  const entry = writer.has("solana-rpc", read.method, read.params) ? writer.get("solana-rpc", read.method, read.params) : undefined;
  if (entry) {
    counts.rpcReused++;
    return JSON.parse(storedBody(entry));
  }
  if (PLAN) {
    counts.rpcPlanned++;
    return null;
  }
  rpc ??= rpcTransportFromEnv() ?? fail("SOLANA_RPC_URL is not an http(s) URL");
  for (let attempt = 1; attempt <= 5; attempt++) {
    await sleep(attempt === 1 ? 150 : 1000 * 2 ** (attempt - 2));
    let status = 0;
    let body = "";
    try {
      ({ status, body } = await rpc.call(read.method, read.params));
    } catch (err) {
      console.warn(`  rpc ${read.method} ${options.id}: ${err instanceof Error ? err.message : "error"} (attempt ${attempt})`);
      continue;
    }
    counts.rpcCalls++;
    let parsed: { result?: unknown; error?: { message?: string } } | null = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
    if (status === 200 && parsed && parsed.result !== undefined && parsed.error === undefined) {
      if (options.maxBytes !== undefined && body.length > options.maxBytes) {
        counts.rpcSkipped++;
        console.warn(`  rpc ${read.method} ${options.id}: ${body.length} bytes > ${options.maxBytes}, not stored`);
        return null;
      }
      writer.put(
        { source: "solana-rpc", endpoint: read.method, params: read.params, body, fetched_at: new Date().toISOString(), status, via: rpc.label, ...(options.meta ? { meta: options.meta } : {}) },
        { id: options.id, gzip: options.gzip ?? body.length > 8192 },
      );
      return parsed;
    }
    console.warn(`  rpc ${read.method} ${options.id}: HTTP ${status}${parsed?.error ? `, ${parsed.error.message ?? "JSON-RPC error"}` : ""} (attempt ${attempt})`);
  }
  fail(`rpc ${read.method} ${options.id} failed 5 times; re-run to resume`);
}

// ---------------------------------------------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------------------------------------------

async function stageUniverse(): Promise<UniverseEntry[]> {
  // Always runs (later stages need the pools); recorded responses are read back, so a resume makes no calls.
  await cg(universeRequests.rwasList(), { id: "rwas-list", evenInPlan: true });
  const universe = await resolveUniverse(
    async (req) => {
      const id = req.endpoint.startsWith("/rwas/")
        ? `rwa-${req.endpoint.split("/")[2]}`
        : `pools-${req.endpoint.split("/")[5]}-p${req.params.page ?? 1}`;
      return (await cg(req, { id, evenInPlan: true, meta: { kind: req.endpoint.startsWith("/rwas/") ? "rwa" : "token_pools" } }))?.data ?? null;
    },
    { minReserveUsd: minReserveUsd(process.env.MIN_RESERVE_USD), tickers },
  );
  for (const m of universe.missing) console.warn(`[universe] ${m.ticker}: ${m.reason}`);
  for (const e of universe.entries) {
    console.log(`[universe] ${e.ticker} ${e.mint}: ${e.pools.length} candidate pools (${e.pools.map((p) => p.pool.slice(0, 8)).join(", ")})`);
  }
  return universe.entries;
}

async function stageHistory(universe: UniverseEntry[]): Promise<void> {
  for (const e of universe) {
    for (const p of e.pools) {
      await cg(dailyHistoryRequest(p.pool, run.cutoff), { id: `ohlcv-day-${e.ticker}-${p.pool}`, meta: { kind: "ohlcv_day_history", ticker: e.ticker, pool: p.pool } });
    }
    const primary = e.pools[0];
    if (primary && hourlyDays > 0) {
      const reqs = hourlyHistoryRequests(primary.pool, run.cutoff, hourlyDays);
      for (const [i, req] of reqs.entries()) {
        await cg(req, { id: `ohlcv-hour-${e.ticker}-${primary.pool}-p${i}`, meta: { kind: "ohlcv_hour_history", ticker: e.ticker, pool: primary.pool, page: i, pages: reqs.length } });
      }
    }
  }
  console.log(`[history] daily candles for ${universe.reduce((n, e) => n + e.pools.length, 0)} pools; hourly (${hourlyDays} days) for ${universe.length} pools`);
}

function loadIndex(minReserve: number): WindowIndex {
  const path = join(outDir, WINDOW_INDEX_FILE);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as WindowIndex) : emptyWindowIndex(minReserve);
}

function weekendsToRecord(): MarketWeekend[] {
  if (weekendFilter) {
    return weekendFilter.map((d) => {
      const w = weekendFor(d);
      if (w.tOpen.getTime() > run.cutoff * 1000) fail(`weekend ${d} is not complete before the cut-off ${run.cutoff_iso}`);
      return w;
    });
  }
  return completedWeekends(fromWeekend, new Date(run.cutoff * 1000));
}

async function stageWindows(universe: UniverseEntry[]): Promise<void> {
  const index = loadIndex(minReserveUsd(process.env.MIN_RESERVE_USD));
  const weekends = weekendsToRecord();
  const saveIndex = () => {
    if (!PLAN) atomicWrite(join(outDir, WINDOW_INDEX_FILE), JSON.stringify(index) + "\n");
  };
  for (const e of universe) {
    const tally = { done: 0, skipped: 0, usable: 0, excluded: 0, fallback: 0, stored: 0 };
    for (const w of weekends) {
      const key = windowKey(e.ticker, w.id);
      if (index.entries[key]) {
        tally.skipped++;
        continue;
      }
      const win = weekendWindow(w);
      const candidates = e.pools.filter((p) => poolExistsBefore(p, w.tOpen));
      const notCreated = e.pools.filter((p) => !poolExistsBefore(p, w.tOpen)).map((p) => p.pool);
      const fetched = new Map<string, { pages: { page: (typeof win.pages)[number]; f: Fetched | null; failed: number | null }[] }>();
      for (const p of candidates) {
        const pages = [];
        for (const page of win.pages) {
          let f: Fetched | null = null;
          let failed: number | null = null;
          try {
            f = await cg(windowRequest(p.pool, page), { store: false });
          } catch (err) {
            // An unknown pool or bad params (4xx) is recorded as "no candles"; outages abort (re-run resumes).
            if (!(err instanceof CgError) || err.kind !== "client") throw err;
            failed = err.status;
          }
          pages.push({ page, f, failed });
        }
        fetched.set(p.pool, { pages });
      }
      if (PLAN) {
        tally.done++;
        continue;
      }

      const series: PoolSeries[] = candidates.map((p) => {
        const got = fetched.get(p.pool)!;
        const bodies = got.pages.filter((x) => x.f !== null).map((x) => x.f!.data);
        return windowSeries(p.pool, bodies, win);
      });
      const decision = poolsToKeep(w, series, { ticker: e.ticker, forceAll: KEEP_ALL_POOLS.has(key) });
      const kept = series.filter((s) => decision.keep.includes(s.pool));
      const check = measureWeekend(w, kept, { ticker: e.ticker });
      if (decision.keep.length > 0 && !sameMeasurement(check, decision.observation)) {
        fail(`${key}: the kept pools do not reproduce the measurement (bug in the keep rule)`);
      }
      for (const pool of decision.keep) {
        const got = fetched.get(pool)!;
        for (const [i, x] of got.pages.entries()) {
          if (!x.f) continue;
          store(windowRequest(pool, x.page), x.f, { id: `ohlcv5m-${e.ticker}-${w.id}-${pool}-p${i}`, meta: windowMeta(e.ticker, w.id, pool, i, got.pages.length, win.until) });
        }
      }
      const pagesByPool = new Map(
        [...fetched.entries()].map(([pool, got]) => [
          pool,
          got.pages.map((x) => ({
            ...x.page,
            sha256: x.f?.sha256 ?? "",
            bytes: x.f?.bytes ?? 0,
            status: x.f?.status ?? x.failed ?? 0,
            fetched_at: x.f?.fetched_at ?? "",
          })),
        ]),
      );
      index.entries[key] = buildIndexEntry(e.ticker, w, decision, pagesByPool, notCreated);
      const obs = decision.observation;
      writer.save();
      saveIndex();
      tally.done++;
      tally.stored += decision.keep.length;
      if (obs.status === "usable") tally.usable++;
      else tally.excluded++;
      if (obs.fallbackPool && obs.status === "usable") tally.fallback++;
    }
    if (PLAN) console.log(`[windows] ${e.ticker}: ${tally.done} weekends to request, ${tally.skipped} already recorded`);
    else
      console.log(
        `[windows] ${e.ticker}: ${tally.done} weekends recorded, ${tally.skipped} already recorded; ${tally.usable} usable ` +
          `(${tally.fallback} on a fallback pool), ${tally.excluded} excluded; ${tally.stored} pool windows stored`,
      );
  }
  saveIndex();
}

async function stageTrades(universe: UniverseEntry[]): Promise<void> {
  const windowsPath = join(outDir, WINDOW_INDEX_FILE);
  if (!existsSync(windowsPath)) fail(`${WINDOW_INDEX_FILE} not found: record the windows stage first`);
  const windows = JSON.parse(readFileSync(windowsPath, "utf8")) as WindowIndex;
  const path = join(outDir, TRADES_INDEX_FILE);
  const index: TradesIndex = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as TradesIndex) : emptyTradesIndex();
  const save = () => {
    if (!PLAN) atomicWrite(path, JSON.stringify(index) + "\n");
  };
  const wanted = new Set(weekendsToRecord().map((w) => w.id));
  const mintOf = new Map(universe.map((e) => [e.ticker, e.mint]));
  const pools = new Set<string>();
  let planned = 0;
  for (const e of universe) {
    const tally = { windows: 0, pages: 0, trades: 0, skipped: 0, cut: 0 };
    const entries = Object.values(windows.entries)
      .filter((x) => x.ticker === e.ticker && x.status === "usable" && x.measured_pool && wanted.has(x.weekend))
      .sort((a, b) => (a.weekend < b.weekend ? -1 : 1));
    for (const x of entries) {
      const pool = x.measured_pool!;
      pools.add(pool);
      const key = tradesKey(e.ticker, x.weekend);
      const entry = index.entries[key] ?? { ticker: e.ticker, weekend: x.weekend, pool, windows: {} };
      if (entry.pool !== pool) fail(`${key}: trades.json pool ${entry.pool} != measured pool ${pool} (delete the entry to re-record)`);
      const w = weekendFor(x.weekend);
      for (const kind of COST_WINDOW_KINDS) {
        if (entry.windows[kind]) {
          tally.skipped++;
          continue;
        }
        if (PLAN) {
          planned++;
          continue;
        }
        const rec = await recordCostWindow(pool, mintOf.get(e.ticker)!, w, kind);
        entry.windows[kind] = rec;
        tally.windows++;
        tally.pages += rec.pages.length;
        tally.trades += rec.trades;
        if (!rec.complete) tally.cut++;
      }
      if (!PLAN) {
        index.entries[key] = entry;
        save();
      }
    }
    console.log(
      PLAN
        ? `[trades] ${e.ticker}: ${entries.length} usable weekends`
        : `[trades] ${e.ticker}: ${tally.windows} windows recorded (${tally.pages} pages, ${tally.trades} trades${tally.cut ? `, ${tally.cut} cut at ${MAX_TRADE_PAGES} pages` : ""}), ${tally.skipped} already recorded`,
    );
  }
  // Pool data (fee) of every measured pool: public pool attributes, no trader data, stored as is.
  for (const pool of [...pools].sort()) {
    const f = await cg(cgEndpoints.pool(pool), { id: `pool-${pool}`, gzip: false, meta: { kind: "pool", pool } });
    if (!f) continue;
    const fee = poolFeeOf(f.data);
    fee.entry_id = writer.get("coingecko", cgEndpoints.pool(pool).endpoint, cgEndpoints.pool(pool).params)?.id ?? null;
    index.pools[pool] = fee;
  }
  if (PLAN) console.log(`[trades] ${planned} windows to request (at least one call each, at most ${MAX_TRADE_PAGES})`);
  save();
}

/** Pages through one cost window and reduces it to address-free aggregates (bodies are never stored). */
async function recordCostWindow(pool: string, mint: string, weekend: MarketWeekend, kind: CostWindowKind) {
  const range = costWindowRange(weekend, kind);
  const pages: TradePageReceipt[] = [];
  const trades: CostTrade[] = [];
  let unparsed = 0;
  let cursor: string | undefined;
  let complete = true;
  for (let page = 0; ; page++) {
    if (page >= MAX_TRADE_PAGES) {
      complete = false;
      break;
    }
    const req = tradesRequest(pool, range, cursor);
    const f = await cg(req, { store: false });
    if (!f) break;
    const got = costTrades(f.data, mint);
    trades.push(...got.trades);
    unparsed += got.unparsed;
    // The cursor is an opaque API token: only its sha256 is kept.
    const params = Object.fromEntries(Object.entries(req.params).filter(([k, v]) => k !== "cursor" && v !== undefined)) as Record<string, string | number | boolean>;
    pages.push({
      endpoint: req.endpoint,
      params,
      page,
      cursor_sha256: cursor ? sha256Hex(cursor) : null,
      fetched_at: f.fetched_at,
      status: f.status,
      sha256: f.sha256,
      bytes: f.bytes,
      trades: got.trades.length + got.unparsed,
    });
    const next = (f.data as { meta?: { next_cursor?: unknown } }).meta?.next_cursor;
    const count = Array.isArray((f.data as { data?: unknown }).data) ? ((f.data as { data: unknown[] }).data.length) : 0;
    if (typeof next !== "string" || next === "" || count === 0) break;
    cursor = next;
  }
  return costWindowRecord(kind, range, pages, trades, unparsed, complete);
}

async function stageRwa(): Promise<void> {
  for (const id of rwaCharts) {
    await cg(cgEndpoints.rwaMarketChart(id, { days: "100", interval: "hourly" }), { id: `rwa-market-chart-${id}-100d-hourly`, meta: { kind: "rwa_market_chart", rwa: id } });
  }
  console.log(`[rwa] /rwas/{id}/market_chart (hourly, 100 days): ${rwaCharts.join(", ")}`);
}

async function stageSolana(universe: UniverseEntry[]): Promise<void> {
  for (const e of universe) {
    const res = (await rpcRead(solanaReads.mintAccount(e.mint), { id: `mint-${e.ticker}-${e.mint}`, meta: { kind: "mint", ticker: e.ticker, mint: e.mint } })) as {
      result?: { value?: { owner?: string; data?: { parsed?: { info?: { extensions?: { extension: string }[] } } } } | null };
    } | null;
    const v = res?.result?.value;
    if (v) console.log(`[solana] ${e.ticker} mint: owner ${v.owner}, extensions ${(v.data?.parsed?.info?.extensions ?? []).map((x) => x.extension).join(", ")}`);
  }
  // Project rule (2026-12-03): no data of anonymous people's wallets. DEMO_WALLETS is empty on purpose; an entry is
  // only recorded if it cites the public source where a known entity attributes the address to itself.
  for (const w of DEMO_WALLETS) {
    if (!/https:\/\/\S+/.test(w.why)) fail(`demo wallet ${w.label}: no public attribution source in "why"; not recorded`);
  }
  for (const w of DEMO_WALLETS) {
    const meta = (kind: string, extra: EntryMeta = {}): EntryMeta => ({ kind, wallet: w.address, ...extra });
    await rpcRead(solanaReads.account(w.address), { id: `wallet-account-${w.address}`, meta: meta("wallet_account") });
    await rpcRead(solanaReads.token2022Accounts(w.address), { id: `wallet-token2022-${w.address}`, meta: meta("wallet_token2022_accounts"), maxBytes: MAX_TOKEN_ACCOUNTS_BODY_BYTES, gzip: true });
    for (const e of universe) {
      await rpcRead(solanaReads.tokenAccountsByMint(w.address, e.mint), { id: `wallet-mint-${e.ticker}-${w.address}`, meta: meta("wallet_mint_accounts", { ticker: e.ticker, mint: e.mint }) });
    }
    // CoinGecko balances, 100 holdings per page by value. Same paging as lib/solana/holdings.ts (A10): next page
    // while holdings remain, the page was full and some universe mint is still missing; at most 3 pages.
    const mints = new Set(universe.map((e) => e.mint));
    const found = new Set<string>();
    let seen = 0;
    for (let page = 1; page <= WALLET_BALANCE_PAGES; page++) {
      const base = cgEndpoints.walletBalances(w.address, { networks: "solana", per_page: 100 });
      const req = page === 1 ? base : { endpoint: base.endpoint, params: { ...base.params, page } };
      const bal = await cg(req, { id: `wallet-balances-${w.address}${page === 1 ? "" : `-p${page}`}`, meta: meta("wallet_balances", { page }) });
      if (!bal) break;
      const attrs = (bal.data as { data?: { attributes?: { total_holdings?: number; balances?: { address?: string }[] } } }).data?.attributes;
      const balances = attrs?.balances ?? [];
      seen += balances.length;
      for (const b of balances) if (mints.has(String(b.address))) found.add(String(b.address));
      if (seen >= (attrs?.total_holdings ?? 0) || balances.length < 100 || found.size === mints.size) break;
    }
    console.log(`[solana] ${w.label} ${w.address.slice(0, 8)}…: CoinGecko lists ${found.size} of ${mints.size} universe tokens`);
  }
}

// ---------------------------------------------------------------------------------------------------------------

function dirBytes(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    total += st.isDirectory() ? dirBytes(p) : st.size;
  }
  return total;
}

async function main(): Promise<void> {
  if (!client) fail("COINGECKO_PRO_API_KEY is not set (put it in .env)");
  console.log(`snapshot → ${outDir} (date ${date}, cut-off ${run.cutoff_iso}${PLAN ? ", plan only" : ""})`);
  if (!PLAN && !existsSync(runFile)) {
    writer.save();
    atomicWrite(runFile, JSON.stringify(run, null, 2) + "\n");
  }
  const universe = await stageUniverse();
  if (onlyStages.includes("history")) await stageHistory(universe);
  if (onlyStages.includes("windows")) await stageWindows(universe);
  if (onlyStages.includes("trades")) await stageTrades(universe);
  if (onlyStages.includes("rwa")) await stageRwa();
  if (onlyStages.includes("solana")) await stageSolana(universe);

  if (PLAN) {
    writer.save();
    console.log(`plan: ${counts.cgPlanned} CoinGecko calls and ${counts.rpcPlanned} RPC calls still to make (${counts.cgCalls} made now, ${counts.cgReused} already recorded)`);
    return;
  }
  writer.save();
  const bytes = dirBytes(outDir);
  const mb = bytes / 1024 / 1024;
  console.log(
    `done: ${writer.entries.length} bodies, ${mb.toFixed(2)} MB on disk; CoinGecko ${counts.cgCalls} calls (+${counts.cgReused} reused), ` +
      `RPC ${counts.rpcCalls} calls (+${counts.rpcReused} reused${counts.rpcSkipped ? `, ${counts.rpcSkipped} too large, not stored` : ""})`,
  );
  if (mb > maxMb) fail(`snapshot is ${mb.toFixed(2)} MB, over the ${maxMb} MB budget`);
  if (writeLatest) {
    atomicWrite(join(dirname(outDir), "latest"), basename(outDir) + "\n");
    console.log(`latest → ${basename(outDir)}`);
  }
}

main().catch((err) => {
  // CgError messages carry the endpoint and status only (never the key); anything else is reduced to its message.
  console.error(`snapshot: ${err instanceof Error ? err.message : "failed"} (re-run to resume)`);
  process.exit(1);
});
