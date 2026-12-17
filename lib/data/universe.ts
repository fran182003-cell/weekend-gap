// Universe of Weekend Gap (docs/METHODOLOGY.md, section 1).
//
// /rwas/{id}?tokens=true → the xStocks mint on Solana → /onchain/networks/solana/tokens/{mint}/pools → candidate
// pools: stable quote (USDC/USDT...), the stock token as base, `reserve_in_usd ≥ MIN_RESERVE_USD` today (50k: a
// higher bar drops pools that led the volume in 2025 and hold less liquidity today). A pool is a candidate for a weekend only if it was
// created before that weekend's `t_open`.
//
// Pure and isomorphic (no I/O): the snapshot script feeds it live responses, the app feeds it recorded ones, so both
// derive the same universe from the same bodies. The seven tickers were fixed by a first weekend scan (enough usable
// weekends and few exclusions per ticker); the list of pools is rebuilt from the API at snapshot time with the rule above.
import { cgEndpoints, type CgRequest } from "../cg/endpoints";

export interface UniverseTicker {
  /** Display ticker of the token, e.g. "TSLAx". */
  ticker: string;
  /** Underlying symbol, e.g. "TSLA". */
  underlying: string;
  /** CoinGecko RWA id (`/rwas/{id}`). */
  rwaId: string;
  assetType: "stock" | "etf";
}

/** The seven xStocks tokens of the universe. Order = display order. */
export const UNIVERSE: readonly UniverseTicker[] = Object.freeze([
  { ticker: "TSLAx", underlying: "TSLA", rwaId: "tesla", assetType: "stock" },
  { ticker: "SPYx", underlying: "SPY", rwaId: "spdr-s-p-500-etf-trust", assetType: "etf" },
  { ticker: "NVDAx", underlying: "NVDA", rwaId: "nvidia", assetType: "stock" },
  { ticker: "AAPLx", underlying: "AAPL", rwaId: "apple", assetType: "stock" },
  { ticker: "GOOGLx", underlying: "GOOGL", rwaId: "alphabet-class-a", assetType: "stock" },
  { ticker: "MSTRx", underlying: "MSTR", rwaId: "microstrategy", assetType: "stock" },
  { ticker: "CRCLx", underlying: "CRCL", rwaId: "circle-internet-group", assetType: "stock" },
]);

/**
 * Solana mints of the universe . The snapshot re-resolves them from
 * `/rwas/{id}?tokens=true`; this table lets code that needs the mints without a network call (the wallet route)
 * share the same single list of tickers.
 */
export const KNOWN_SOLANA_TOKENS: Readonly<Record<string, { mint: string; name: string }>> = Object.freeze({
  TSLAx: { mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", name: "Tesla xStock" },
  SPYx: { mint: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W", name: "SP500 xStock" },
  NVDAx: { mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", name: "NVIDIA xStock" },
  AAPLx: { mint: "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", name: "Apple xStock" },
  GOOGLx: { mint: "XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN", name: "Alphabet xStock" },
  MSTRx: { mint: "XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ", name: "MicroStrategy xStock" },
  CRCLx: { mint: "XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1", name: "Circle xStock" },
});

/** Issuer whose Solana mint is used (the family with history since 2025-06-30). */
export const UNIVERSE_ISSUER = "xStocks";

export const DEFAULT_MIN_RESERVE_USD = 50_000;

/** Quote symbols treated as USD stablecoins. */
export const STABLE_SYMBOLS: ReadonlySet<string> = new Set(["USDC", "USDT", "PYUSD", "USDG", "USD1"]);

export function minReserveUsd(value: string | undefined): number {
  const n = Number(value?.trim());
  return value?.trim() && Number.isFinite(n) && n >= 0 ? n : DEFAULT_MIN_RESERVE_USD;
}

export function universeTicker(ticker: string): UniverseTicker | undefined {
  const t = ticker.trim().toLowerCase();
  return UNIVERSE.find((u) => u.ticker.toLowerCase() === t || u.underlying.toLowerCase() === t);
}

// ---------------------------------------------------------------------------------------------------------------
// Requests (same descriptions for the snapshot script and for snapshot lookups)
// ---------------------------------------------------------------------------------------------------------------

export const universeRequests = {
  rwasList: (): CgRequest => cgEndpoints.rwasList(),
  rwa: (rwaId: string): CgRequest => cgEndpoints.rwa(rwaId, { tokens: true }),
  /** Page 1 uses the default params; page 2 adds `page: 2`. */
  tokenPools: (mint: string, page: 1 | 2): CgRequest =>
    page === 1
      ? cgEndpoints.tokenPools(mint)
      : cgEndpoints.tokenPools(mint, { include: "base_token,quote_token,dex", include_inactive_source: true, page: 2 }),
};

// ---------------------------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------------------------

export interface SolanaToken {
  mint: string;
  tokenId: string | null;
  tokenSymbol: string | null;
  issuer: string | null;
}

interface RwaDetailBody {
  id?: string;
  symbol?: string;
  asset_type?: string;
  tokens?: { id?: string; symbol?: string; platforms?: Record<string, string | null> | null; issuer_details?: { name?: string } | null }[];
}

/** The Solana mint of the issuer's token in a `/rwas/{id}?tokens=true` body (null if absent). */
export function solanaTokenFromRwa(body: unknown, issuer: string = UNIVERSE_ISSUER): SolanaToken | null {
  const tokens = (body as RwaDetailBody | null)?.tokens;
  if (!Array.isArray(tokens)) return null;
  for (const t of tokens) {
    const mint = t?.platforms?.solana;
    if (typeof mint === "string" && mint && t.issuer_details?.name === issuer) {
      return { mint, tokenId: t.id ?? null, tokenSymbol: t.symbol ?? null, issuer: t.issuer_details?.name ?? null };
    }
  }
  return null;
}

export interface PoolInfo {
  pool: string;
  name: string;
  dex: string | null;
  baseIsMint: boolean;
  quoteSymbol: string | null;
  stableQuote: boolean;
  reserveUsd: number;
  /** ISO creation time, or null when the API does not give one. */
  createdAt: string | null;
}

interface PoolsBody {
  data?: {
    attributes?: { address?: string; name?: string; pool_created_at?: string | null; reserve_in_usd?: string | null };
    relationships?: { base_token?: { data?: { id?: string } }; quote_token?: { data?: { id?: string } }; dex?: { data?: { id?: string } } };
  }[];
  included?: { id: string; attributes?: { address?: string; symbol?: string } }[];
}

/** Every pool of a `tokens/{mint}/pools` body, described relative to `mint`. */
export function parseTokenPools(body: unknown, mint: string): PoolInfo[] {
  const b = body as PoolsBody | null;
  if (!b || !Array.isArray(b.data)) return [];
  const tokens = new Map((b.included ?? []).map((i) => [i.id, i]));
  const out: PoolInfo[] = [];
  for (const p of b.data) {
    const address = p?.attributes?.address;
    if (!address) continue;
    const base = tokens.get(p.relationships?.base_token?.data?.id ?? "");
    const quote = tokens.get(p.relationships?.quote_token?.data?.id ?? "");
    const baseIsMint = base?.attributes?.address === mint;
    const other = baseIsMint ? quote : base;
    const quoteSymbol = other?.attributes?.symbol?.toUpperCase() ?? null;
    const reserve = Number(p.attributes?.reserve_in_usd ?? 0);
    out.push({
      pool: address,
      name: p.attributes?.name ?? address,
      dex: p.relationships?.dex?.data?.id ?? null,
      baseIsMint,
      quoteSymbol,
      stableQuote: quoteSymbol !== null && STABLE_SYMBOLS.has(quoteSymbol),
      reserveUsd: Number.isFinite(reserve) ? reserve : 0,
      createdAt: p.attributes?.pool_created_at ?? null,
    });
  }
  return out;
}

/**
 * Candidate pools of a mint: stable quote, the stock as base, reserve ≥ `minReserve`; one entry per address (pages
 * may overlap), largest reserve first (ties: address).
 */
export function candidatePools(pools: readonly PoolInfo[], minReserve: number = DEFAULT_MIN_RESERVE_USD): PoolInfo[] {
  const byAddress = new Map<string, PoolInfo>();
  for (const p of pools) {
    if (!p.stableQuote || !p.baseIsMint || !(p.reserveUsd >= minReserve)) continue;
    if (!byAddress.has(p.pool)) byAddress.set(p.pool, p);
  }
  return [...byAddress.values()].sort((a, b) => b.reserveUsd - a.reserveUsd || (a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : 0));
}

/** Whether a pool can have traded in a window that ends at `until` (unknown creation time counts as existing). */
export function poolExistsBefore(pool: Pick<PoolInfo, "createdAt">, until: Date): boolean {
  if (!pool.createdAt) return true;
  const t = Date.parse(pool.createdAt);
  return Number.isNaN(t) || t < until.getTime();
}

export interface UniverseEntry extends UniverseTicker, SolanaToken {
  /** Candidate pools (rule above), largest reserve today first. */
  pools: PoolInfo[];
}

export interface Universe {
  minReserveUsd: number;
  entries: UniverseEntry[];
  /** Tickers that could not be resolved (no RWA body, no xStocks mint on Solana), with the reason. */
  missing: { ticker: string; reason: string }[];
}

/** Reads one response body for a request, or null when it is not available. */
export type BodyGetter = (req: CgRequest) => Promise<unknown | null> | unknown | null;

/**
 * Builds the universe from `/rwas/{id}?tokens=true` and `tokens/{mint}/pools` (pages 1 and 2) bodies, fetched or
 * recorded by `get`. `tickers` restricts it (default: all of `UNIVERSE`).
 */
export async function resolveUniverse(
  get: BodyGetter,
  options: { minReserveUsd?: number; tickers?: readonly UniverseTicker[] } = {},
): Promise<Universe> {
  const minReserve = options.minReserveUsd ?? DEFAULT_MIN_RESERVE_USD;
  const entries: UniverseEntry[] = [];
  const missing: Universe["missing"] = [];
  for (const u of options.tickers ?? UNIVERSE) {
    const detail = await get(universeRequests.rwa(u.rwaId));
    if (detail === null || detail === undefined) {
      missing.push({ ticker: u.ticker, reason: `no /rwas/${u.rwaId} response` });
      continue;
    }
    const token = solanaTokenFromRwa(detail);
    if (!token) {
      missing.push({ ticker: u.ticker, reason: `no ${UNIVERSE_ISSUER} mint on Solana in /rwas/${u.rwaId}` });
      continue;
    }
    const all: PoolInfo[] = [];
    for (const page of [1, 2] as const) {
      const body = await get(universeRequests.tokenPools(token.mint, page));
      if (body !== null && body !== undefined) all.push(...parseTokenPools(body, token.mint));
    }
    entries.push({ ...u, ...token, pools: candidatePools(all, minReserve) });
  }
  return { minReserveUsd: minReserve, entries, missing };
}
