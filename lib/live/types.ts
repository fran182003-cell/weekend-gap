// Response shape of GET /api/live (A12a). Isomorphic (types and constants only): client components import it.
//
// Same conventions as lib/api/types.ts: fractions for percentages, USD as numbers, ISO strings for instants, `null`
// when unknown, receipts listed once in `receipts[]` and referenced by id from rows and verifications.
import type { MarketPhase } from "../gap/calendar";
import type { ApiMode, ApiReceipt, ObservationInfo, PointView, PoolView, Verification, WeekendInfo } from "../api/types";
import type { ExclusionReason, WeekendStatus } from "../gap/metrics";

/** The server builds the live overlay at most once per clock minute; browsers and CDNs may keep it this long. */
export const LIVE_CACHE_SECONDS = 60;

/** A live price older than this (minutes since its candle started) is flagged `stale` (same limit as P_obs). */
export const LIVE_STALE_AFTER_MIN = 60;

export interface LiveWindow extends WeekendInfo {
  /** `weekend` (incl. long weekends such as Good Friday) or a mid-week `holiday` (e.g. Thanksgiving Thursday). */
  kind: "weekend" | "holiday";
  /** e.g. "Fri 2026-12-04 16:00 ET (EST)". */
  t_close_et: string;
  t_open_et: string;
}

export interface LiveMarket {
  /** NYSE phase at `as_of`; null only when the date is outside the hard-coded calendar (2025–2027). */
  phase: MarketPhase | null;
  /** True inside a closed window (phase `weekend` or `holiday`): the gap is live. */
  closed: boolean;
  /** Holiday name when phase is `holiday`. */
  holiday: string | null;
  /** Close of the session in progress (phase `open`). */
  session_close: string | null;
  /** Next regular open after `as_of` (null while open). */
  next_open: string | null;
  /** The closed window in progress (null when not closed). */
  window: LiveWindow | null;
  /** Next closed window that has not started (weekend or mid-week holiday). */
  next_window: LiveWindow | null;
  /** Seconds from `as_of` to `next_window.t_close`. */
  seconds_to_next_window: number | null;
  /** Seconds from `as_of` to `window.t_open` (closed) or `next_open`. */
  seconds_to_open: number | null;
}

/**
 * Why the overlay is not live:
 * - `market_open` / `market_overnight`: NYSE is in a session or between two weekday sessions (no window in progress);
 * - `snapshot_mode`: `DATA_MODE=snapshot`; `no_key`: no CoinGecko key on the server; `auth_failed`: the key was
 *   rejected (401/403);
 * - `no_universe`: no pool list (no snapshot and the universe could not be fetched);
 * - `calendar_out_of_range`: the date is outside the NYSE calendar in code.
 */
export type LiveReason = "market_open" | "market_overnight" | "snapshot_mode" | "no_key" | "auth_failed" | "no_universe" | "calendar_out_of_range";

export interface LiveStatus {
  /** `live`: rows carry prices fetched now. `replay`: no live rows; the UI shows the recorded Replay. */
  state: "live" | "replay";
  reason: LiveReason | null;
  /** Ready-to-show English sentence for the banner. */
  label: string;
  /** The P_obs time used for `p_obs` / `m` (weekend windows only; null otherwise). */
  observation: ObservationInfo | null;
  refresh_after_s: number;
}

/** Per-request failure codes (never error messages). */
export type LiveErrorCode =
  | "rate_limited"
  | "upstream_error"
  | "network_error"
  | "auth_failed"
  | "no_key"
  | "client_error"
  | "invalid_body"
  | "not_available"
  | "internal_error";

export interface LivePrice {
  /** Close of the latest 5-minute candle with volume > 0 at or before `as_of` (USD). */
  price: number;
  /** Start of that candle, ISO. */
  candle_start: string;
  /** Minutes from that candle's start to the start of the candle containing `as_of`. */
  age_min: number;
  /** The candle is the one containing `as_of`, still open: `price` is the latest trade so far. */
  in_progress: boolean;
  /** `age_min > LIVE_STALE_AFTER_MIN`. */
  stale: boolean;
}

export interface LiveCandidate {
  pool: string;
  name: string | null;
  /** Volume rank in the window so far (1 = top); null when the pool could not be fetched. */
  rank: number | null;
  /** USD volume of its candles from `t_close − 5 min` to now. */
  volume_usd: number | null;
  /** The measured pool. */
  chosen: boolean;
  last: LivePrice | null;
  error: LiveErrorCode | null;
}

export type LiveRowStatus = "live" | "no_trades" | "error";

export interface LiveRow {
  ticker: string;
  underlying: string;
  /** `live`: priced; `no_trades`: no candidate pool traded since t_close; `error`: no pool could be fetched. */
  status: LiveRowStatus;
  /** Set when `status` is `error` (the first failure). */
  error: LiveErrorCode | null;
  /** Measured pool (same volume and fallback-pool rule as the history), null when not priced. */
  pool: PoolView | null;
  /** Friday close (onchain) of this window, or the last close before a mid-week holiday. */
  c_fri: PointView | null;
  /** P_obs at the observation time (weekend windows; `pending` before it). Null for holiday windows. */
  p_obs: PointView | null;
  /** Latest traded price on the measured pool. */
  last: LivePrice | null;
  /** last / C_fri − 1 (fraction), when both exist. */
  m_now: number | null;
  /** P_obs / C_fri − 1 once the observation time has passed (weekend windows). */
  m: number | null;
  /** Lowest / highest traded price since t_close (closed candles only), and relative to C_fri. */
  path: { low: number; low_at: string; high: number; high_at: string; m_low: number | null; m_high: number | null; traded_candles: number } | null;
  /** The window as the engine sees it so far: `pending` until Monday, or `excluded` (e.g. stale C_fri). */
  window_status: WeekendStatus | null;
  exclusions: ExclusionReason[];
  exclusion_labels: string[];
  candidates: LiveCandidate[];
  /** `pool_unavailable`: a candidate pool could not be fetched, so the ranking may be incomplete; `stale_price`. */
  warnings: ("pool_unavailable" | "stale_price")[];
  /** Origin of the responses behind the row. */
  origin: "live" | "snapshot" | "mixed" | null;
  receipt_ids: string[];
  /** `m_now` and (when available) `m`. */
  verify: Partial<Record<"m_now" | "m", Verification>>;
}

export interface LiveResponse {
  api: 1;
  kind: "live";
  mode: ApiMode;
  snapshot_date: string | null;
  /** Instant the overlay was computed for (start of the clock minute). */
  as_of: string;
  generated_at: string;
  attribution: string;
  market: LiveMarket;
  live: LiveStatus;
  /** One row per ticker of the universe (empty unless `live.state` is `live`, or every request failed). */
  rows: LiveRow[];
  receipts: ApiReceipt[];
}
