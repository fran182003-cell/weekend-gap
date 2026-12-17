// Trade windows of the observed cost (task B1) and their index file, trades.json. Pure (no I/O).
//
// For every usable weekend of every ticker, the measured pool's swaps are read with `trades/range` in two windows:
//   weekend       Sunday 18:00–20:00 ET, one hour each side of the default observation time P_obs (Sunday 19:00 ET):
//                 the cost of entering (or leaving) a position at the weekend price;
//   monday_open   the first 30 minutes after the NYSE open (t_open … t_open + 30 min): the cost of closing at O_mon.
// Pages are 300 trades, newest first, chained with `meta.next_cursor`; at most MAX_TRADE_PAGES per window (a window
// cut there is marked `complete: false` and its figures cover only the newest trades).
//
// Privacy (project rule, A11b): a trades body lists the signer and the transaction of every swap, so no body is
// stored. trades.json keeps, per window, only address-free aggregates (VWAP of buys and of sells, spread, counts and
// USD volume per size bucket) and one receipt per page: endpoint, params, fetched_at, status, sha256 and size of the
// original body. The cursor of pages after the first is kept only as its sha256 (it is an opaque token from the API).
import { cgEndpoints, type CgRequest } from "../cg/endpoints";
import { observationTime, type MarketWeekend } from "../gap/calendar";
import { MIN_TRADES_PER_SIDE, SIZE_BUCKETS, SIZE_BUCKET_IDS, windowCost, type BucketCost, type CostTrade, type SizeBucketId, type WindowCost } from "../gap/cost";

export const TRADES_INDEX_FILE = "trades.json";

export const TRADES_PER_PAGE = 300;
export const MAX_TRADE_PAGES = 12;

export type CostWindowKind = "weekend" | "monday_open";
export const COST_WINDOW_KINDS: readonly CostWindowKind[] = ["weekend", "monday_open"];

export const COST_WINDOWS: Readonly<Record<CostWindowKind, { label: string; anchor: string; before_sec: number; after_sec: number }>> = Object.freeze({
  weekend: { label: "Sunday 18:00–20:00 ET (P_obs ± 1 h)", anchor: "p_obs (Sunday 19:00 ET)", before_sec: 3600, after_sec: 3600 },
  monday_open: { label: "Monday 09:30–10:00 ET (first 30 min after the open)", anchor: "t_open (NYSE open)", before_sec: 0, after_sec: 1800 },
});

export interface CostWindowRange {
  from: Date;
  to: Date;
}

/** Time range of a cost window for one weekend. */
export function costWindowRange(weekend: MarketWeekend, kind: CostWindowKind): CostWindowRange {
  const def = COST_WINDOWS[kind];
  const anchor = kind === "weekend" ? observationTime(weekend, "sun19") : weekend.tOpen;
  return { from: new Date(anchor.getTime() - def.before_sec * 1000), to: new Date(anchor.getTime() + def.after_sec * 1000) };
}

/** `YYYY-MM-DDTHH:MM` in UTC, the format `trades/range` takes. */
export function utcMinute(d: Date): string {
  return d.toISOString().slice(0, 16);
}

/** `trades/range` request of one page (anomalous trades included, so they can be counted and left out here). */
export function tradesRequest(pool: string, range: CostWindowRange, cursor?: string): CgRequest {
  return cgEndpoints.tradesRange(pool, {
    from: utcMinute(range.from),
    to: utcMinute(range.to),
    per_page: TRADES_PER_PAGE,
    include_anomalous: true,
    ...(cursor ? { cursor } : {}),
  });
}

// ---------------------------------------------------------------------------------------------------------------
// trades.json
// ---------------------------------------------------------------------------------------------------------------

export interface TradePageReceipt {
  endpoint: string;
  /** Request params; `cursor` is left out (see `cursor_sha256`). */
  params: Record<string, string | number | boolean>;
  page: number;
  /** sha256 of the `cursor` param sent (pages after the first), else null. */
  cursor_sha256: string | null;
  fetched_at: string;
  status: number;
  /** sha256 of the original (unstored) body. */
  sha256: string;
  bytes: number;
  /** Trades in the page. */
  trades: number;
}

export interface CostWindowRecord extends WindowCost {
  kind: CostWindowKind;
  from: string;
  to: string;
  /** False when the window was cut at MAX_TRADE_PAGES pages (figures cover the newest trades only). */
  complete: boolean;
  /** Trades that could not be read for the stock token (no side, price or amount). */
  unparsed: number;
  /** Earliest and latest trade used (ISO), null without trades. */
  first: string | null;
  last: string | null;
  pages: TradePageReceipt[];
}

export interface PoolFeeRecord {
  /** `pool_fee_percentage` of `/onchain/networks/solana/pools/{pool}` at snapshot time (percent, e.g. 0.25), or null. */
  pool_fee_percentage: number | null;
  name: string | null;
  dex: string | null;
  /** Snapshot entry id of the stored pool body (it has no trader data). */
  entry_id: string | null;
}

export interface TradesIndexEntry {
  ticker: string;
  weekend: string;
  pool: string;
  windows: Partial<Record<CostWindowKind, CostWindowRecord>>;
}

export interface TradesIndex {
  format: 1;
  note: string;
  privacy: string;
  observation: "sun19";
  min_trades_per_side: number;
  buckets: { id: SizeBucketId; label: string; min_usd: number; max_usd: number | null }[];
  windows: typeof COST_WINDOWS;
  pools: Record<string, PoolFeeRecord>;
  entries: Record<string, TradesIndexEntry>;
}

export function emptyTradesIndex(): TradesIndex {
  return {
    format: 1,
    note:
      "Derived index (not an API response). Observed trading cost per ticker, weekend and size bucket from " +
      "GeckoTerminal trades/range on the measured pool (lib/gap/cost.ts): VWAP of buys and of sells, " +
      "spread = (VWAP_buy - VWAP_sell) / mid, one-way cost = max(0, spread / 2); anomalous trades left out; a bucket " +
      `needs ${MIN_TRADES_PER_SIDE} buys and ${MIN_TRADES_PER_SIDE} sells.`,
    privacy:
      "No trades body is stored: they list the signer and transaction of every swap. Only address-free aggregates and " +
      "the receipt of each page (endpoint, params, fetched_at, status, sha256 and size of the original body).",
    observation: "sun19",
    min_trades_per_side: MIN_TRADES_PER_SIDE,
    buckets: SIZE_BUCKETS.map((b) => ({ id: b.id, label: b.label, min_usd: b.min, max_usd: b.max })),
    windows: COST_WINDOWS,
    pools: {},
    entries: {},
  };
}

export const tradesKey = (ticker: string, weekendId: string) => `${ticker}:${weekendId}`;

/** The pool fee as a number (the API sends a string, a number or null). */
export function poolFeeOf(body: unknown): PoolFeeRecord {
  const d = (body as { data?: { attributes?: Record<string, unknown>; relationships?: { dex?: { data?: { id?: unknown } } } } } | null)?.data;
  const raw = d?.attributes?.pool_fee_percentage;
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  const name = d?.attributes?.name;
  const dex = d?.relationships?.dex?.data?.id;
  return {
    pool_fee_percentage: Number.isFinite(n) ? n : null,
    name: typeof name === "string" ? name : null,
    dex: typeof dex === "string" ? dex : null,
    entry_id: null,
  };
}

/**
 * Re-derives what can be re-derived from a stored window record (the trades themselves are not stored) and returns
 * the problems: counts per bucket add up to the "all" counts and to `used`, matched trades never exceed the trades,
 * and every status / spread / cost follows from the matched counts and the per-side means.
 */
export function checkCostWindow(where: string, rec: CostWindowRecord, minPerSide = MIN_TRADES_PER_SIDE): string[] {
  const problems: string[] = [];
  const close = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)));
  const check = (b: BucketCost, label: string) => {
    if (b.matched_buys > b.n_buys || b.matched_sells > b.n_sells) problems.push(`${where} ${label}: more matched trades than trades`);
    const ok = b.matched_buys >= minPerSide && b.matched_sells >= minPerSide && b.e_buy !== null && b.e_sell !== null;
    if ((b.status === "ok") !== ok) problems.push(`${where} ${label}: status ${b.status} does not follow from ${b.matched_buys} / ${b.matched_sells} matched trades`);
    if (!ok) {
      if (b.spread !== null || b.cost !== null) problems.push(`${where} ${label}: spread without enough trades`);
      return;
    }
    const spread = (b.e_buy! + b.e_sell!) / 2;
    if (!close(b.spread, spread) || !close(b.cost, Math.max(0, spread / 2)) || b.negative_spread !== spread < 0) {
      problems.push(`${where} ${label}: spread or cost does not follow from the per-side means`);
    }
  };
  let buys = 0;
  let sells = 0;
  for (const id of SIZE_BUCKET_IDS) {
    const b = rec.buckets[id];
    if (!b) {
      problems.push(`${where}: bucket ${id} missing`);
      continue;
    }
    check(b, id);
    buys += b.n_buys;
    sells += b.n_sells;
  }
  check(rec.all, "all");
  if (buys !== rec.all.n_buys || sells !== rec.all.n_sells) problems.push(`${where}: bucket counts do not add up to the all-sizes counts`);
  if (buys + sells !== rec.used) problems.push(`${where}: ${buys + sells} trades in buckets, ${rec.used} used`);
  const pageTrades = rec.pages.reduce((s, p) => s + p.trades, 0);
  if (pageTrades !== rec.trades) problems.push(`${where}: pages list ${pageTrades} trades, record says ${rec.trades}`);
  if (rec.used + rec.unparsed > rec.trades) problems.push(`${where}: more trades used than received`);
  for (const p of rec.pages) {
    if (!/^[0-9a-f]{64}$/.test(p.sha256)) problems.push(`${where}: page ${p.page} without a sha256`);
    if ("cursor" in p.params) problems.push(`${where}: page ${p.page} keeps the raw cursor`);
  }
  return problems;
}

/** The trades.json record of one window, from the address-free trades of all its pages. */
export function costWindowRecord(
  kind: CostWindowKind,
  range: CostWindowRange,
  pages: readonly TradePageReceipt[],
  trades: readonly CostTrade[],
  unparsed: number,
  complete: boolean,
): CostWindowRecord {
  const cost = windowCost(trades);
  const times = trades.filter((t) => !t.anomalous).map((t) => t.at);
  const iso = (s: number) => new Date(s * 1000).toISOString();
  return {
    kind,
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    complete,
    ...cost,
    trades: trades.length + unparsed,
    unparsed,
    first: times.length ? iso(Math.min(...times)) : null,
    last: times.length ? iso(Math.max(...times)) : null,
    pages: pages.map((p) => ({ ...p, params: { ...p.params } })),
  };
}
