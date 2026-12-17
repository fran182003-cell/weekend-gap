// Response shapes of the internal API (A6): /api/board, /api/ticker/[symbol], /api/health.
//
// Isomorphic (types and constants only): client components import these to read the JSON. Every number is plain
// JSON (fractions for percentages, USD as numbers, ISO strings for instants, `null` when unknown). Receipts are
// listed once per response in `receipts[]` and referenced by id (`receipt_ids`) from rows and verifications.
import type { Receipt } from "../cg/receipt";
import type { ObservationPoint } from "../gap/calendar";
import type { EventSource } from "../gap/events";
import type { ExclusionReason, GapMetrics, WeekendStatus } from "../gap/metrics";
import type { Candle, PointKind, PointStatus } from "../gap/points";
import type { AggregateGapStats, GapStats, GapStatsVariants } from "../gap/stats";
import type { BucketCost, CostSummary, SizeBucketId, TicketSide } from "../gap/cost";
import type { CostWindowKind } from "../data/trades";

export const API_VERSION = 1 as const;

/** Cache of every API response (seconds). */
export const API_CACHE_SECONDS = 60;

export const ONCHAIN_ATTRIBUTION = "On-chain data provided by GeckoTerminal";

// ---------------------------------------------------------------------------------------------------------------
// Mode
// ---------------------------------------------------------------------------------------------------------------

export interface ApiMode {
  /** `DATA_MODE` as configured. */
  requested: "auto" | "live" | "snapshot";
  /** Where CoinGecko data is served from right now. */
  effective: "live" | "snapshot";
  has_key: boolean;
  /** Why `effective` is snapshot although auto was requested (`no_key`, `auth_failed`), else null. */
  fallback_reason: string | null;
  /** Completed weekends (statistics, Replay) always come from the recorded snapshot (design D3). */
  history: "snapshot";
  snapshot_date: string | null;
}

// ---------------------------------------------------------------------------------------------------------------
// Receipts and verification (V1)
// ---------------------------------------------------------------------------------------------------------------

/** A receipt with a stable id (the snapshot entry id) so rows can point to it. */
export interface ApiReceipt extends Receipt {
  id: string;
}

export interface VerifyInput {
  /** e.g. "O_mon", "C_fri", "k (r > 0)", "n". */
  name: string;
  value: number | string | null;
  /** What the value is, e.g. "close of the 5-min candle starting 2026-11-23T14:30:00Z". */
  detail?: string;
  /** Instant of the value (last traded candle start), ISO. */
  at?: string | null;
  /** Receipt of the response the value was read from. */
  receipt_ids?: string[];
}

export interface VerifySample {
  /** Usable weekends in the statistic. */
  n: number;
  /** Excluded weekends (not in `n`), by rule. */
  excluded: number;
  excluded_by_reason: Partial<Record<ExclusionReason, number>>;
  /** Weekends measured on a fallback pool (counted in `n`). */
  fallback_pool: number;
  /** Usable weekends set aside as extreme events (only in "without extreme events" figures). */
  set_aside: number;
  small_sample: boolean;
}

/** Summary of many recorded responses behind an aggregate figure (too many to list one by one). */
export interface VerifySourceSummary {
  /** Endpoint template, e.g. `/onchain/networks/solana/pools/{pool}/ohlcv/minute`. */
  endpoint: string;
  /** Params shared by every response (the per-weekend `before_timestamp` / `limit` vary). */
  params: Record<string, unknown>;
  responses: number;
  first_fetched_at: string | null;
  last_fetched_at: string | null;
  snapshot_date: string | null;
  /** Where to check every sha256: the snapshot manifest. */
  manifest: string | null;
  /** Per-weekend receipts are served by this API path. */
  detail: string | null;
}

/** Everything `<Verify>` shows for one highlighted figure. */
export interface Verification {
  id: string;
  label: string;
  value: number | null;
  unit: "fraction" | "usd" | "count";
  /** Definition, e.g. "g = O_mon / C_fri − 1". */
  formula: string;
  /** The formula with its inputs, e.g. "g = 240.00 / 200.00 − 1 = +20.00 %". Null when the value is null. */
  calculation: string | null;
  inputs: VerifyInput[];
  sample: VerifySample | null;
  /** Receipts of the responses used (in `receipts[]` of the same response). */
  receipt_ids: string[];
  /** Aggregates: summary of the responses used. */
  sources: VerifySourceSummary[];
  notes: string[];
}

// ---------------------------------------------------------------------------------------------------------------
// Weekend rows
// ---------------------------------------------------------------------------------------------------------------

export interface WeekendInfo {
  id: string;
  close_date: string;
  open_date: string;
  t_close: string;
  t_open: string;
  long: boolean;
  early_close: boolean;
  holidays: { date: string; name: string }[];
  duration_hours: number;
}

export interface ObservationInfo {
  id: ObservationPoint;
  label: string;
  /** Instant of P_obs for the weekend of the response (board), else null. */
  at: string | null;
}

export interface PointView {
  kind: PointKind;
  status: PointStatus;
  /** Close of the last traded candle at or before the reference candle (USD), when `ok`. */
  price: number | null;
  /** Start of the reference candle, ISO. */
  ref_at: string;
  /** Start of the last traded candle, ISO. */
  last_trade_at: string | null;
  age_min: number | null;
  limit_min: number;
}

export interface PoolView {
  address: string;
  name: string | null;
  dex: string | null;
  /** Volume rank in the weekend window (1 = top). */
  rank: number | null;
  /** USD volume of the pool in [t_close − 5 min, t_open]. */
  window_volume_usd: number;
  /** Reserve today (from `tokens/{mint}/pools` at snapshot time), not at the weekend. */
  reserve_usd_today: number | null;
  /** The top-volume pool of the weekend (differs from `address` on a fallback pool). */
  top_pool: string | null;
  fallback: boolean;
}

export interface CandidateView {
  pool: string;
  rank: number;
  volume_usd: number;
  status: WeekendStatus;
  exclusions: ExclusionReason[];
  /** Monday gap measured on this pool alone (quality control). */
  g: number | null;
  measured: boolean;
  /** Its 5-min candles are stored in the snapshot (false: only listed in windows.json, it cannot change the result). */
  stored: boolean;
}

export interface ExtremeEventView {
  id: string;
  badge: string;
  label: string;
  sources: EventSource[];
  verified_at: string;
}

export interface StrictView {
  status: WeekendStatus;
  exclusions: ExclusionReason[];
  pool: string | null;
  metrics: GapMetrics;
}

// ---------------------------------------------------------------------------------------------------------------
// Observed cost (B1)
// ---------------------------------------------------------------------------------------------------------------

/** One size bucket of one trade window (lib/gap/cost.ts → BucketCost), with its label. Fractions, USD. */
export interface CostBucketView extends BucketCost {
  label: string;
}

/** Address-free aggregates of the `trades/range` pages of one window on the measured pool. */
export interface CostWindowView {
  kind: CostWindowKind;
  /** e.g. "Sunday 18:00–20:00 ET (P_obs ± 1 h)". */
  label: string;
  from: string;
  to: string;
  /** False when the window was cut at the page cap: the figures cover its newest trades only. */
  complete: boolean;
  /** Trades received, anomalous ones (left out), unreadable ones, used ones. */
  trades: number;
  anomalous: number;
  unparsed: number;
  used: number;
  max_trade_usd: number | null;
  /** In SIZE_BUCKETS order: $0–1k, $1k–5k, $5k–25k, > $25k. */
  buckets: CostBucketView[];
  all: CostBucketView;
  /** Receipts of the pages (bodies not stored: they list trader addresses). Empty on rows without detail. */
  receipt_ids: string[];
}

export interface PoolFeeView {
  pool: string;
  /** `pool_fee_percentage` of the pool endpoint at snapshot time, in percent (0.25 = 0.25 %), or null. */
  pool_fee_percentage: number | null;
  note: string;
  receipt_ids: string[];
}

/** Gross r and r after the observed costs for one size bucket. */
export interface NetResultView {
  bucket: SizeBucketId;
  label: string;
  side: TicketSide;
  /** Gross result for this side (buy_weekend: r; sell_weekend: −r, the same units bought back at O_mon). */
  gross: number | null;
  /** One-way cost paid at P_obs (weekend window) and at O_mon (Monday-open window). */
  entry_cost: number | null;
  exit_cost: number | null;
  /** Where each cost comes from: this weekend's window, or the ticker's median over weekends when this one had too few trades. */
  entry_source: "this_weekend" | "ticker_median" | null;
  exit_source: "this_weekend" | "ticker_median" | null;
  /** Weekends behind the ticker median when that is the source (at least MIN_WEEKENDS_FOR_MEDIAN), else null. */
  entry_weekends: number | null;
  exit_weekends: number | null;
  net: number | null;
}

export interface RowCostView {
  pool: string;
  fee: PoolFeeView;
  weekend: CostWindowView | null;
  monday_open: CostWindowView | null;
  /** Buying at P_obs and selling at O_mon, per size bucket (SIZE_BUCKETS order). */
  net: NetResultView[];
  /**
   * Keys `cost.weekend.<bucket>`, `cost.monday_open.<bucket>` and `net.<bucket>` (only figures that exist). Filled on
   * the board rows and on the `?weekend=` row of the ticker; `{}` elsewhere.
   */
  verify: Record<string, Verification>;
}

/** Ticker-level summary of the observed cost over every recorded weekend. */
export interface CostStatsView {
  ticker: string;
  /** Usable weekends (Sunday 19:00 ET, default criterion) and how many have recorded trade windows. */
  weekends_usable: number;
  weekends_recorded: number;
  windows: Record<CostWindowKind, { label: string; buckets: (CostSummary & { label: string })[]; all: CostSummary & { label: string } }>;
  pool_fees: PoolFeeView[];
  /** Keys `<window>.<bucket>` (median one-way cost), with sample and sources. */
  verify: Record<string, Verification>;
  notes: string[];
}

export interface WeekendRow {
  ticker: string;
  underlying: string;
  weekend_id: string;
  observation: ObservationPoint;
  status: WeekendStatus;
  exclusions: ExclusionReason[];
  exclusion_labels: string[];
  pool: PoolView | null;
  points: Record<PointKind, PointView> | null;
  /** m = P_obs / C_fri − 1, g = O_mon / C_fri − 1, r = O_mon / P_obs − 1 (fractions). */
  metrics: GapMetrics;
  /** Weekend low / high on the measured pool, and relative to C_fri. */
  path: { low: number; low_at: string; high: number; high_at: string; m_low: number | null; m_high: number | null; traded_candles: number } | null;
  candidates: CandidateView[];
  extreme_event: ExtremeEventView | null;
  /** Under the strict criterion (`poolFallback: false`), only when it differs from the default. */
  strict: StrictView | null;
  /**
   * Set when the result may depend on pools the snapshot did not store (non-default observation time, every
   * stored pool stale and unstored traded pools exist). Null otherwise.
   */
  coverage_note: string | null;
  /** Receipts of the 5-minute candle pages of the measured pool. */
  receipt_ids: string[];
  /** Verification of m, g, r (only those that are not null). */
  verify: Partial<Record<"m" | "g" | "r", Verification>>;
  /** Observed cost on the measured pool (B1); null when the weekend is not usable or has no recorded trade windows. */
  cost: RowCostView | null;
}

// ---------------------------------------------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------------------------------------------

export interface CriterionComparison {
  /** True when the strict criterion changes any weekend (status, pool or metrics). */
  differs: boolean;
  summary: string;
  n_default: number;
  n_strict: number;
  /** Weekends whose measurement changes, oldest first. */
  changed: { ticker: string; weekend_id: string; default: StrictView; strict: StrictView }[];
}

export interface StatsBlock<S extends GapStats = GapStats> {
  /** Default criterion: fallback pool on (A5b). */
  default: GapStatsVariants<S>;
  /** Strict criterion: always the top-volume pool (`poolFallback: false`). */
  strict: GapStatsVariants<S>;
  comparison: CriterionComparison;
  /** Highlighted figures, keyed `<criterion>.<variant>.<figure>`, e.g. `default.all.mondayAboveWeekend`. */
  verify: Record<string, Verification>;
}

// ---------------------------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------------------------

interface BaseResponse {
  api: typeof API_VERSION;
  mode: ApiMode;
  snapshot_date: string | null;
  generated_at: string;
  attribution: string;
  receipts: ApiReceipt[];
}

export interface TickerSummary {
  ticker: string;
  underlying: string;
  name: string | null;
  mint: string;
  rwa_id: string;
  asset_type: "stock" | "etf";
}

export interface BoardResponse extends BaseResponse {
  kind: "board";
  observation: ObservationInfo;
  weekend: WeekendInfo;
  /** Weekends in the snapshot, newest first (for the picker). */
  weekends: { id: string; close_date: string; open_date: string; long: boolean }[];
  /** The latest complete weekend (the picker default). */
  default_weekend: string;
  tickers: TickerSummary[];
  /** One row per ticker for the selected weekend, universe order. */
  rows: WeekendRow[];
  stats: {
    /** Pooled across tickers, every weekend in the snapshot, for the selected observation time. */
    aggregate: StatsBlock<AggregateGapStats>;
    /** Per ticker, default criterion, with and without extreme events. */
    by_ticker: Record<string, GapStatsVariants>;
    /** Per ticker, observed cost over every recorded weekend (B1). Verify only for the weekend window. */
    cost_by_ticker: Record<string, CostStatsView>;
  };
}

export interface ChartSeries {
  pool: string;
  timeframe: "day" | "hour";
  /** [start unix s, open, high, low, close, volume USD], oldest first. */
  candles: Candle[];
  receipt_ids: string[];
}

export interface WeekendDetail {
  weekend: WeekendInfo;
  row: WeekendRow;
  /** 5-minute candles of every stored pool of the weekend window, rank order. */
  series: { pool: string; rank: number | null; measured: boolean; candles: Candle[]; receipt_ids: string[] }[];
  window: { from: string; until: string };
}

export interface TickerResponse extends BaseResponse {
  kind: "ticker";
  observation: ObservationInfo;
  ticker: TickerSummary & {
    pools: { address: string; name: string; dex: string | null; reserve_usd_today: number; created_at: string | null; quote: string | null }[];
  };
  /**
   * Every weekend in the snapshot, newest first, including excluded ones with their reason. `verify` is filled only
   * for the `?weekend=` one and for extreme-event weekends (`{}` elsewhere: ask `?weekend=<id>` for it).
   */
  weekends: WeekendRow[];
  stats: StatsBlock;
  extreme_events: ExtremeEventView[];
  chart: {
    /** Hourly candles of the largest pool (last ~100 days before the snapshot cut-off). */
    hourly: ChartSeries | null;
    /** Daily candles of the largest pool, whole history. */
    daily: ChartSeries | null;
  };
  /** `/rwas/{id}/market_chart` (hourly, 100 days) when recorded: aggregated tokenized price (`tokenized_prices`), [ms, USD]. */
  rwa_market_chart: { rwa_id: string; prices: [number, number][]; receipt_ids: string[] } | null;
  /** With `?weekend=`: the 5-minute path of that weekend on every stored pool. */
  detail: WeekendDetail | null;
  /** Observed cost over every recorded weekend (B1); null without trades.json in the snapshot. */
  cost: CostStatsView | null;
}

export interface HealthResponse {
  api: typeof API_VERSION;
  ok: boolean;
  mode: ApiMode;
  /** "pro" | "demo" when a key is configured. The key itself is never returned. */
  plan: string | null;
  snapshot: { available: boolean; date: string | null; entries: number; weekends: number; tickers: string[] };
  solana: { rpc: "custom" | "public" | "none" };
  checked_at: string;
}

export interface ApiError {
  api: typeof API_VERSION;
  error: "bad_request" | "unknown_ticker" | "weekend_not_recorded" | "no_snapshot" | "internal_error";
  message: string;
  /** For `weekend_not_recorded`: the recorded weekends. */
  available?: string[];
}
