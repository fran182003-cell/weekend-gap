// Exposure panel (A11): view model of a wallet's tokenized-stock positions and their historical Monday-gap risk in USD.
//
// Pure and isomorphic (no I/O): the wallet page builds `RiskContext` on the server from the snapshot and the client
// combines it with `/api/wallet/<address>` or with the example portfolio (A11b).
//
// Definitions (docs/METHODOLOGY.md):
//   position of value V, Monday gap g = O_mon / C_fri − 1 over the usable weekends of its ticker:
//   V·P5(g), V·min(g) and V·P50(g), always with n, labelled "historical, not a prediction".
// Portfolio figure: for every weekend where every held ticker has a usable measurement, the USD change of the
// portfolio is Σ V_i·g_i; its P5, median and worst weekend are reported with that joint n. It is a real portfolio
// statistic (no sum of per-position percentiles), computed on the same weekends for every position.
import type { Verification, VerifySourceSummary } from "../api/types";
import type { Receipt } from "../cg/receipt";
import { quantile } from "../gap/stats";
import { formatUtcDate } from "../ui/format";
import type { MintFlags } from "../solana/mint";
import { addressNotice, type AddressNotice } from "../solana/address-notice";
import { MOVED_TOLERANCE } from "../solana/amount-check";
import type { AmountCheck, AmountDiff, PositionWarning, WalletHoldings } from "../solana/holdings";

const MOVED_PCT = `${MOVED_TOLERANCE * 100} %`;

export const HISTORICAL_LABEL = "historical, not a prediction";

export const EXAMPLE_LABEL = "Example portfolio — not a real wallet";

// ---------------------------------------------------------------------------------------------------------------
// Historical gap statistics per ticker (built on the server from the snapshot)
// ---------------------------------------------------------------------------------------------------------------

export interface GapRiskStats {
  /** Usable weekends behind the numbers. */
  n: number;
  nExcluded: number;
  excludedByReason: Partial<Record<string, number>>;
  /** Usable weekends measured on a fallback pool (counted in n). */
  nFallbackPool: number;
  /** Extreme events set aside (only in the "without extreme events" variant). */
  setAside: number;
  smallSample: boolean;
  p5: number;
  p50: number;
  min: { value: number; weekendId: string };
}

export interface SetAsideWeekend {
  weekendId: string;
  label: string;
  g: number;
}

/** Observed one-way cost of one size bucket in the weekend window (Sunday 18:00-20:00 ET), per ticker. */
export interface ExitCostBucket {
  /** `SizeBucketId` ("0-1k", "1k-5k", "5k-25k", "25k+"). */
  id: string;
  label: string;
  /** Weekends with enough trades of this size (>= 5 buys and >= 5 sells with a local midpoint). */
  n: number;
  /** Weekends measured but with too few trades of this size. */
  insufficient: number;
  /** Weekends among `n` with a negative measured spread (cost counted as 0). */
  negative: number;
  median_spread: number | null;
  median_cost: number | null;
  trades: number;
  /** `<Verify>` of the median (server-built, with sources); null when not available. */
  verification: Verification | null;
}

/** Observed one-way cost of one size bucket in the Monday-open window (09:30-10:00 ET): the cost of leaving at O_mon. */
export interface MondayCostBucket {
  id: string;
  label: string;
  n: number;
  median_cost: number | null;
}

export interface ExitCostStats {
  windowLabel: string;
  weekendsUsable: number;
  weekendsRecorded: number;
  buckets: ExitCostBucket[];
  /** Same measurement in the Monday-open window, used as the exit leg of the sizing round trip (v3 #11). */
  mondayOpen?: { windowLabel: string; buckets: MondayCostBucket[] } | null;
}

export interface TickerRisk {
  ticker: string;
  underlying: string;
  name: string;
  all: GapRiskStats | null;
  /** Same statistics without the flagged extreme events; null when none is flagged for this ticker. */
  withoutExtreme: GapRiskStats | null;
  setAside: SetAsideWeekend[];
  /** Usable weekends `[weekendId, g]`, oldest first (for the portfolio figure). */
  series: [string, number][];
  /** Recorded 5-minute window responses behind the statistics (for <Verify>). */
  source: VerifySourceSummary | null;
  /** Observed cost of trading at the weekend (B4); null/absent when the snapshot has no recorded trade windows. */
  exitCost?: ExitCostStats | null;
}

export interface RiskContext {
  snapshotDate: string | null;
  observation: { id: string; label: string };
  /** Weekends recorded in the snapshot: first and last weekend id. */
  range: { from: string; to: string } | null;
  tickers: Record<string, TickerRisk>;
}

// ---------------------------------------------------------------------------------------------------------------
// Positions (from /api/wallet or the example portfolio)
// ---------------------------------------------------------------------------------------------------------------

export type ExposureSource = "wallet" | "example";

export interface ExposurePosition {
  ticker: string;
  underlying: string;
  name: string;
  mint: string;
  /** `amount_raw / 10^decimals`: the unit the price refers to. */
  amount: number;
  /** Share-equivalent amount a wallet displays (Scaled UI Amount multiplier applied). */
  uiAmount: number | null;
  multiplier: number | null;
  priceUsd: number | null;
  /** Human description of where the price comes from. */
  priceSource: string | null;
  /** When the price is the one recorded in the snapshot (not live): its `fetched_at`. Null for a live price. */
  priceRecordedAt: string | null;
  valueUsd: number | null;
  amountSource: "coingecko" | "rpc" | "example";
  /** `not_applicable` for the example portfolio (no balance to compare). */
  check: AmountCheck | "not_applicable";
  /** How the two sources differ when they do (`moved` / `mismatch`); absent otherwise. */
  amountDiff?: AmountDiff | null;
  warnings: PositionWarning[];
  flags: MintFlags | null;
  /** Receipts behind the amount and price (CoinGecko API). */
  valueReceipts: Receipt[];
  /** Receipts behind the mint flags (Solana RPC `getAccountInfo`). */
  flagReceipts: Receipt[];
}

export interface SourceNote {
  origin: "live" | "snapshot" | "mixed" | null;
  fetchedAt: string | null;
}

export interface ExposureView {
  source: ExposureSource;
  /** Wallet address (null for the example). */
  address: string | null;
  positions: ExposurePosition[];
  totalValueUsd: number;
  /** Universe tickers whose balance is unknown (no source answered). */
  unknown: string[];
  balances: SourceNote;
  mints: SourceNote;
  /** Solana RPC token accounts (amounts when CoinGecko has no balances, and the cross-check). */
  rpc: SourceNote;
  /** Prices used for the values (live or recorded). */
  prices: SourceNote;
  /** Valuation rule as served by the API. */
  valuation: string;
  /** Set when the address is not a personal wallet (pool, program, token account, mint): the page warns first. */
  addressNotice?: AddressNotice | null;
}

/**
 * Positions read live from the Solana RPC but valued at prices recorded in the snapshot (no CoinGecko key on the
 * server, or its wallet budget is spent). The UI labels these values as recorded-price valuations.
 */
export function isRpcWithRecordedPrices(view: ExposureView): boolean {
  return view.source === "wallet" && view.balances.origin === null && view.rpc.origin !== null && view.prices.origin !== null && view.prices.origin !== "live";
}

const PRICE_SOURCE_LABEL = {
  coingecko_wallet_balances: "CoinGecko wallet balances (price_usd)",
  coingecko_token_pools: "GeckoTerminal price of the largest USDC/USDT pool",
} as const;

function originOf(origins: readonly ("live" | "snapshot")[]): SourceNote["origin"] {
  const set = new Set(origins);
  return set.size === 0 ? null : set.size > 1 ? "mixed" : [...set][0];
}

/** `/api/wallet/<address>` → view model. Receipts are split by source (CoinGecko vs Solana RPC). */
export function exposureFromHoldings(h: WalletHoldings): ExposureView {
  const priced = h.positions.flatMap((p) => (p.price ? [p.price] : []));
  const positions = h.positions.map((p): ExposurePosition => {
    const flagReceipts = p.receipts.filter((r) => r.source === "solana-rpc" && r.endpoint === "getAccountInfo");
    const valueReceipts = p.receipts.filter((r) => !flagReceipts.includes(r));
    return {
      ticker: p.ticker,
      underlying: p.underlying,
      name: p.name,
      mint: p.mint,
      amount: p.amount,
      uiAmount: p.uiAmount,
      multiplier: p.multiplier,
      priceUsd: p.priceUsd,
      priceSource: p.price
        ? `${PRICE_SOURCE_LABEL[p.price.source]}${p.price.origin === "snapshot" ? `, recorded ${formatUtcDate(p.price.fetchedAt)} (not today's price)` : ""}`
        : null,
      priceRecordedAt: p.price?.origin === "snapshot" ? p.price.fetchedAt : null,
      valueUsd: p.valueUsd,
      amountSource: p.amountSource,
      check: p.check,
      amountDiff: p.amountDiff ?? null,
      warnings: p.warnings,
      flags: p.flags,
      valueReceipts,
      flagReceipts,
    };
  });
  return {
    source: "wallet",
    address: h.address,
    positions,
    totalValueUsd: h.totalValueUsd,
    unknown: h.unknown,
    balances: { origin: h.sources.coingecko.origin, fetchedAt: h.sources.coingecko.fetchedAt },
    mints: { origin: h.sources.mints.origin, fetchedAt: h.sources.mints.fetchedAt },
    rpc: { origin: h.sources.rpc.origin, fetchedAt: h.sources.rpc.fetchedAt },
    prices: { origin: originOf(priced.map((p) => p.origin)), fetchedAt: priced.map((p) => p.fetchedAt).sort()[0] ?? null },
    valuation: h.valuation,
    addressNotice: addressNotice(h.addressInfo ?? null),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Risk in USD
// ---------------------------------------------------------------------------------------------------------------

export interface PositionGapRisk {
  /** V·P5(g) */
  p5Usd: number;
  /** V·min(g), with the weekend of the worst gap. */
  minUsd: number;
  minWeekendId: string;
  /** V·P50(g) */
  p50Usd: number;
  stats: GapRiskStats;
}

/** `V·P5(g)`, `V·min(g)` and `V·P50(g)`; null without a value or without statistics. */
export function positionGapRisk(valueUsd: number | null, stats: GapRiskStats | null): PositionGapRisk | null {
  if (valueUsd === null || !Number.isFinite(valueUsd) || !stats) return null;
  return {
    p5Usd: valueUsd * stats.p5,
    minUsd: valueUsd * stats.min.value,
    minWeekendId: stats.min.weekendId,
    p50Usd: valueUsd * stats.p50,
    stats,
  };
}

export interface PortfolioGapHistory {
  /** Weekends where every included ticker has a usable measurement. */
  n: number;
  p5Usd: number;
  p50Usd: number;
  worst: { usd: number; weekendId: string };
  /** Value of the positions included (tickers with a price and statistics). */
  valueUsd: number;
  /** Tickers in the figure. */
  tickers: string[];
  /** Held tickers left out (no price or no history). */
  excludedTickers: string[];
  smallSample: boolean;
}

export const SMALL_JOINT_SAMPLE = 20;

/**
 * Historical USD change of the portfolio from Friday close to Monday open, Σ V_i·g_i, on the weekends where every
 * included ticker is usable. `skipWeekends` removes weekends (e.g. those with a flagged extreme event on a held
 * ticker). Null when fewer than one joint weekend remains.
 */
export function portfolioGapHistory(
  positions: readonly Pick<ExposurePosition, "ticker" | "valueUsd">[],
  risk: Readonly<Record<string, TickerRisk>>,
  options: { skipWeekends?: ReadonlySet<string> } = {},
): PortfolioGapHistory | null {
  const value = new Map<string, number>();
  const excluded: string[] = [];
  for (const p of positions) {
    const r = risk[p.ticker];
    if (p.valueUsd === null || !Number.isFinite(p.valueUsd) || p.valueUsd <= 0 || !r || r.series.length === 0) {
      excluded.push(p.ticker);
      continue;
    }
    value.set(p.ticker, (value.get(p.ticker) ?? 0) + p.valueUsd);
  }
  const tickers = [...value.keys()];
  if (tickers.length === 0) return null;

  const gByTicker = new Map(tickers.map((t) => [t, new Map(risk[t].series)]));
  const first = gByTicker.get(tickers[0])!;
  const samples: { usd: number; weekendId: string }[] = [];
  for (const weekendId of [...first.keys()].sort()) {
    if (options.skipWeekends?.has(weekendId)) continue;
    let usd = 0;
    let complete = true;
    for (const t of tickers) {
      const g = gByTicker.get(t)!.get(weekendId);
      if (g === undefined) {
        complete = false;
        break;
      }
      usd += value.get(t)! * g;
    }
    if (complete) samples.push({ usd, weekendId });
  }
  if (samples.length === 0) return null;
  const values = samples.map((s) => s.usd);
  // Worst weekend: lowest change; ties keep the oldest weekend (samples are oldest first).
  const worst = samples.reduce((w, s) => (s.usd < w.usd ? s : w), samples[0]);
  return {
    n: samples.length,
    p5Usd: quantile(values, 0.05)!,
    p50Usd: quantile(values, 0.5)!,
    worst,
    valueUsd: [...value.values()].reduce((a, b) => a + b, 0),
    tickers,
    excludedTickers: excluded,
    smallSample: samples.length < SMALL_JOINT_SAMPLE,
  };
}

/** Weekends with a flagged extreme event on any of the given tickers. */
export function extremeWeekendsFor(tickers: readonly string[], risk: Readonly<Record<string, TickerRisk>>): Set<string> {
  return new Set(tickers.flatMap((t) => risk[t]?.setAside.map((s) => s.weekendId) ?? []));
}

// ---------------------------------------------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------------------------------------------

export const WARNING_LABELS: Record<PositionWarning, { text: string; tone: "danger" | "warn" }> = {
  amount_mismatch: { text: "CoinGecko and Solana RPC report different amounts", tone: "warn" },
  frozen_account: { text: "A token account of this position is frozen", tone: "danger" },
  mint_paused: { text: "The issuer has paused all transfers of this token", tone: "danger" },
  multiplier_change_pending: { text: "A multiplier change (dividend or corporate action) is scheduled", tone: "warn" },
  flags_unavailable: { text: "Mint flags could not be read", tone: "warn" },
  no_price: { text: "No price: the position is not valued", tone: "warn" },
  decimals_mismatch: { text: "Sources disagree on the token decimals", tone: "warn" },
};

export const CHECK_LABELS: Record<ExposurePosition["check"], { text: string; detail: string; tone: "ok" | "warn" | "muted" }> = {
  match: { text: "match", detail: "CoinGecko balance equals the Solana RPC token accounts (raw units)", tone: "ok" },
  moved: { text: "moved between reads", detail: "CoinGecko and the Solana RPC differ slightly: read at different times, the balance moved", tone: "muted" },
  mismatch: { text: "mismatch", detail: "CoinGecko balance differs from the Solana RPC token accounts", tone: "warn" },
  coingecko_only: { text: "CoinGecko only", detail: "Solana RPC did not answer: amount from CoinGecko, not cross-checked", tone: "muted" },
  rpc_only: { text: "RPC only", detail: "CoinGecko did not answer: amount from the Solana RPC, not cross-checked", tone: "muted" },
  not_applicable: { text: "n/a (example)", detail: "Example amounts: there is no balance to cross-check", tone: "muted" },
};

const PCT_FORMAT = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "0.06 %"; under 0.01 % it says so instead of "0.00 %". */
export function formatDiffPct(relative: number): string {
  const pct = relative * 100;
  return pct > 0 && pct < 0.005 ? "<0.01 %" : `${PCT_FORMAT.format(pct)} %`;
}

/** "19:12:02Z" (same UTC day as `ref`) or "Dec 7, 19:12Z" (another day). */
function readTime(iso: string | null, ref: string | null): string {
  if (!iso) return "an unknown time";
  const t = iso.slice(11, 19);
  if (!/^\d\d:\d\d:\d\d$/.test(t)) return iso;
  if (ref && ref.slice(0, 10) !== iso.slice(0, 10)) return `${formatUtcDate(iso)} ${t.slice(0, 5)}Z`;
  return `${t}Z`;
}

function amountText(v: number): string {
  return v.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

/** Label of the RPC check of a position, with the explanation when the two amounts differ. */
export function checkLabel(p: Pick<ExposurePosition, "check" | "amountDiff">): {
  text: string;
  detail: string;
  tone: "ok" | "warn" | "muted";
  explain: string | null;
} {
  const base = CHECK_LABELS[p.check];
  const d = p.amountDiff ?? null;
  if (!d || (p.check !== "moved" && p.check !== "mismatch")) return { ...base, explain: null };
  const both = `CoinGecko ${amountText(d.coingeckoAmount)} (updated ${readTime(d.coingeckoAt, d.rpcAt)}), Solana RPC ${amountText(d.rpcAmount)} (read ${readTime(d.rpcAt, d.coingeckoAt)}), difference ${formatDiffPct(d.relative)}`;
  if (p.check === "moved") {
    return {
      text: `moved between reads, Δ ${formatDiffPct(d.relative)}`,
      detail: `${both}. The balance changed between the two reads (an account that trades does); valued with the later one, the RPC.`,
      tone: "muted",
      explain: `${both}. Read at different times: the balance moved. Valued with the RPC amount.`,
    };
  }
  return {
    text: `mismatch, Δ ${formatDiffPct(d.relative)}`,
    detail: `${both}. More than ${MOVED_PCT} apart: not explained by reads at different times.`,
    tone: "warn",
    explain: `${both}. More than ${MOVED_PCT} apart: not explained by reads at different times.`,
  };
}

export type FlagTone = "danger" | "warn" | "muted";

export interface FlagChip {
  id: "paused" | "pausable" | "permanent_delegate" | "freeze" | "multiplier" | "default_frozen" | "transfer_hook";
  label: string;
  detail: string;
  tone: FlagTone;
}

/**
 * Badges for the mint flags. Red: the issuer can take or has stopped the tokens (paused now, permanent delegate).
 * Amber: the issuer can stop or change them (pausable, freeze authority, multiplier ≠ 1 or a scheduled change,
 * new accounts frozen, transfer hook).
 */
export function mintFlagChips(flags: MintFlags): FlagChip[] {
  const chips: FlagChip[] = [];
  if (flags.risk.paused) {
    chips.push({ id: "paused", label: "Paused now", detail: "pausableConfig.paused = true: every transfer is stopped", tone: "danger" });
  } else if (flags.risk.canPause) {
    chips.push({
      id: "pausable",
      label: "Pausable (not paused)",
      detail: "pausableConfig: the issuer can stop every transfer; paused = false when read",
      tone: "warn",
    });
  }
  if (flags.risk.canSeize) {
    chips.push({
      id: "permanent_delegate",
      label: "Permanent delegate",
      detail: "permanentDelegate: the issuer can transfer or burn tokens from any holder without their signature",
      tone: "danger",
    });
  }
  if (flags.risk.canFreeze) {
    chips.push({ id: "freeze", label: "Freeze authority", detail: "freezeAuthority: the issuer can freeze any token account", tone: "warn" });
  }
  const s = flags.scaledUiAmount;
  if (s) {
    const m = s.effectiveMultiplier;
    const pending = s.pendingChange;
    chips.push({
      id: "multiplier",
      label: `Multiplier ×${formatMultiplier(m)}${pending ? ` → ×${formatMultiplier(s.newMultiplier)}` : ""}`,
      detail: pending
        ? `scaledUiAmountConfig: displayed amounts change to ×${formatMultiplier(s.newMultiplier)} on ${s.newMultiplierEffectiveAt.slice(0, 10)}`
        : "scaledUiAmountConfig: wallets display raw amount × multiplier (dividends); value uses the raw amount",
      tone: pending || m !== 1 ? "warn" : "muted",
    });
  }
  if (flags.risk.newAccountsFrozen) {
    chips.push({ id: "default_frozen", label: "New accounts frozen", detail: "defaultAccountState = frozen until the issuer thaws them", tone: "warn" });
  }
  if (flags.risk.hasTransferHook) {
    chips.push({ id: "transfer_hook", label: "Transfer hook", detail: "transferHook: a program runs on every transfer", tone: "warn" });
  }
  return chips;
}

export function formatMultiplier(m: number): string {
  // Up to 6 significant decimals, no trailing zeros ("1.0075", "1").
  return String(Number(m.toFixed(6)));
}

/** "−$1,234" / "+$56" with a real minus sign; whole dollars from $100, cents below. */
export function formatUsd(value: number, opts: { signed?: boolean; cents?: boolean } = {}): string {
  if (!Number.isFinite(value)) return "n/a";
  const abs = Math.abs(value);
  const digits = abs >= 100 && !opts.cents ? 0 : 2;
  const body = abs.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const isZero = Number(abs.toFixed(digits)) === 0;
  const sign = isZero ? "" : value < 0 ? "−" : opts.signed ? "+" : "";
  return `${sign}$${body}`;
}

/** Weekend id (Saturday) → "Nov 21, 2026". */
export function formatWeekend(weekendId: string): string {
  const d = new Date(`${weekendId}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return weekendId;
  return d.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
}
