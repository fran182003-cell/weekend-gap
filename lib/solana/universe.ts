// Tokenized stocks the wallet panel reads (A10). Derived from the single universe list in lib/data/universe.ts
// (tickers) and its KNOWN_SOLANA_TOKENS (mints); the functions in lib/solana/* only need
// `{ ticker, underlying, mint, name }` and take the universe as a parameter.

import { KNOWN_SOLANA_TOKENS, UNIVERSE } from "@/lib/data/universe";

export interface UniverseToken {
  /** Token ticker, e.g. "TSLAx" (same naming as `UniverseTicker` in lib/data/universe.ts). */
  ticker: string;
  /** Underlying symbol, e.g. "TSLA". */
  underlying: string;
  /** Solana mint (Token-2022, 8 decimals for xStocks). */
  mint: string;
  name: string;
}

export const WALLET_UNIVERSE: readonly UniverseToken[] = Object.freeze(
  UNIVERSE.map((t) => {
    const known = KNOWN_SOLANA_TOKENS[t.ticker];
    if (!known) throw new Error(`No Solana mint recorded for ${t.ticker} (lib/data/universe.ts)`);
    return { ticker: t.ticker, underlying: t.underlying, mint: known.mint, name: known.name };
  }),
);
