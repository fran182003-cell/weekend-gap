// Data attribution, placed next to every table and chart (R5, D8).
// Texts and link targets follow the CoinGecko attribution guide:
// https://brand.coingecko.com/resources/attribution-guide
// Text only, no logos (D8). Non-CoinGecko sources (Solana RPC, Jupiter) are
// credited to their own provider, never to CoinGecko.

export type AttributionKind = "onchain" | "price" | "api" | "solana-rpc" | "jupiter";

const UTM = "utm_source=weekend-gap&utm_medium=referral";

const SOURCES: Record<AttributionKind, { text: string; href: string; coingecko: boolean }> = {
  // OHLCV candles, trades, pools (GeckoTerminal onchain endpoints).
  onchain: {
    text: "On-chain data provided by GeckoTerminal",
    href: `https://www.geckoterminal.com/?${UTM}`,
    coingecko: true,
  },
  // RWA / aggregated price data.
  price: {
    text: "Data provided by CoinGecko",
    href: `https://www.coingecko.com/?${UTM}`,
    coingecko: true,
  },
  // Wallet balances and other API-only data.
  api: {
    text: "Powered by CoinGecko API",
    href: `https://www.coingecko.com/en/api/?${UTM}`,
    coingecko: true,
  },
  "solana-rpc": {
    text: "Mint and account data: Solana RPC",
    href: "https://solana.com/docs/rpc",
    coingecko: false,
  },
  jupiter: {
    text: "Quote: Jupiter",
    href: "https://jup.ag",
    coingecko: false,
  },
};

type Props = {
  kind: AttributionKind;
  /** Optional extra context, e.g. "recorded Dec 3, 2026". Rendered after the link. */
  note?: string;
  className?: string;
};

export function Attribution({ kind, note, className = "" }: Props) {
  const source = SOURCES[kind];
  return (
    <p
      data-testid="attribution"
      data-kind={kind}
      className={`text-xs text-muted ${className}`}
    >
      <a
        href={source.href}
        target="_blank"
        rel="noopener noreferrer"
        className={`underline decoration-dotted underline-offset-2 hover:text-foreground ${
          source.coingecko ? "text-accent/90" : ""
        }`}
      >
        {source.text}
      </a>
      {note ? <span> · {note}</span> : null}
    </p>
  );
}
