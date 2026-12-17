// Example portfolio (A11b, UI part): made-up amounts of the seven universe tokens, valued with the prices recorded in
// the snapshot and shown with the real Token-2022 flags of the recorded mint accounts. No wallet address is involved:
// The project's rule is that the app never shows a wallet of an anonymous person, so the demo uses this portfolio.
//
// Every number has a receipt from the snapshot:
//   price  `tokens/{mint}/pools` (page 1, same request as the universe build): GeckoTerminal price of the largest
//          USDC/USDT pool, the same fallback rule `/api/wallet` uses (`priceFromTokenPools`);
//   flags  `getAccountInfo` (jsonParsed) of the mint, interpreted by `readMintFlags` at the recording time.
// Always read from the snapshot, never live: the example must give the same numbers on any day.
import type { Receipt } from "../cg/receipt";
import { DataUnavailableError, type SourceResult } from "../data/source";
import type { Snapshot } from "../data/snapshot";
import { positionValueUsd, priceFromTokenPools, tokenPoolsRequest, estimateUiAmount, type PositionWarning } from "../solana/holdings";
import { readMintFlags, type MintFlags } from "../solana/mint";
import { WALLET_UNIVERSE, type UniverseToken } from "../solana/universe";
import type { ExposurePosition, ExposureView } from "./exposure";

/**
 * Made-up holdings (token units, i.e. `amount_raw / 10^decimals`). Round numbers so nobody mistakes them for a wallet.
 * Sized like a retail investor's, chosen by a fixed rule before looking at any result: one core index position (SPYx)
 * in the $5k–25k tier, which has no measurable weekend trades and shows so; every other position in $0–1k or $1k–5k.
 */
export const EXAMPLE_AMOUNTS: Readonly<Record<string, number>> = Object.freeze({
  TSLAx: 10,
  SPYx: 8,
  NVDAx: 10,
  AAPLx: 5,
  GOOGLx: 5,
  MSTRx: 12,
  CRCLx: 50,
});

export const EXAMPLE_VALUATION = "example amount × GeckoTerminal price recorded in the snapshot";

/** A reader that only answers from the snapshot (never live), with the `DataSource` result shape. */
function snapshotReader(snapshot: Snapshot) {
  function hit<T>(source: "coingecko" | "solana-rpc", endpoint: string, params: Record<string, unknown> | readonly unknown[]): SourceResult<T> {
    const found = snapshot.lookup<T>(source, endpoint, params);
    if (!found) throw new DataUnavailableError("not_in_snapshot", endpoint);
    return { data: found.data, receipt: found.receipt, origin: "snapshot", fallback: null };
  }
  return {
    async rpc<T = unknown>(method: string, params: readonly unknown[]): Promise<SourceResult<T>> {
      return hit<T>("solana-rpc", method, params);
    },
    async cg<T = unknown>(req: { endpoint: string; params: Record<string, unknown> }): Promise<SourceResult<T>> {
      return hit<T>("coingecko", req.endpoint, req.params);
    },
  };
}

async function examplePosition(snapshot: Snapshot, token: UniverseToken, amount: number): Promise<ExposurePosition> {
  const reader = snapshotReader(snapshot);
  const warnings: PositionWarning[] = [];

  let flags: MintFlags | null = null;
  const flagReceipts: Receipt[] = [];
  const mintEntry = snapshot.findRpc("getAccountInfo", [token.mint, { encoding: "jsonParsed", commitment: "confirmed" }]);
  try {
    // The multiplier in force is the one at the recording time of the mint account.
    const now = mintEntry ? Date.parse(mintEntry.fetched_at) : Date.parse(`${snapshot.date}T00:00:00Z`);
    const r = await readMintFlags(reader, token.mint, { now });
    flags = r.flags;
    flagReceipts.push(r.receipt);
  } catch {
    warnings.push("flags_unavailable");
  }

  let priceUsd: number | null = null;
  let priceSource: string | null = null;
  let priceRecordedAt: string | null = null;
  const valueReceipts: Receipt[] = [];
  try {
    const r = await reader.cg<unknown>(tokenPoolsRequest(token.mint));
    const pool = priceFromTokenPools(r.data, token.mint);
    if (pool) {
      priceUsd = pool.priceUsd;
      priceSource = "GeckoTerminal price of the largest USDC/USDT pool (recorded)";
      priceRecordedAt = r.receipt.fetched_at;
      valueReceipts.push(r.receipt);
    }
  } catch {
    // Not recorded: no price.
  }
  if (priceUsd === null) warnings.push("no_price");
  if (flags?.risk.paused) warnings.push("mint_paused");
  if (flags?.risk.multiplierChangePending) warnings.push("multiplier_change_pending");

  const decimals = flags?.decimals ?? 8;
  // Whole token amounts only (EXAMPLE_AMOUNTS): exact raw integer.
  const raw = (BigInt(amount) * BigInt(10) ** BigInt(decimals)).toString();
  const multiplier = flags ? (flags.scaledUiAmount?.effectiveMultiplier ?? 1) : null;
  return {
    ticker: token.ticker,
    underlying: token.underlying,
    name: token.name,
    mint: token.mint,
    amount,
    uiAmount: multiplier === null ? null : estimateUiAmount(raw, decimals, multiplier),
    multiplier,
    priceUsd,
    priceSource,
    priceRecordedAt,
    valueUsd: priceUsd === null ? null : positionValueUsd(raw, decimals, priceUsd),
    amountSource: "example",
    check: "not_applicable",
    warnings,
    flags,
    valueReceipts,
    flagReceipts,
  };
}

function oldest(receipts: readonly Receipt[]): string | null {
  return receipts.map((r) => r.fetched_at).sort()[0] ?? null;
}

/** The example portfolio valued from the snapshot. Positions sorted by value, like `/api/wallet`. */
export async function buildExamplePortfolio(snapshot: Snapshot, universe: readonly UniverseToken[] = WALLET_UNIVERSE): Promise<ExposureView> {
  const positions = await Promise.all(
    universe.filter((t) => EXAMPLE_AMOUNTS[t.ticker] !== undefined).map((t) => examplePosition(snapshot, t, EXAMPLE_AMOUNTS[t.ticker])),
  );
  positions.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1) || a.ticker.localeCompare(b.ticker));
  return {
    source: "example",
    address: null,
    positions,
    totalValueUsd: positions.reduce((s, p) => s + (p.valueUsd ?? 0), 0),
    unknown: [],
    balances: { origin: "snapshot", fetchedAt: oldest(positions.flatMap((p) => p.valueReceipts)) },
    mints: { origin: "snapshot", fetchedAt: oldest(positions.flatMap((p) => p.flagReceipts)) },
    rpc: { origin: null, fetchedAt: null },
    prices: { origin: "snapshot", fetchedAt: oldest(positions.flatMap((p) => p.valueReceipts)) },
    valuation: EXAMPLE_VALUATION,
  };
}
