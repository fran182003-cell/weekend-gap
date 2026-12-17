// CoinGecko endpoints used by Weekend Gap, as plain request descriptions `{ endpoint, params }`.
//
// Pure and isomorphic: the same description is sent live by `lib/cg/client.ts`, looked up in the snapshot by
// `lib/data/snapshot.ts` and recorded by `scripts/snapshot.ts`, so all three agree on the request identity
// (`requestKey` in `receipt.ts`).
// "Analyst" marks endpoints that need the Analyst plan.

import type { QueryParams } from "./receipt";

export interface CgRequest {
  endpoint: string;
  params: QueryParams;
}

export const SOLANA = "solana";

/** Base58 / slug check for path segments: no slashes, query or traversal can be injected into a path. */
const SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;

function seg(value: string, what: string): string {
  if (!SEGMENT.test(value) || value === "." || value === "..") {
    throw new TypeError(`Invalid ${what}: ${JSON.stringify(value).slice(0, 80)}`);
  }
  return value;
}

export type OhlcvTimeframe = "day" | "hour" | "minute";

export interface OhlcvParams {
  aggregate?: number;
  before_timestamp?: number;
  limit?: number;
  currency?: "usd" | "token";
  include_empty_intervals?: boolean;
  token?: "base" | "quote" | string;
}

export interface TradesRangeParams {
  /** UTC `YYYY-MM-DDTHH:MM`. */
  from: string;
  /** UTC `YYYY-MM-DDTHH:MM`. */
  to: string;
  per_page?: number;
  cursor?: string;
  trade_volume_in_usd_greater_than?: number;
  include_anomalous?: boolean;
  token?: string;
}

export const cgEndpoints = {
  /** All RWAs (id, symbol, asset_type). */
  rwasList(): CgRequest {
    return { endpoint: "/rwas/list", params: {} };
  },

  /** RWA markets, e.g. `{ asset_type: "stock", order: "volume_desc", per_page: 250 }`. */
  rwasMarkets(params: QueryParams): CgRequest {
    return { endpoint: "/rwas/markets", params };
  },

  /** One RWA; with `tokens: true` it lists the tokenized versions and their mints per platform. */
  rwa(id: string, params: { tokens?: boolean } = { tokens: true }): CgRequest {
    return { endpoint: `/rwas/${seg(id, "RWA id")}`, params };
  },

  /** Price history of an RWA (B5). */
  rwaMarketChart(id: string, params: QueryParams): CgRequest {
    return { endpoint: `/rwas/${seg(id, "RWA id")}/market_chart`, params };
  },

  /** Pools of a token (20 per page). */
  tokenPools(mint: string, params: QueryParams = { include: "base_token,quote_token,dex", include_inactive_source: true }, network = SOLANA): CgRequest {
    return { endpoint: `/onchain/networks/${seg(network, "network")}/tokens/${seg(mint, "token address")}/pools`, params };
  },

  /** Top holders of a token. */
  topHolders(mint: string, params: QueryParams = { holders: 20 }, network = SOLANA): CgRequest {
    return { endpoint: `/onchain/networks/${seg(network, "network")}/tokens/${seg(mint, "token address")}/top_holders`, params };
  },

  /** One pool (current price, reserve, volume). */
  pool(address: string, params: QueryParams = {}, network = SOLANA): CgRequest {
    return { endpoint: `/onchain/networks/${seg(network, "network")}/pools/${seg(address, "pool address")}`, params };
  },

  /** Pool OHLCV. 5-minute candles: `ohlcv(pool, "minute", { aggregate: 5, ... })` (history back to 2025: Analyst). */
  ohlcv(pool: string, timeframe: OhlcvTimeframe, params: OhlcvParams, network = SOLANA): CgRequest {
    return {
      endpoint: `/onchain/networks/${seg(network, "network")}/pools/${seg(pool, "pool address")}/ohlcv/${timeframe}`,
      params: { ...params },
    };
  },

  /** Trades of a pool in a time range, newest first, 300 per page, paged with `meta.next_cursor` (Analyst). */
  tradesRange(pool: string, params: TradesRangeParams, network = SOLANA): CgRequest {
    return { endpoint: `/onchain/networks/${seg(network, "network")}/pools/${seg(pool, "pool address")}/trades/range`, params: { ...params } };
  },

  /** Token balances of a wallet, e.g. `{ networks: "solana", per_page: 100 }` (Analyst). */
  walletBalances(address: string, params: QueryParams = { networks: SOLANA, per_page: 100 }): CgRequest {
    return { endpoint: `/onchain/wallets/${seg(address, "wallet address")}/balances`, params };
  },

  /** Pool screener (Analyst). Only a cross-check in this project. */
  megafilter(params: QueryParams): CgRequest {
    return { endpoint: "/onchain/pools/megafilter", params };
  },
} as const;

