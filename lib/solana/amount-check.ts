// How the CoinGecko balance and the Solana RPC amount of a position compare (B9 #4). Pure and isomorphic: the server
// decides it (lib/solana/holdings.ts) and the wallet page words it (lib/wallet/exposure.ts).

export type AmountCheck = "match" | "moved" | "mismatch" | "coingecko_only" | "rpc_only";

/**
 * Largest relative difference between the CoinGecko balance and the Solana RPC amount that is still read as "the balance
 * moved between two reads" and not as a contradiction: 1 %.
 *
 * Why not exact equality: the two sources are never read at the same instant (CoinGecko answers from a cache updated at
 * `last_updated_at`, the RPC is read afterwards), so an account that trades differs a little.
 * On a pool vault that trades every few minutes the difference stays around a tenth of a percent.
 *
 * Why 1 %: it leaves room over that, and it is an engineering threshold, not a derived
 * one. What it must not hide are real contradictions (a decimals or token mix-up changes the amount by a factor; a token
 * account that one source does not count removes that account's whole share), and those are far above 1 % in the cases
 * we know. Above 1 % the amounts really disagree and `mismatch` stays. The label of `moved` states the two amounts, the
 * two times and the difference, so nothing is hidden.
 */
export const MOVED_TOLERANCE = 0.01;

/** How the two amounts differ (only when both sources answered and the amounts are not equal). */
export interface AmountDiff {
  /** |CoinGecko − RPC| / max(CoinGecko, RPC), between 0 and 1. */
  relative: number;
  coingeckoRaw: string;
  rpcRaw: string;
  /** The same amounts as `raw / 10^decimals` (the unit the price refers to). */
  coingeckoAmount: number;
  rpcAmount: number;
  /** When CoinGecko last updated this wallet (its `last_updated_at`), or the time of our read if it gave none. */
  coingeckoAt: string | null;
  /** When the RPC was read by this server (the receipt time), and the slot. */
  rpcAt: string | null;
  rpcSlot: number | null;
}

/** Relative difference of two raw integer amounts, exact in BigInt until the final division. */
export function relativeDifference(a: string, b: string): number {
  const x = BigInt(a);
  const y = BigInt(b);
  const max = x > y ? x : y;
  if (max === BigInt(0)) return 0;
  const diff = x > y ? x - y : y - x;
  // Scale before dividing so that tiny differences of huge amounts are not lost to integer division.
  return Number((diff * BigInt(1_000_000_000)) / max) / 1e9;
}
