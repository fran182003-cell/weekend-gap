// Observed cost in the API responses (B1): per weekend row, per ticker, with verification data. Server only.
//
// Reads trades.json of the snapshot (lib/data/trades.ts). No trades body exists anywhere: the receipts of the
// `trades/range` pages carry endpoint, params, fetched_at, status, sha256 and size of the original body, and no file.
import "server-only";

import { COST_WINDOWS, COST_WINDOW_KINDS, TRADES_INDEX_FILE, type CostWindowKind, type CostWindowRecord, type TradesIndexEntry } from "../data/trades";
import { COST_FORMULA, MIDPOINT_LOOKBACK_SEC, SIZE_BUCKETS, SPREAD_FORMULA, bucketLabel, netResult, summarizeCosts, type BucketCost, type CostSummary, type SizeBucketId } from "../gap/cost";
import type { WeekendObservation } from "../gap/metrics";
import { SMALL_SAMPLE_N } from "../gap/stats";
import type { GapData } from "./gap-data";
import type {
  ApiReceipt,
  CostBucketView,
  CostStatsView,
  CostWindowView,
  NetResultView,
  PoolFeeView,
  RowCostView,
  Verification,
  VerifyInput,
  VerifySourceSummary,
} from "./types";
import { pct } from "./verify";

/** "0.035 %" (no sign), three decimals: costs are small. */
const abs3 = (x: number) => `${(Math.abs(x) * 100).toFixed(3)} %`;
/** "+ 14.286 %" / "− 3.200 %". */
const term = (x: number) => `${x < 0 ? "−" : "+"} ${abs3(x)}`;

const TRADES_ENDPOINT_TEMPLATE = "/onchain/networks/solana/pools/{pool}/trades/range";

/** A row falls back to the ticker median of a bucket only if that median rests on at least this many weekends. */
export const MIN_WEEKENDS_FOR_MEDIAN = 3;

const RESOLUTION_NOTE =
  "The median spread is 0 or below: the cost of this size is below what this method resolves from trades (the pool fee is a floor; CoinGecko reports none for this pool).";

export const COST_NOTES = {
  privacy: "Trade bodies are not stored (they list the signer of every swap): only address-free aggregates and the sha256 of each page.",
  prices: "Trade prices are the ratio of the amounts swapped, so the pool fee and the price impact are inside them.",
  noise:
    "One weekend's figure is noisy (the price moves inside the window) and can be negative; the ticker figure is the median over weekends with enough trades.",
  attribution: "On-chain data provided by GeckoTerminal (trades/range).",
} as const;

interface Bag {
  add(list: ApiReceipt[]): string[];
}

/** Receipt of one `trades/range` page (no `file`: the body was not kept). */
function pageReceipt(data: GapData, ticker: string, weekendId: string, rec: CostWindowRecord, i: number): ApiReceipt {
  const p = rec.pages[i];
  return {
    id: `trades-${ticker}-${weekendId}-${rec.kind}-p${p.page}`,
    source: "coingecko",
    endpoint: p.endpoint,
    params: { ...p.params, ...(p.cursor_sha256 ? { cursor_sha256: p.cursor_sha256 } : {}) },
    fetched_at: p.fetched_at,
    sha256: p.sha256,
    bytes: p.bytes,
    status: p.status,
    origin: "snapshot",
    ...(data.snapshot.date ? { snapshot_date: data.snapshot.date } : {}),
  };
}

function bucketView(b: BucketCost): CostBucketView {
  return { ...b, label: bucketLabel(b.bucket) };
}

function windowView(data: GapData, ticker: string, weekendId: string, rec: CostWindowRecord, bag: Bag | null): CostWindowView {
  return {
    kind: rec.kind,
    label: COST_WINDOWS[rec.kind].label,
    from: rec.from,
    to: rec.to,
    complete: rec.complete,
    trades: rec.trades,
    anomalous: rec.anomalous,
    unparsed: rec.unparsed,
    used: rec.used,
    max_trade_usd: rec.max_trade_usd ?? null,
    buckets: SIZE_BUCKETS.map((b) => bucketView(rec.buckets[b.id])),
    all: bucketView(rec.all),
    receipt_ids: bag ? bag.add(rec.pages.map((_, i) => pageReceipt(data, ticker, weekendId, rec, i))) : [],
  };
}

export function poolFeeView(data: GapData, pool: string, bag: Bag | null): PoolFeeView {
  const fee = data.trades?.pools[pool];
  const entry = fee?.entry_id ? data.snapshot.get(fee.entry_id) : undefined;
  const value = fee?.pool_fee_percentage ?? null;
  return {
    pool,
    pool_fee_percentage: value,
    note:
      value === null
        ? "CoinGecko's pool data reports no fee for this pool (pool_fee_percentage: null). It is already inside the trade prices, so the observed cost includes it."
        : `Pool fee ${value} % per swap (CoinGecko pool data at snapshot time). It is already inside the trade prices, so the observed cost includes it.`,
    receipt_ids: entry && bag ? bag.add([data.receipt(entry)]) : [],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Per ticker (median over weekends)
// ---------------------------------------------------------------------------------------------------------------

interface TickerCost {
  entries: TradesIndexEntry[];
  summary: Record<CostWindowKind, Record<SizeBucketId | "all", CostSummary>>;
}

function tickerCost(data: GapData, ticker: string, usable: readonly WeekendObservation[]): TickerCost {
  const entries = usable.map((o) => data.costEntry(ticker, o.weekendId)).filter((e): e is TradesIndexEntry => e !== null);
  const summary = Object.fromEntries(
    COST_WINDOW_KINDS.map((kind) => {
      const recs = entries.map((e) => e.windows[kind]).filter((r): r is CostWindowRecord => !!r);
      const per = Object.fromEntries(SIZE_BUCKETS.map((b) => [b.id, summarizeCosts(b.id, recs.map((r) => r.buckets[b.id]))])) as Record<SizeBucketId, CostSummary>;
      return [kind, { ...per, all: summarizeCosts("all", recs.map((r) => r.all)) }];
    }),
  ) as TickerCost["summary"];
  return { entries, summary };
}

function sourcesOf(data: GapData, ticker: string, entries: readonly TradesIndexEntry[], kind: CostWindowKind): VerifySourceSummary {
  let n = 0;
  let first: string | null = null;
  let last: string | null = null;
  for (const e of entries) {
    for (const p of e.windows[kind]?.pages ?? []) {
      n++;
      if (first === null || p.fetched_at < first) first = p.fetched_at;
      if (last === null || p.fetched_at > last) last = p.fetched_at;
    }
  }
  return {
    endpoint: TRADES_ENDPOINT_TEMPLATE,
    params: { per_page: 300, include_anomalous: true, window: COST_WINDOWS[kind].label },
    responses: n,
    first_fetched_at: first,
    last_fetched_at: last,
    snapshot_date: data.snapshot.date,
    manifest: data.repoPath(TRADES_INDEX_FILE),
    detail: `/api/ticker/${ticker}?weekend=<id> → weekends[].cost`,
  };
}

function medianVerification(data: GapData, ticker: string, kind: CostWindowKind, s: CostSummary, entries: readonly TradesIndexEntry[]): Verification {
  const label = bucketLabel(s.bucket);
  return {
    id: `${ticker}.cost.${kind}.${s.bucket}`,
    label: `Typical one-way cost, ${label} trades, ${COST_WINDOWS[kind].label} (${ticker})`,
    value: s.median_cost,
    unit: "fraction",
    formula: `cost = max(0, median spread / 2); per weekend: ${SPREAD_FORMULA}`,
    calculation:
      s.median_spread === null || s.median_cost === null
        ? null
        : `cost = max(0, ${pct(s.median_spread, 3)} / 2) = ${abs3(s.median_cost)} (P25–P75 of the spread: ${pct(s.p25_spread!, 3)} to ${pct(s.p75_spread!, 3)})`,
    inputs: [
      { name: "median spread", value: s.median_spread, detail: `over ${s.n} weekends with ≥ 5 buys and ≥ 5 sells of this size` },
      { name: "weekends with too few trades", value: s.insufficient },
      { name: "weekends with a negative spread (cost 0)", value: s.negative },
      { name: "trades behind the figure", value: s.trades },
    ],
    sample: { n: s.n, excluded: s.insufficient, excluded_by_reason: {}, fallback_pool: 0, set_aside: 0, small_sample: s.n < SMALL_SAMPLE_N },
    receipt_ids: [],
    sources: [sourcesOf(data, ticker, entries, kind)],
    notes: [
      ...(s.median_spread !== null && s.median_spread <= 0 ? [RESOLUTION_NOTE] : []),
      `"Excluded" here means weekends whose window had fewer than 5 buys or 5 sells of this size with a local midpoint (the ${MIDPOINT_LOOKBACK_SEC} s before the trade).`,
      COST_NOTES.prices,
      COST_NOTES.noise,
      COST_NOTES.privacy,
      COST_NOTES.attribution,
    ],
  };
}

/** Ticker-level cost summary. `verifyKinds`: windows whose median figures carry verification data. */
export function costStats(
  data: GapData,
  ticker: string,
  usable: readonly WeekendObservation[],
  bag: Bag | null,
  verifyKinds: readonly CostWindowKind[] = COST_WINDOW_KINDS,
): CostStatsView | null {
  if (!data.trades) return null;
  const tc = tickerCost(data, ticker, usable);
  const verify: Record<string, Verification> = {};
  const windows = Object.fromEntries(
    COST_WINDOW_KINDS.map((kind) => {
      const per = tc.summary[kind];
      if (verifyKinds.includes(kind)) {
        for (const b of [...SIZE_BUCKETS.map((x) => x.id), "all" as const]) verify[`${kind}.${b}`] = medianVerification(data, ticker, kind, per[b], tc.entries);
      }
      return [
        kind,
        {
          label: COST_WINDOWS[kind].label,
          buckets: SIZE_BUCKETS.map((b) => ({ ...per[b.id], label: b.label })),
          all: { ...per.all, label: bucketLabel("all") },
        },
      ];
    }),
  ) as CostStatsView["windows"];
  const pools = [...new Set(tc.entries.map((e) => e.pool))].sort();
  return {
    ticker,
    weekends_usable: usable.length,
    weekends_recorded: tc.entries.length,
    windows,
    pool_fees: pools.map((p) => poolFeeView(data, p, bag)),
    verify,
    notes: [COST_NOTES.prices, COST_NOTES.noise, COST_NOTES.privacy, COST_NOTES.attribution],
  };
}

/** Ticker medians per window and bucket, for rows whose own window had too few trades. */
export type CostMedians = TickerCost["summary"];

export function costMedians(data: GapData, ticker: string, usable: readonly WeekendObservation[]): CostMedians | null {
  return data.trades ? tickerCost(data, ticker, usable).summary : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Per weekend row
// ---------------------------------------------------------------------------------------------------------------

function windowCostVerification(id: string, ticker: string, weekendId: string, rec: CostWindowRecord, b: BucketCost, receiptIds: string[]): Verification {
  const inputs: VerifyInput[] = [
    { name: "Ē_buy", value: b.e_buy, detail: `volume-weighted mean effective spread of ${b.matched_buys} buys with a local midpoint (${b.n_buys} buys in the window)` },
    { name: "Ē_sell", value: b.e_sell, detail: `the same over ${b.matched_sells} sells (${b.n_sells} in the window)` },
    { name: "VWAP buys", value: b.vwap_buy, detail: "context: whole window" },
    { name: "VWAP sells", value: b.vwap_sell, detail: "context: whole window" },
    { name: "trades in the window", value: rec.trades, detail: `${rec.anomalous} flagged anomalous and left out; ${rec.unparsed} unreadable`, receipt_ids: receiptIds },
  ];
  const notes: string[] = [COST_NOTES.prices, COST_NOTES.noise, COST_NOTES.privacy, COST_NOTES.attribution];
  if (!rec.complete) notes.unshift(`The window was cut at ${rec.pages.length} pages of 300 trades: the figure covers its newest trades (from ${rec.first ?? "?"}).`);
  if (b.negative_spread) notes.unshift("The measured spread is negative (price moved inside the window): the cost counts as 0.");
  return {
    id,
    label: `Observed one-way cost, ${bucketLabel(b.bucket)} trades, ${COST_WINDOWS[rec.kind].label} (${ticker}, weekend of ${weekendId})`,
    value: b.cost,
    unit: "fraction",
    formula: `${COST_FORMULA}; ${SPREAD_FORMULA}`,
    calculation:
      b.spread === null || b.cost === null
        ? null
        : `cost = max(0, (${pct(b.e_buy!, 3)} ${term(b.e_sell!)}) / 2 / 2) = ${abs3(b.cost)}`,
    inputs,
    sample: null,
    receipt_ids: receiptIds,
    sources: [],
    notes,
  };
}

function netVerification(id: string, ticker: string, weekendId: string, n: NetResultView, receiptIds: string[]): Verification | null {
  if (n.net === null || n.gross === null || n.entry_cost === null || n.exit_cost === null) return null;
  const src = (s: NetResultView["entry_source"], n: number | null) =>
    s === "this_weekend" ? "this weekend's window" : `the ticker's median over ${n ?? "?"} weekends (this window had too few trades of this size)`;
  return {
    id,
    label: `Result after observed costs, ${n.label} (${ticker}, weekend of ${weekendId})`,
    value: n.net,
    unit: "fraction",
    formula: "r_net = (1 + r) · (1 − c_exit) / (1 + c_entry) − 1; r = O_mon / P_obs − 1",
    calculation: `r_net = (1 ${term(n.gross)}) · (1 − ${abs3(n.exit_cost)}) / (1 + ${abs3(n.entry_cost)}) − 1 = ${pct(n.net, 3)}`,
    inputs: [
      { name: "r", value: n.gross, detail: "weekend-to-Monday result before costs (see r)" },
      { name: "c_entry", value: n.entry_cost, detail: `one-way cost at P_obs, from ${src(n.entry_source, n.entry_weekends)}` },
      { name: "c_exit", value: n.exit_cost, detail: `one-way cost at O_mon, from ${src(n.exit_source, n.exit_weekends)}` },
    ],
    sample: null,
    receipt_ids: receiptIds,
    sources: [],
    notes: ["Buying at the weekend price and selling at the Monday open; costs are those observed for trades of this size.", COST_NOTES.noise],
  };
}

/**
 * Cost view of one weekend row. `detail`: add page receipts and verification (board rows, the selected weekend of
 * the ticker). Null when the weekend is not usable or has no recorded trade windows.
 */
export function rowCost(data: GapData, o: WeekendObservation, medians: CostMedians | null, bag: Bag, detail: boolean): RowCostView | null {
  const ticker = o.ticker;
  if (!ticker || o.status !== "usable") return null;
  const entry = data.costEntry(ticker, o.weekendId);
  if (!entry || entry.pool !== o.pool) return null;
  const views: Partial<Record<CostWindowKind, CostWindowView>> = {};
  for (const kind of COST_WINDOW_KINDS) {
    const rec = entry.windows[kind];
    if (rec) views[kind] = windowView(data, ticker, o.weekendId, rec, detail ? bag : null);
  }
  const pick = (kind: CostWindowKind, id: SizeBucketId): { cost: number | null; source: NetResultView["entry_source"]; weekends: number | null } => {
    const own = entry.windows[kind]?.buckets[id];
    if (own && own.status === "ok") return { cost: own.cost, source: "this_weekend", weekends: null };
    const med = medians?.[kind][id];
    return med && med.median_cost !== null && med.n >= MIN_WEEKENDS_FOR_MEDIAN
      ? { cost: med.median_cost, source: "ticker_median", weekends: med.n }
      : { cost: null, source: null, weekends: null };
  };
  const r = o.metrics.r;
  const net: NetResultView[] = SIZE_BUCKETS.map((b) => {
    const entryC = pick("weekend", b.id);
    const exitC = pick("monday_open", b.id);
    return {
      bucket: b.id,
      label: b.label,
      side: "buy_weekend",
      gross: r,
      entry_cost: entryC.cost,
      exit_cost: exitC.cost,
      entry_source: entryC.source,
      exit_source: exitC.source,
      entry_weekends: entryC.weekends,
      exit_weekends: exitC.weekends,
      net: netResult(r, "buy_weekend", entryC.cost, exitC.cost),
    };
  });

  const verify: Record<string, Verification> = {};
  if (detail) {
    for (const kind of COST_WINDOW_KINDS) {
      const rec = entry.windows[kind];
      const view = views[kind];
      if (!rec || !view) continue;
      for (const b of SIZE_BUCKETS) {
        const bc = rec.buckets[b.id];
        if (bc.status !== "ok") continue;
        verify[`cost.${kind}.${b.id}`] = windowCostVerification(`${ticker}.${o.weekendId}.cost.${kind}.${b.id}`, ticker, o.weekendId, rec, bc, view.receipt_ids);
      }
    }
    for (const n of net) {
      const ids = [...(views.weekend?.receipt_ids ?? []), ...(views.monday_open?.receipt_ids ?? [])];
      const v = netVerification(`${ticker}.${o.weekendId}.net.${n.bucket}`, ticker, o.weekendId, n, ids);
      if (v) verify[`net.${n.bucket}`] = v;
    }
  }
  return {
    pool: entry.pool,
    fee: poolFeeView(data, entry.pool, detail ? bag : null),
    weekend: views.weekend ?? null,
    monday_open: views.monday_open ?? null,
    net,
    verify,
  };
}

