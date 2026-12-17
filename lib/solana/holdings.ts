// Wallet holdings in tokenized stocks (A10): CoinGecko wallet balances (Analyst) filtered to the universe, contrasted
// with the Solana RPC (token accounts by mint) and the Token-2022 flags of each held mint. Server only (it uses the
// data source's error types); the reader is a parameter so the tests run on the recorded responses.
//
// Valuation rule the only one used here:
//   value = amount_raw / 10^decimals × price_usd   (price per raw token from GeckoTerminal; equals CoinGecko value_usd)
// Never `uiAmount × price`: `uiAmount` includes the Scaled UI Amount multiplier (dividends) and would overstate the
// position (SPYx). `uiAmount` is reported only as the share-equivalent amount a wallet shows.
//
// Sources and fallbacks (risk 5, change 2): every call goes through `DataSource` (`ds.cg` / `ds.rpc`), so a failing
// or rate-limited API / RPC falls back to the recorded snapshot and says so in `sources` and in each receipt.
//   amount   CoinGecko `balance_raw` when CoinGecko lists the token; else the RPC sum of the owner's accounts.
//   check    the other source's amount (`match` / `moved` / `mismatch` / `coingecko_only` / `rpc_only`): equal is `match`,
//            a small difference between reads taken at different times is `moved`, a large one `mismatch` (see MOVED_TOLERANCE).
//   price    CoinGecko `price_usd` of the balance; else the GeckoTerminal price of the token's largest stable pool.
import { CgError } from "../cg/client";
import { cgEndpoints, type CgRequest } from "../cg/endpoints";
import type { Receipt } from "../cg/receipt";
import { DataUnavailableError, type DataSource, type FallbackReason, type Origin } from "../data/source";
import { z } from "zod";

import { assertSolanaAddress } from "./address";
import { MOVED_TOLERANCE, relativeDifference, type AmountCheck, type AmountDiff } from "./amount-check";
import { readAddressInfo, type AddressInfo, type KnownPool } from "./account-kind";
import { readMintFlags, type MintFlags } from "./mint";
import { readTokenAccountsByMint, rpcCalls, type RpcCall, type TokenAccount } from "./rpc";
import type { UniverseToken } from "./universe";

export type HoldingsReader = Pick<DataSource, "cg" | "rpc">;

export const VALUATION_RULE = "amount_raw / 10^decimals × GeckoTerminal price (never uiAmount × price)";
export const BALANCES_PER_PAGE = 100;
/** CoinGecko lists holdings by value, 100 per page; dust-heavy wallets can push a small xStock past page 1. */
export const MAX_BALANCE_PAGES = 3;
const RPC_CONCURRENCY = 4;

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const STABLE_QUOTES = new Set([USDC, USDT]);

// ---------------------------------------------------------------------------------------------------------------
// Requests (also what the snapshot must record for a demo wallet)
// ---------------------------------------------------------------------------------------------------------------

/** Page 1 uses the same params (`networks=solana`, `per_page=100`). */
export function walletBalancesRequest(address: string, page = 1): CgRequest {
  const base = cgEndpoints.walletBalances(assertSolanaAddress(address), { networks: "solana", per_page: BALANCES_PER_PAGE });
  return page === 1 ? base : { endpoint: base.endpoint, params: { ...base.params, page } };
}

/** Pools of a mint, for the fallback price (same request as the universe build). */
export function tokenPoolsRequest(mint: string): CgRequest {
  return cgEndpoints.tokenPools(assertSolanaAddress(mint, "mint"));
}

/** Every request `readWalletHoldings` can make for `owner` (page 1 of the balances; pools only when needed). */
export function holdingsRequests(owner: string, universe: readonly UniverseToken[]): { cg: CgRequest[]; rpc: RpcCall[] } {
  return {
    cg: [walletBalancesRequest(owner), ...universe.map((t) => tokenPoolsRequest(t.mint))],
    rpc: universe.flatMap((t) => [rpcCalls.tokenAccountsByMint(owner, t.mint), rpcCalls.mintAccount(t.mint)]),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Pure helpers (amounts as integer strings; no float until the final value)
// ---------------------------------------------------------------------------------------------------------------

const RAW = /^\d+$/;

/** Sum of raw integer amounts, exact. */
export function sumRaw(amounts: readonly string[]): string {
  let total = BigInt(0);
  for (const a of amounts) {
    if (!RAW.test(a)) throw new RangeError("raw amount is not an unsigned integer");
    total += BigInt(a);
  }
  return total.toString();
}

/** `raw / 10^decimals` as an exact decimal string (e.g. "425148454447", 8 → "4251.48454447"). */
export function rawToDecimalString(raw: string, decimals: number): string {
  if (!RAW.test(raw)) throw new RangeError("raw amount is not an unsigned integer");
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new RangeError("invalid decimals");
  const digits = raw.replace(/^0+(?=\d)/, "");
  if (decimals === 0) return digits;
  const padded = digits.padStart(decimals + 1, "0");
  const int = padded.slice(0, padded.length - decimals);
  const frac = padded.slice(padded.length - decimals).replace(/0+$/, "");
  return frac ? `${int}.${frac}` : int;
}

export function rawToNumber(raw: string, decimals: number): number {
  return Number(rawToDecimalString(raw, decimals));
}

/** Position value in USD: raw amount scaled by decimals, times the price per raw token. */
export function positionValueUsd(amountRaw: string, decimals: number, priceUsd: number): number {
  if (!Number.isFinite(priceUsd) || priceUsd < 0) throw new RangeError("invalid price");
  return rawToNumber(amountRaw, decimals) * priceUsd;
}

/** Share-equivalent amount shown by wallets: raw amount × multiplier, truncated to `decimals` (as Token-2022 does). */
export function estimateUiAmount(amountRaw: string, decimals: number, multiplier: number): number {
  const scaled = rawToNumber(amountRaw, decimals) * multiplier;
  const f = 10 ** Math.min(decimals, 12);
  return Math.floor(scaled * f + 1e-9) / f;
}

function positiveNumber(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Errors → stable reason codes (no messages: they could carry URLs or user input)
// ---------------------------------------------------------------------------------------------------------------

export type IssueReason =
  | "no_snapshot"
  | "not_in_snapshot"
  | "rpc_method_not_allowed"
  | `coingecko_${CgError["kind"]}`
  | "invalid_response"
  | "invalid_mint_data"
  | "invalid_address"
  | "no_stable_pool"
  | "unexpected_error";

/**
 * Next.js can bundle a module twice (once for a page, once for a route handler) while the data source is a
 * process-wide singleton created by whichever bundle ran first. `instanceof` then fails across bundles, so errors that
 * come out of the data source are recognised by their `name` (set in each class constructor).
 */
function isNamed(err: unknown, name: string): boolean {
  return err instanceof Error && err.name === name;
}

export function issueReason(err: unknown): IssueReason {
  if (isNamed(err, "DataUnavailableError")) return (err as DataUnavailableError).reason;
  if (isNamed(err, "CgError")) return `coingecko_${(err as CgError).kind}`;
  if (isNamed(err, "RpcResponseError")) return "invalid_response";
  if (isNamed(err, "MintFlagsError")) return "invalid_mint_data";
  if (isNamed(err, "InvalidAddressError")) return "invalid_address";
  return "unexpected_error";
}

function issueFallback(err: unknown): FallbackReason | null {
  return isNamed(err, "DataUnavailableError") ? (err as DataUnavailableError).fallback : null;
}

export interface Issue {
  source: "coingecko" | "rpc" | "mint" | "price";
  ticker?: string;
  reason: IssueReason;
  /** Live failure that led to the (failed) snapshot lookup, if any. */
  fallback: FallbackReason | null;
}

// ---------------------------------------------------------------------------------------------------------------
// CoinGecko wallet balances
// ---------------------------------------------------------------------------------------------------------------

const balanceEntry = z.object({
  network: z.string(),
  address: z.string(),
  decimals: z.number().int().min(0).max(255),
  balance_raw: z.string().regex(RAW),
  price_usd: z.string().nullable().optional(),
  value_usd: z.string().nullable().optional(),
  symbol: z.string().optional(),
});

const balancesBody = z.object({
  data: z.object({
    attributes: z.object({
      total_holdings: z.number().int().min(0),
      networks: z.array(z.object({ network: z.string(), last_updated_at: z.string().optional() })).optional(),
      balances: z.array(z.unknown()),
    }),
  }),
});

export type CgBalance = z.infer<typeof balanceEntry>;

interface Meta {
  receipt: Receipt;
  origin: Origin;
  fallback: FallbackReason | null;
}

interface BalancesRead {
  byMint: Map<string, CgBalance>;
  pages: number;
  totalHoldings: number;
  /** Not every holding was read (page limit or a later page unavailable): a missing token is "unknown", not 0. */
  truncated: boolean;
  lastUpdatedAt: string | null;
  metas: Meta[];
}

async function readBalances(reader: HoldingsReader, owner: string, mints: ReadonlySet<string>, issues: Issue[]): Promise<BalancesRead | null> {
  const byMint = new Map<string, CgBalance>();
  const metas: Meta[] = [];
  let totalHoldings = 0;
  let seen = 0;
  let lastUpdatedAt: string | null = null;
  for (let page = 1; page <= MAX_BALANCE_PAGES; page++) {
    let res;
    try {
      res = await reader.cg<unknown>(walletBalancesRequest(owner, page));
    } catch (err) {
      issues.push({ source: "coingecko", reason: issueReason(err), fallback: issueFallback(err) });
      return page === 1 ? null : { byMint, pages: page - 1, totalHoldings, truncated: true, lastUpdatedAt, metas };
    }
    const body = balancesBody.safeParse(res.data);
    if (!body.success) {
      issues.push({ source: "coingecko", reason: "invalid_response", fallback: null });
      return page === 1 ? null : { byMint, pages: page - 1, totalHoldings, truncated: true, lastUpdatedAt, metas };
    }
    metas.push({ receipt: res.receipt, origin: res.origin, fallback: res.fallback });
    const attrs = body.data.data.attributes;
    totalHoldings = attrs.total_holdings;
    lastUpdatedAt = attrs.networks?.find((n) => n.network === "solana")?.last_updated_at ?? lastUpdatedAt;
    for (const raw of attrs.balances) {
      seen++;
      const entry = balanceEntry.safeParse(raw);
      if (!entry.success || entry.data.network !== "solana" || !mints.has(entry.data.address)) continue;
      const prev = byMint.get(entry.data.address);
      // The same token twice (should not happen): add the raw amounts.
      byMint.set(entry.data.address, prev ? { ...prev, balance_raw: sumRaw([prev.balance_raw, entry.data.balance_raw]) } : entry.data);
    }
    const allFound = byMint.size === mints.size;
    if (seen >= totalHoldings || attrs.balances.length < BALANCES_PER_PAGE || allFound) {
      return { byMint, pages: page, totalHoldings, truncated: false, lastUpdatedAt, metas };
    }
  }
  return { byMint, pages: MAX_BALANCE_PAGES, totalHoldings, truncated: true, lastUpdatedAt, metas };
}

// ---------------------------------------------------------------------------------------------------------------
// Fallback price: largest stable-quote pool of the token (GeckoTerminal price, same unit as `price_usd`)
// ---------------------------------------------------------------------------------------------------------------

const poolEntry = z.object({
  attributes: z.object({
    address: z.string(),
    base_token_price_usd: z.string().nullable().optional(),
    reserve_in_usd: z.string().nullable().optional(),
  }),
  relationships: z.object({
    base_token: z.object({ data: z.object({ id: z.string() }) }),
    quote_token: z.object({ data: z.object({ id: z.string() }) }),
  }),
});

export interface PoolPrice {
  priceUsd: number;
  pool: string;
  reserveUsd: number;
}

/** Picks the stable-quote (USDC/USDT) pool with the largest reserve where `mint` is the base token. */
export function priceFromTokenPools(body: unknown, mint: string): PoolPrice | null {
  const list = (body as { data?: unknown })?.data;
  if (!Array.isArray(list)) return null;
  let best: PoolPrice | null = null;
  for (const raw of list) {
    const p = poolEntry.safeParse(raw);
    if (!p.success) continue;
    const base = p.data.relationships.base_token.data.id;
    const quote = p.data.relationships.quote_token.data.id;
    if (base !== `solana_${mint}` || !quote.startsWith("solana_") || !STABLE_QUOTES.has(quote.slice("solana_".length))) continue;
    const price = positiveNumber(p.data.attributes.base_token_price_usd);
    const reserve = positiveNumber(p.data.attributes.reserve_in_usd);
    if (price === null || reserve === null) continue;
    if (!best || reserve > best.reserveUsd) best = { priceUsd: price, pool: p.data.attributes.address, reserveUsd: reserve };
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------------------------------------------


export type PositionWarning =
  | "amount_mismatch"
  | "frozen_account"
  | "mint_paused"
  | "multiplier_change_pending"
  | "flags_unavailable"
  | "no_price"
  | "decimals_mismatch";

export { MOVED_TOLERANCE, relativeDifference, type AmountCheck, type AmountDiff } from "./amount-check";

export interface Position {
  /** Token ticker, e.g. "TSLAx". */
  ticker: string;
  /** Underlying symbol, e.g. "TSLA". */
  underlying: string;
  mint: string;
  name: string;
  decimals: number;
  /** Raw amount (integer string) used for the value. */
  amountRaw: string;
  /** `amountRaw / 10^decimals`: the unit the price refers to. */
  amount: number;
  amountSource: "coingecko" | "rpc";
  check: AmountCheck;
  /** Set when both sources answered and differ (`moved` or `mismatch`): by how much and when each was read. */
  amountDiff: AmountDiff | null;
  /** Share-equivalent amount a wallet displays (includes the Scaled UI Amount multiplier). Display only. */
  uiAmount: number | null;
  uiAmountSource: "rpc" | "estimated" | null;
  /** Multiplier in force (1 when the mint has none; null when the mint could not be read). */
  multiplier: number | null;
  priceUsd: number | null;
  /**
   * Where the price comes from. `origin` / `fetchedAt` say whether it is live or the price recorded in the snapshot
   * (e.g. no CoinGecko key: amounts from the live Solana RPC, valued at the recorded pool price, labelled as such).
   */
  price:
    | { source: "coingecko_wallet_balances"; origin: Origin; fetchedAt: string }
    | { source: "coingecko_token_pools"; pool: string; reserveUsd: number; origin: Origin; fetchedAt: string }
    | null;
  valueUsd: number | null;
  coingecko: { balanceRaw: string; valueUsd: number | null } | null;
  rpc: { amountRaw: string; accounts: number; frozenAccounts: number; slot: number | null } | null;
  flags: MintFlags | null;
  warnings: PositionWarning[];
  receipts: Receipt[];
}

export type SourceState = "ok" | "partial" | "unavailable";

export interface SourceSummary {
  status: SourceState;
  /** Where the answers came from: all live, all recorded, or both. Null when nothing answered. */
  origin: Origin | "mixed" | null;
  /** First fallback reason seen (why a recorded answer was used instead of a live one). */
  fallback: FallbackReason | null;
  /** Oldest `fetched_at` among the answers (shown as "Solana data recorded on …" when origin is snapshot). */
  fetchedAt: string | null;
  calls: number;
  failed: number;
}

export interface WalletHoldings {
  address: string;
  asOf: string;
  valuation: typeof VALUATION_RULE;
  positions: Position[];
  totalValueUsd: number;
  /** Universe tokens whose balance is unknown (no source answered for them). */
  unknown: string[];
  /** At least one source answered: otherwise the route answers 404 (not recorded) or 503. */
  available: boolean;
  /** What the address is (wallet, pool, program, token account...); null when it could not be read. */
  addressInfo: AddressInfo | null;
  sources: {
    coingecko: SourceSummary & { pages: number; totalHoldings: number | null; truncated: boolean; lastUpdatedAt: string | null };
    rpc: SourceSummary & { slot: number | null };
    mints: SourceSummary;
    prices: SourceSummary;
  };
  issues: Issue[];
  receipts: Receipt[];
}

function summarize(metas: readonly Meta[], failed: number): SourceSummary {
  const origins = new Set(metas.map((m) => m.origin));
  const calls = metas.length + failed;
  const times = metas.map((m) => m.receipt.fetched_at).sort();
  return {
    status: metas.length === 0 ? (calls === 0 ? "ok" : "unavailable") : failed > 0 ? "partial" : "ok",
    origin: origins.size === 0 ? null : origins.size > 1 ? "mixed" : [...origins][0],
    fallback: metas.find((m) => m.fallback)?.fallback ?? null,
    fetchedAt: times[0] ?? null,
    calls,
    failed,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------------------------

export interface HoldingsOptions {
  /** Looks the address up among the pools of the recorded snapshot (no RPC read for those). */
  knownPool?: (address: string) => KnownPool | null;
  universe: readonly UniverseToken[];
  /** ms since epoch (default `Date.now()`); picks the multiplier in force. */
  now?: number;
}

type RpcOutcome = { ok: true; accounts: TokenAccount[]; slot: number | null; meta: Meta } | { ok: false };

/** Reads the tokenized-stock positions of `address`. Throws `InvalidAddressError` before any call if it is invalid. */
export async function readWalletHoldings(reader: HoldingsReader, address: string, options: HoldingsOptions): Promise<WalletHoldings> {
  const owner = assertSolanaAddress(address);
  const universe = options.universe.filter((t, i, all) => all.findIndex((u) => u.mint === t.mint) === i);
  for (const t of universe) assertSolanaAddress(t.mint, "mint");
  const now = options.now ?? Date.now();
  const issues: Issue[] = [];
  const mints = new Set(universe.map((t) => t.mint));

  // Phase 1: what the address is, CoinGecko balances and RPC token accounts, in parallel.
  const [addressRead, balances, rpcOutcomes] = await Promise.all([
    readAddressInfo(reader, owner, { knownPool: options.knownPool?.(owner) ?? null }),
    readBalances(reader, owner, mints, issues),
    mapLimit(universe, RPC_CONCURRENCY, async (t): Promise<RpcOutcome> => {
      try {
        const r = await readTokenAccountsByMint(reader, owner, t.mint);
        if (r.value.ignored > 0) issues.push({ source: "rpc", ticker: t.ticker, reason: "invalid_response", fallback: null });
        return { ok: true, accounts: r.value.accounts, slot: r.slot, meta: { receipt: r.receipt, origin: r.origin, fallback: r.fallback } };
      } catch (err) {
        issues.push({ source: "rpc", ticker: t.ticker, reason: issueReason(err), fallback: issueFallback(err) });
        return { ok: false };
      }
    }),
  ]);

  // Which tokens are held, and from which source.
  interface Held {
    token: UniverseToken;
    cg: CgBalance | null;
    rpc: RpcOutcome;
    rpcRaw: string | null;
  }
  const held: Held[] = [];
  const unknown: string[] = [];
  const cgComplete = balances !== null && !balances.truncated;
  universe.forEach((token, i) => {
    const rpc = rpcOutcomes[i];
    const rpcRaw = rpc.ok ? sumRaw(rpc.accounts.map((a) => a.amountRaw)) : null;
    const cg = balances?.byMint.get(token.mint) ?? null;
    const cgHas = cg !== null && cg.balance_raw !== "0";
    const rpcHas = rpcRaw !== null && rpcRaw !== "0";
    if (cgHas || rpcHas) held.push({ token, cg: cgHas ? cg : null, rpc, rpcRaw });
    else if (!cgComplete && !rpc.ok) unknown.push(token.ticker);
  });

  // Phase 2: mint flags and, where CoinGecko gave no price, the pool price.
  const mintMetas: Meta[] = [];
  let mintFailed = 0;
  const priceMetas: Meta[] = [];
  let priceFailed = 0;
  const details = await mapLimit(held, RPC_CONCURRENCY, async (h) => {
    let flags: MintFlags | null = null;
    let flagsMeta: Meta | null = null;
    try {
      const r = await readMintFlags(reader, h.token.mint, { now });
      flags = r.flags;
      flagsMeta = { receipt: r.receipt, origin: r.origin, fallback: r.fallback };
      mintMetas.push(flagsMeta);
    } catch (err) {
      mintFailed++;
      issues.push({ source: "mint", ticker: h.token.ticker, reason: issueReason(err), fallback: issueFallback(err) });
    }
    let poolPrice: PoolPrice | null = null;
    let priceMeta: Meta | null = null;
    if (positiveNumber(h.cg?.price_usd) === null) {
      try {
        const r = await reader.cg<unknown>(tokenPoolsRequest(h.token.mint));
        priceMeta = { receipt: r.receipt, origin: r.origin, fallback: r.fallback };
        priceMetas.push(priceMeta);
        poolPrice = priceFromTokenPools(r.data, h.token.mint);
        if (!poolPrice) issues.push({ source: "price", ticker: h.token.ticker, reason: "no_stable_pool", fallback: null });
      } catch (err) {
        priceFailed++;
        issues.push({ source: "price", ticker: h.token.ticker, reason: issueReason(err), fallback: issueFallback(err) });
      }
    }
    return { flags, flagsMeta, poolPrice, priceMeta };
  });

  const balanceReceipt = balances?.metas.map((m) => m.receipt) ?? [];
  const positions: Position[] = held.map((h, i) => {
    const { flags, flagsMeta, poolPrice, priceMeta } = details[i];
    const warnings: PositionWarning[] = [];
    const rpcAccounts = h.rpc.ok ? h.rpc.accounts : null;

    // Decimals: the mint (on-chain) wins; then the token account; then CoinGecko.
    const decimalsCandidates = [flags?.decimals, rpcAccounts?.[0]?.decimals, h.cg?.decimals].filter((d): d is number => d !== undefined);
    const decimals = decimalsCandidates[0];
    if (new Set(decimalsCandidates).size > 1) warnings.push("decimals_mismatch");

    let amountRaw: string;
    let amountSource: Position["amountSource"];
    let check: AmountCheck;
    let amountDiff: AmountDiff | null = null;
    if (h.cg) {
      amountRaw = h.cg.balance_raw;
      amountSource = "coingecko";
      if (h.rpcRaw === null) check = "coingecko_only";
      else if (h.rpcRaw === h.cg.balance_raw) check = "match";
      else {
        const relative = relativeDifference(h.cg.balance_raw, h.rpcRaw);
        amountDiff = {
          relative,
          coingeckoRaw: h.cg.balance_raw,
          rpcRaw: h.rpcRaw,
          coingeckoAmount: rawToNumber(h.cg.balance_raw, decimals),
          rpcAmount: rawToNumber(h.rpcRaw, decimals),
          coingeckoAt: balances?.lastUpdatedAt ?? balanceReceipt[0]?.fetched_at ?? null,
          rpcAt: h.rpc.ok ? h.rpc.meta.receipt.fetched_at : null,
          rpcSlot: h.rpc.ok ? h.rpc.slot : null,
        };
        if (relative <= MOVED_TOLERANCE) {
          // Small difference between two reads at different times: the RPC was read later, so it is the fresher amount.
          check = "moved";
          amountRaw = h.rpcRaw;
          amountSource = "rpc";
        } else {
          check = "mismatch";
        }
      }
    } else {
      amountRaw = h.rpcRaw ?? "0";
      amountSource = "rpc";
      // CoinGecko read every holding and does not list it: that is a disagreement, not a gap.
      check = cgComplete ? "mismatch" : "rpc_only";
    }
    if (check === "mismatch") warnings.push("amount_mismatch");

    const multiplier = flags ? (flags.scaledUiAmount?.effectiveMultiplier ?? 1) : null;
    let uiAmount: number | null = null;
    let uiAmountSource: Position["uiAmountSource"] = null;
    const rpcUi = rpcAccounts && rpcAccounts.every((a) => a.uiAmountString !== null) ? rpcAccounts.map((a) => Number(a.uiAmountString)) : null;
    if ((check === "match" || check === "moved" || check === "rpc_only") && rpcUi && rpcUi.every(Number.isFinite)) {
      uiAmount = rpcUi.reduce((s, v) => s + v, 0);
      uiAmountSource = "rpc";
    } else if (multiplier !== null) {
      uiAmount = estimateUiAmount(amountRaw, decimals, multiplier);
      uiAmountSource = "estimated";
    }

    const cgPrice = positiveNumber(h.cg?.price_usd);
    const priceUsd = cgPrice ?? poolPrice?.priceUsd ?? null;
    const balanceMeta = balances?.metas[0] ?? null;
    const price: Position["price"] =
      cgPrice !== null && balanceMeta
        ? { source: "coingecko_wallet_balances", origin: balanceMeta.origin, fetchedAt: balanceMeta.receipt.fetched_at }
        : poolPrice && priceMeta
          ? {
              source: "coingecko_token_pools",
              pool: poolPrice.pool,
              reserveUsd: poolPrice.reserveUsd,
              origin: priceMeta.origin,
              fetchedAt: priceMeta.receipt.fetched_at,
            }
          : null;
    const valueUsd = priceUsd === null ? null : positionValueUsd(amountRaw, decimals, priceUsd);
    if (priceUsd === null) warnings.push("no_price");

    const frozenAccounts = rpcAccounts?.filter((a) => a.state === "frozen").length ?? 0;
    if (frozenAccounts > 0) warnings.push("frozen_account");
    if (!flags) warnings.push("flags_unavailable");
    if (flags?.risk.paused) warnings.push("mint_paused");
    if (flags?.risk.multiplierChangePending) warnings.push("multiplier_change_pending");

    const receipts: Receipt[] = [];
    if (h.cg) receipts.push(...balanceReceipt);
    if (h.rpc.ok) receipts.push(h.rpc.meta.receipt);
    if (flagsMeta) receipts.push(flagsMeta.receipt);
    if (priceMeta) receipts.push(priceMeta.receipt);

    return {
      ticker: h.token.ticker,
      underlying: h.token.underlying,
      mint: h.token.mint,
      name: h.token.name,
      decimals,
      amountRaw,
      amount: rawToNumber(amountRaw, decimals),
      amountSource,
      check,
      amountDiff,
      uiAmount,
      uiAmountSource,
      multiplier,
      priceUsd,
      price,
      valueUsd,
      coingecko: h.cg ? { balanceRaw: h.cg.balance_raw, valueUsd: positiveNumber(h.cg.value_usd) } : null,
      rpc: h.rpc.ok && h.rpcRaw !== null ? { amountRaw: h.rpcRaw, accounts: h.rpc.accounts.length, frozenAccounts, slot: h.rpc.slot } : null,
      flags,
      warnings,
      receipts,
    };
  });
  positions.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1) || a.ticker.localeCompare(b.ticker));

  const rpcMetas = rpcOutcomes.flatMap((r) => (r.ok ? [r.meta] : []));
  const rpcFailed = rpcOutcomes.length - rpcMetas.length;
  const slots = rpcOutcomes.flatMap((r) => (r.ok && r.slot !== null ? [r.slot] : []));
  const cgMetas = balances?.metas ?? [];
  const cgSummary = summarize(cgMetas, balances === null ? 1 : balances.truncated && balances.pages < MAX_BALANCE_PAGES ? 1 : 0);

  const allReceipts: Receipt[] = [];
  const seen = new Set<string>();
  for (const r of [...cgMetas, ...rpcMetas, ...mintMetas, ...priceMetas].map((m) => m.receipt).concat(addressRead?.receipts ?? [])) {
    const key = `${r.source} ${r.endpoint} ${r.sha256} ${r.fetched_at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    allReceipts.push(r);
  }

  return {
    address: owner,
    asOf: new Date(now).toISOString(),
    valuation: VALUATION_RULE,
    positions,
    totalValueUsd: positions.reduce((s, p) => s + (p.valueUsd ?? 0), 0),
    unknown,
    available: balances !== null || rpcMetas.length > 0,
    addressInfo: addressRead?.info ?? null,
    sources: {
      coingecko: {
        ...cgSummary,
        pages: balances?.pages ?? 0,
        totalHoldings: balances?.totalHoldings ?? null,
        truncated: balances?.truncated ?? false,
        lastUpdatedAt: balances?.lastUpdatedAt ?? null,
      },
      rpc: { ...summarize(rpcMetas, rpcFailed), slot: slots.length ? Math.max(...slots) : null },
      mints: summarize(mintMetas, mintFailed),
      prices: summarize(priceMetas, priceFailed),
    },
    issues,
    receipts: allReceipts,
  };
}
