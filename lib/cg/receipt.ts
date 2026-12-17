// Receipts: where every number comes from (C2 / RX5).
//
// Each API or RPC response the app uses carries a Receipt with the request (endpoint + params), when it was fetched,
// the HTTP status and the sha256 of the raw body exactly as received (for gzip-stored snapshot bodies: of the
// *uncompressed* body). This module is isomorphic (no Node or server imports), so client components can import its
// types; `components/ReceiptPopover.tsx` (`ReceiptView`) is structurally compatible with `Receipt`.

export type ReceiptSource = "coingecko" | "solana-rpc" | "jupiter";

/** "live" = fetched now from the API / RPC; "snapshot" = served from the recorded, hashed snapshot. */
export type ReceiptOrigin = "live" | "snapshot";

/** Query parameters of an HTTP API call. `undefined` values are dropped. */
export type QueryParams = Record<string, string | number | boolean | undefined>;

export interface Receipt {
  source: ReceiptSource;
  /**
   * CoinGecko: the API path with the real ids, e.g. `/onchain/networks/solana/pools/<pool>/ohlcv/minute`.
   * Solana RPC: the JSON-RPC method, e.g. `getAccountInfo`. Jupiter: the full URL without query.
   */
  endpoint: string;
  /** CoinGecko / Jupiter: query params. Solana RPC: `{ method, params: [...] }` (the JSON-RPC params array). */
  params: Record<string, unknown>;
  /** ISO timestamp of the response. */
  fetched_at: string;
  /** Hex sha256 of the raw response body (uncompressed). */
  sha256: string;
  /** Size of the raw body in bytes (uncompressed). */
  bytes: number;
  /** HTTP status of the recorded response. */
  status: number;
  origin: ReceiptOrigin;
  /** Snapshot date (YYYY-MM-DD) when `origin` is "snapshot". */
  snapshot_date?: string;
  /** File inside the snapshot directory, when `origin` is "snapshot". */
  file?: string;
  /** Solana slot of the RPC response (`result.context.slot`). */
  slot?: number;
  /** Who served an RPC call: a label, never a URL that could carry credentials. */
  via?: string;
}

/** Drops `undefined` / `null`, sorts keys and turns primitive values into strings (as they travel in a query). */
export function normalizeQuery(params: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(params ?? {}).sort()) {
    const value = (params ?? {})[key];
    if (value === undefined || value === null) continue;
    out[key] = typeof value === "object" ? stableStringify(value) : String(value);
  }
  return out;
}

/** JSON.stringify with object keys sorted at every level (arrays keep their order). */
export function stableStringify(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

/**
 * Identity of a request, independent of key order and of `5` vs `"5"` in query params. Used to find a recorded
 * response in the snapshot and as the cache key. For Solana RPC, `params` is the JSON-RPC params array.
 */
export function requestKey(source: ReceiptSource, endpoint: string, params: Record<string, unknown> | readonly unknown[]): string {
  const normalized = source === "solana-rpc" ? stableStringify(params) : stableStringify(normalizeQuery(params as Record<string, unknown>));
  return `${source} ${endpoint} ${normalized}`;
}
