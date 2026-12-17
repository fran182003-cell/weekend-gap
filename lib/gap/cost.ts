// Observed trading cost (task B1, design "Coste observado"). Pure, isomorphic, no I/O.
//
// Input: the swaps of one pool in a short time window (from GeckoTerminal `trades/range`, reduced to address-free
// records by lib/data/trades-aggregate.ts). `price_i` is the USD price of the stock token in trade i as the API reports
// it, which is the ratio of the amounts actually swapped (quote amount × quote USD price / stock amount): the pool fee
// and the price impact are inside it. Trades flagged `is_anomalous` are left out.
//
// Effective spread of each trade against the local midpoint just before it (the textbook effective spread, with the
// quote midpoint proxied by the trades themselves, since an AMM pool publishes no quotes):
//
//   m_i  = (VWAP of the buys + VWAP of the sells in the MIDPOINT_LOOKBACK_SEC seconds before trade i) / 2
//   e_i  = 2 · d_i · (price_i − m_i) / m_i          d_i = +1 for a buy (trader receives the stock), −1 for a sell
//
// Per size bucket ($0–1k, $1–5k, $5–25k, > $25k, by the USD volume of the trade), over the trades with a midpoint:
//
//   spread = (Ē_buy + Ē_sell) / 2       Ē_side = Σ usd_i · e_i / Σ usd_i over that side's trades
//   cost   = max(0, spread / 2)         one-way cost of a trade of that size
//
// Averaging the two sides cancels a steady price drift to first order (it raises e_i on one side and lowers it on the
// other). A bucket needs MIN_TRADES_PER_SIDE buys and as many sells with a midpoint; otherwise it is "insufficient
// trades" and has no spread. A first version compared the window VWAP of buys with that of sells; on real windows the
// price can move more inside the window than the spread itself, so it was replaced.
//
// Limits (shown next to every figure): one weekend's spread is still noisy and can be negative (then the cost is 0
// and `negative_spread` says so); the typical cost of a ticker is the median over the weekends with enough trades,
// with its `n`.
import { quantile } from "./stats";

export const SIZE_BUCKETS = [
  { id: "0-1k", label: "$0–1k", min: 0, max: 1_000 },
  { id: "1k-5k", label: "$1k–5k", min: 1_000, max: 5_000 },
  { id: "5k-25k", label: "$5k–25k", min: 5_000, max: 25_000 },
  { id: "25k+", label: "> $25k", min: 25_000, max: null },
] as const satisfies readonly { id: string; label: string; min: number; max: number | null }[];

export type SizeBucketId = (typeof SIZE_BUCKETS)[number]["id"];

export const SIZE_BUCKET_IDS: readonly SizeBucketId[] = SIZE_BUCKETS.map((b) => b.id);

/** Minimum buys and minimum sells in a bucket for its spread to be reported. */
export const MIN_TRADES_PER_SIDE = 5;

/** One swap, without any address: when, which side, the stock token's USD price, amount and USD volume. */
export interface CostTrade {
  /** Unix seconds. */
  at: number;
  side: "buy" | "sell";
  /** USD price of the stock token in this trade (ratio of the swapped amounts). */
  price: number;
  /** Stock-token amount. */
  base: number;
  /** USD volume of the trade. */
  usd: number;
  anomalous: boolean;
}

export type BucketStatus = "ok" | "insufficient_trades";

/** Seconds before a trade whose buys and sells give its local midpoint. */
export const MIDPOINT_LOOKBACK_SEC = 120;

export const SPREAD_FORMULA =
  "spread = (Ē_buy + Ē_sell) / 2, Ē_side = volume-weighted mean of e_i = 2·d_i·(price_i − m_i) / m_i; " +
  `m_i = (VWAP buys + VWAP sells in the ${MIDPOINT_LOOKBACK_SEC} s before trade i) / 2`;
export const COST_FORMULA = "one-way cost = max(0, spread / 2)";

export interface BucketCost {
  /** Bucket id, or "all" for every size together. */
  bucket: SizeBucketId | "all";
  /** Valid trades of the bucket (not anomalous), by side. */
  n_buys: number;
  n_sells: number;
  buy_volume_usd: number;
  sell_volume_usd: number;
  /** VWAP of the bucket's buys / sells over the whole window (context; the spread uses the local midpoint). null without trades. */
  vwap_buy: number | null;
  vwap_sell: number | null;
  /** Trades with a local midpoint (they make the spread), by side. */
  matched_buys: number;
  matched_sells: number;
  /** Volume-weighted mean of e_i over the matched buys / sells (fractions). */
  e_buy: number | null;
  e_sell: number | null;
  /** (e_buy + e_sell) / 2. null unless `status` is ok. */
  spread: number | null;
  /** One-way cost (fraction): max(0, spread / 2). null unless `status` is ok. */
  cost: number | null;
  /** The measured spread was below 0: cost counted as 0. */
  negative_spread: boolean;
  status: BucketStatus;
}

export interface WindowCost {
  /** Trades received (anomalous included). */
  trades: number;
  /** Trades flagged `is_anomalous` (left out). */
  anomalous: number;
  /** Trades used (not anomalous, valid price, amount and volume). */
  used: number;
  /** USD volume of the largest trade used (how big a trade the pool took in the window), null without trades. */
  max_trade_usd: number | null;
  buckets: Record<SizeBucketId, BucketCost>;
  all: BucketCost;
}

/** Bucket of a trade or ticket size in USD ([min, max)); null for a non-positive or non-finite size. */
export function bucketFor(usd: number): SizeBucketId | null {
  if (!Number.isFinite(usd) || usd <= 0) return null;
  for (const b of SIZE_BUCKETS) if (usd >= b.min && (b.max === null || usd < b.max)) return b.id;
  return null;
}

export function bucketLabel(id: SizeBucketId | "all"): string {
  return id === "all" ? "all sizes" : (SIZE_BUCKETS.find((b) => b.id === id)?.label ?? id);
}

const valid = (t: CostTrade) =>
  !t.anomalous && Number.isFinite(t.at) && Number.isFinite(t.price) && t.price > 0 && Number.isFinite(t.base) && t.base > 0 && Number.isFinite(t.usd) && t.usd >= 0;

/** A valid trade with its local midpoint (null when the lookback has no buy or no sell) and its effective spread. */
export interface MatchedTrade extends CostTrade {
  mid: number | null;
  e: number | null;
}

/**
 * Local midpoint and effective spread of every valid trade (time order). Trades in the same second as trade i are not
 * "before" it (their order inside the second is unknown), so they never enter its midpoint.
 */
export function matchTrades(trades: readonly CostTrade[], lookbackSec = MIDPOINT_LOOKBACK_SEC): MatchedTrade[] {
  const list = trades.filter(valid).sort((a, b) => a.at - b.at);
  // Prefix sums of price·base and base per side.
  const n = list.length;
  const pqB = new Float64Array(n + 1);
  const qB = new Float64Array(n + 1);
  const pqS = new Float64Array(n + 1);
  const qS = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const t = list[i];
    const buy = t.side === "buy";
    pqB[i + 1] = pqB[i] + (buy ? t.price * t.base : 0);
    qB[i + 1] = qB[i] + (buy ? t.base : 0);
    pqS[i + 1] = pqS[i] + (buy ? 0 : t.price * t.base);
    qS[i + 1] = qS[i] + (buy ? 0 : t.base);
  }
  const out: MatchedTrade[] = [];
  let lo = 0; // first index with at >= at_i − lookback
  let hi = 0; // first index with at >= at_i (end of "before", exclusive)
  for (let i = 0; i < n; i++) {
    const t = list[i];
    while (lo < n && list[lo].at < t.at - lookbackSec) lo++;
    while (hi < n && list[hi].at < t.at) hi++;
    const qb = qB[hi] - qB[lo];
    const qs = qS[hi] - qS[lo];
    let mid: number | null = null;
    let e: number | null = null;
    if (hi > lo && qb > 0 && qs > 0) {
      mid = ((pqB[hi] - pqB[lo]) / qb + (pqS[hi] - pqS[lo]) / qs) / 2;
      e = (2 * (t.side === "buy" ? 1 : -1) * (t.price - mid)) / mid;
    }
    out.push({ ...t, mid, e });
  }
  return out;
}

/** Spread and cost of a bucket's trades, already matched (`matchTrades`) and filtered to the bucket. */
export function bucketCost(bucket: SizeBucketId | "all", trades: readonly MatchedTrade[], minPerSide = MIN_TRADES_PER_SIDE): BucketCost {
  const side = {
    buy: { n: 0, pq: 0, q: 0, usd: 0, m: 0, eu: 0, u: 0 },
    sell: { n: 0, pq: 0, q: 0, usd: 0, m: 0, eu: 0, u: 0 },
  };
  for (const t of trades) {
    if (!valid(t)) continue;
    const s = side[t.side];
    s.n++;
    s.pq += t.price * t.base;
    s.q += t.base;
    s.usd += t.usd;
    if (t.e !== null && Number.isFinite(t.e)) {
      s.m++;
      // A $0 trade still counts once (weight floor of one cent), so dust cannot divide by zero.
      const w = Math.max(t.usd, 0.01);
      s.eu += w * t.e;
      s.u += w;
    }
  }
  const eBuy = side.buy.u > 0 ? side.buy.eu / side.buy.u : null;
  const eSell = side.sell.u > 0 ? side.sell.eu / side.sell.u : null;
  const ok = side.buy.m >= minPerSide && side.sell.m >= minPerSide && eBuy !== null && eSell !== null;
  const spread = ok ? (eBuy + eSell) / 2 : null;
  return {
    bucket,
    n_buys: side.buy.n,
    n_sells: side.sell.n,
    buy_volume_usd: side.buy.usd,
    sell_volume_usd: side.sell.usd,
    vwap_buy: side.buy.q > 0 ? side.buy.pq / side.buy.q : null,
    vwap_sell: side.sell.q > 0 ? side.sell.pq / side.sell.q : null,
    matched_buys: side.buy.m,
    matched_sells: side.sell.m,
    e_buy: eBuy,
    e_sell: eSell,
    spread,
    cost: spread === null ? null : Math.max(0, spread / 2),
    negative_spread: spread !== null && spread < 0,
    status: ok ? "ok" : "insufficient_trades",
  };
}

/** Spread and cost per size bucket and for all sizes together, over the trades of one window. */
export function windowCost(trades: readonly CostTrade[], minPerSide = MIN_TRADES_PER_SIDE, lookbackSec = MIDPOINT_LOOKBACK_SEC): WindowCost {
  const matched = matchTrades(trades, lookbackSec);
  const byBucket = new Map<SizeBucketId, MatchedTrade[]>(SIZE_BUCKET_IDS.map((id) => [id, []]));
  for (const t of matched) byBucket.get(bucketFor(t.usd) ?? "0-1k")!.push(t); // a $0 trade (dust) goes to the smallest bucket
  const buckets = Object.fromEntries(SIZE_BUCKET_IDS.map((id) => [id, bucketCost(id, byBucket.get(id)!, minPerSide)])) as Record<SizeBucketId, BucketCost>;
  return {
    trades: trades.length,
    anomalous: trades.filter((t) => t.anomalous).length,
    used: matched.length,
    max_trade_usd: matched.length ? Math.max(...matched.map((t) => t.usd)) : null,
    buckets,
    all: bucketCost("all", matched, minPerSide),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Across weekends
// ---------------------------------------------------------------------------------------------------------------

export interface CostSummary {
  bucket: SizeBucketId | "all";
  /** Weekends with enough trades in the bucket (`status` ok). */
  n: number;
  /** Weekends measured but with too few trades in the bucket. */
  insufficient: number;
  /** Weekends with a negative spread among the `n` (cost counted as 0 on those weekends). */
  negative: number;
  median_spread: number | null;
  p25_spread: number | null;
  p75_spread: number | null;
  /** Typical one-way cost: max(0, median spread / 2). */
  median_cost: number | null;
  /** Trades behind the `n` weekends (buys + sells). */
  trades: number;
}

/** Median, quartiles and counts of one bucket's spread over many weekends (type-7 quantiles, as lib/gap/stats.ts). */
export function summarizeCosts(bucket: SizeBucketId | "all", perWeekend: readonly (BucketCost | null | undefined)[]): CostSummary {
  const ok = perWeekend.filter((b): b is BucketCost => !!b && b.status === "ok" && b.spread !== null);
  const spreads = ok.map((b) => b.spread!);
  const median = quantile(spreads, 0.5);
  return {
    bucket,
    n: ok.length,
    insufficient: perWeekend.filter((b) => !!b && b.status !== "ok").length,
    negative: ok.filter((b) => b.spread! < 0).length,
    median_spread: median,
    p25_spread: quantile(spreads, 0.25),
    p75_spread: quantile(spreads, 0.75),
    median_cost: median === null ? null : Math.max(0, median / 2),
    trades: ok.reduce((s, b) => s + b.n_buys + b.n_sells, 0),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Costs applied to a result
// ---------------------------------------------------------------------------------------------------------------

export type TicketSide = "buy_weekend" | "sell_weekend";

/**
 * Result of a weekend round trip after the one-way costs: `buy_weekend` buys at P_obs·(1 + c_entry) and sells at
 * O_mon·(1 − c_exit), so net = (1 + r)·(1 − c_exit) / (1 + c_entry) − 1. `sell_weekend` (standard USD P&L) sells the units
 * worth size_usd at P_obs·(1 − c_entry) and buys the SAME units back at O_mon·(1 + c_exit): per dollar of size,
 * net = (1 − c_entry) − (1 + r)·(1 + c_exit). `r = O_mon / P_obs − 1`. Result as a fraction of size_usd.
 */
export function netResult(r: number | null, side: TicketSide, entryCost: number | null, exitCost: number | null): number | null {
  if (r === null || entryCost === null || exitCost === null || !Number.isFinite(r) || r <= -1) return null;
  if (entryCost < 0 || exitCost < 0 || entryCost >= 1 || exitCost >= 1) return null;
  return side === "buy_weekend" ? ((1 + r) * (1 - exitCost)) / (1 + entryCost) - 1 : (1 - entryCost) - (1 + r) * (1 + exitCost);
}

/**
 * Weekend move with the entry cost (design: "descuento ejecutable"): buying pays (1 + m)·(1 + c) − 1, selling
 * receives (1 + m)·(1 − c) − 1, both relative to C_fri. `m = P_obs / C_fri − 1`.
 */
export function executableMove(m: number | null, side: TicketSide, cost: number | null): number | null {
  if (m === null || cost === null || !Number.isFinite(m) || cost < 0 || cost >= 1) return null;
  return side === "buy_weekend" ? (1 + m) * (1 + cost) - 1 : (1 + m) * (1 - cost) - 1;
}
