// Aggregates of a GeckoTerminal `trades/range` body without any address (task A11b, the project's privacy rule).
//
// A trades body lists, per swap, the signer (`tx_from_address`) and the transaction hash. Those identify the people
// who traded, so the repo never keeps the body: only these aggregates and the sha256 of the original body. Pure,
// isomorphic, no I/O.
import type { CostTrade } from "../gap/cost";

export interface TradeAggregate {
  /** Trades in the body (all of them, anomalous included). */
  n: number;
  /** Trades flagged `is_anomalous` by GeckoTerminal; they are left out of the VWAP and the price range. */
  anomalous: number;
  buys: number;
  sells: number;
  /** Earliest and latest `block_timestamp` (ISO, as returned), or null when there are no trades. */
  first: string | null;
  last: string | null;
  /** Sum of `volume_in_usd` of the non-anomalous trades. */
  volume_usd: number;
  /** Sum of the base-token amounts of the non-anomalous trades. */
  base_amount: number;
  /**
   * Volume-weighted average price of the base token in USD over the non-anomalous trades:
   * Σ (price_i × amount_i) / Σ amount_i, where amount_i is the base-token amount of trade i and price_i its USD price.
   */
  vwap_usd: number | null;
  /** Lowest and highest base-token USD price among the non-anomalous trades. */
  min_price_usd: number | null;
  max_price_usd: number | null;
}

interface TradeAttributes {
  block_timestamp?: unknown;
  kind?: unknown;
  from_token_address?: unknown;
  to_token_address?: unknown;
  from_token_amount?: unknown;
  to_token_amount?: unknown;
  price_from_in_usd?: unknown;
  price_to_in_usd?: unknown;
  volume_in_usd?: unknown;
  is_anomalous?: unknown;
}

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Aggregates the trades of `body` (a `trades/range` or `trades` response) for the token `baseMint`.
 * Trades where `baseMint` is neither side are counted in `n` but ignored for prices and amounts.
 * Throws `TypeError` if `body.data` is not an array.
 */
export function aggregateTrades(body: unknown, baseMint: string): TradeAggregate {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new TypeError("trades body without a data array");
  const out: TradeAggregate = {
    n: data.length,
    anomalous: 0,
    buys: 0,
    sells: 0,
    first: null,
    last: null,
    volume_usd: 0,
    base_amount: 0,
    vwap_usd: null,
    min_price_usd: null,
    max_price_usd: null,
  };
  let pq = 0;
  for (const t of data) {
    const a = ((t as { attributes?: TradeAttributes } | null)?.attributes ?? {}) as TradeAttributes;
    const ts = typeof a.block_timestamp === "string" ? a.block_timestamp : null;
    if (ts) {
      if (out.first === null || ts < out.first) out.first = ts;
      if (out.last === null || ts > out.last) out.last = ts;
    }
    if (a.kind === "buy") out.buys++;
    else if (a.kind === "sell") out.sells++;
    if (a.is_anomalous === true) {
      out.anomalous++;
      continue;
    }
    let price: number | null = null;
    let amount: number | null = null;
    if (a.from_token_address === baseMint) {
      price = num(a.price_from_in_usd);
      amount = num(a.from_token_amount);
    } else if (a.to_token_address === baseMint) {
      price = num(a.price_to_in_usd);
      amount = num(a.to_token_amount);
    }
    if (price === null || amount === null || price <= 0 || amount <= 0) continue;
    out.base_amount += amount;
    pq += price * amount;
    out.volume_usd += num(a.volume_in_usd) ?? 0;
    out.min_price_usd = out.min_price_usd === null ? price : Math.min(out.min_price_usd, price);
    out.max_price_usd = out.max_price_usd === null ? price : Math.max(out.max_price_usd, price);
  }
  out.vwap_usd = out.base_amount > 0 ? pq / out.base_amount : null;
  return out;
}

/** Address-free trade records of a `trades/range` page (B1), plus the trades that could not be read for `baseMint`. */
export interface CostTradesOfBody {
  trades: CostTrade[];
  /** Trades where `baseMint` is neither side, or the timestamp, price, amount or volume is missing. */
  unparsed: number;
}

/**
 * Reduces a `trades/range` body to what the cost estimate needs (lib/gap/cost.ts): time, side, the stock token's USD
 * price, its amount and the USD volume. The side comes from the token flow (the trader receives `baseMint`: buy;
 * gives it: sell), not from `kind`, so it does not depend on which token the pool lists first. Signers, transaction
 * hashes and block numbers are dropped here and never leave this function.
 * Throws `TypeError` if `body.data` is not an array.
 */
export function costTrades(body: unknown, baseMint: string): CostTradesOfBody {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new TypeError("trades body without a data array");
  const trades: CostTrade[] = [];
  let unparsed = 0;
  for (const t of data) {
    const a = ((t as { attributes?: TradeAttributes } | null)?.attributes ?? {}) as TradeAttributes;
    const at = typeof a.block_timestamp === "string" ? Date.parse(a.block_timestamp) : NaN;
    let side: CostTrade["side"] | null = null;
    let price: number | null = null;
    let base: number | null = null;
    if (a.to_token_address === baseMint) {
      side = "buy";
      price = num(a.price_to_in_usd);
      base = num(a.to_token_amount);
    } else if (a.from_token_address === baseMint) {
      side = "sell";
      price = num(a.price_from_in_usd);
      base = num(a.from_token_amount);
    }
    const usd = num(a.volume_in_usd);
    if (side === null || price === null || base === null || usd === null || !Number.isFinite(at) || price <= 0 || base <= 0 || usd < 0) {
      unparsed++;
      continue;
    }
    trades.push({ at: Math.floor(at / 1000), side, price, base, usd, anomalous: a.is_anomalous === true });
  }
  return { trades, unparsed };
}
