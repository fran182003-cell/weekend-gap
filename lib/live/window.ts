// Live overlay (A12): which closed-market window an instant is in, the next one, and the 5-minute candle pages to
// fetch for the window in progress. Pure and isomorphic (no I/O, no clock: "now" is always an argument).
//
// A closed window is either
// - a weekend window (`weekendFor`: last session close before the weekend → next open, long when a holiday touches it,
//   e.g. Good Friday), or
// - a mid-week holiday window (e.g. Thanksgiving Thursday: Wednesday close → Friday open). `marketStatus` reports it as
//   phase `holiday`; it has no Saturday or Sunday, so it has no P_obs.
// Overnight between two sessions is not a window: the gap there is not what the app measures.
import { OHLCV_MAX_LIMIT, WINDOW_LEAD_SEC, windowRequest, type WindowPage } from "../data/windows";
import type { CgRequest } from "../cg/endpoints";
import {
  addDays,
  dayOfWeek,
  holidayName,
  isTradingDay,
  marketStatus,
  nextTradingDay,
  previousTradingDay,
  sessionFor,
  toNy,
  type CalendarDay,
  type MarketStatus,
  type MarketWeekend,
} from "../gap/calendar";
import { CANDLE_SECONDS, candleStartContaining } from "../gap/points";

export type ClosedWindowKind = "weekend" | "holiday";

export interface ClosedWindow {
  kind: ClosedWindowKind;
  /** Same shape as a weekend; for a holiday window `id`, `saturday` and `sunday` are the holiday date. */
  window: MarketWeekend;
}

const toSec = (d: Date) => Math.floor(d.getTime() / 1000);

/**
 * Closed window around a weekday NYSE holiday that is not part of a weekend window (Tue–Thu in practice): previous
 * session close → next session open. Throws for a trading day or a weekend date.
 */
export function holidayWindow(date: string): MarketWeekend {
  const dow = dayOfWeek(date);
  const name = holidayName(date);
  if (name === null || dow === 0 || dow === 6) throw new TypeError(`${date} is not a weekday NYSE holiday`);
  const closeDate = previousTradingDay(date);
  const openDate = nextTradingDay(date);
  const close = sessionFor(closeDate);
  const open = sessionFor(openDate);
  if (!close || !open) throw new Error(`No session around holiday ${date}`); // unreachable: trading days have sessions
  const holidays: CalendarDay[] = [];
  for (let d = addDays(closeDate, 1); d < openDate; d = addDays(d, 1)) {
    const h = holidayName(d);
    if (h) holidays.push({ date: d, name: h });
  }
  return {
    id: date,
    saturday: date,
    sunday: date,
    closeDate,
    openDate,
    tClose: close.close,
    tOpen: open.open,
    earlyClose: close.earlyClose,
    long: true,
    holidays,
    durationHours: (open.open.getTime() - close.close.getTime()) / 3_600_000,
  };
}

/** The closed window `now` is in (weekend or mid-week holiday), or null while the market is open or overnight. */
export function closedWindowAt(now: Date, status: MarketStatus = marketStatus(now)): ClosedWindow | null {
  if (status.phase === "weekend" && status.weekend) return { kind: "weekend", window: status.weekend };
  if (status.phase === "holiday") {
    const w = holidayWindow(toNy(now).date);
    const t = now.getTime();
    return w.tClose.getTime() <= t && t < w.tOpen.getTime() ? { kind: "holiday", window: w } : null;
  }
  return null;
}

/**
 * The next closed window that has not started at `now`: the next weekend window, or an earlier mid-week holiday window
 * (Friday and Monday holidays are part of their weekend window).
 */
export function nextClosedWindow(now: Date, status: MarketStatus = marketStatus(now)): ClosedWindow {
  const weekend = status.nextWeekend;
  const t = now.getTime();
  for (let d = toNy(now).date; d < weekend.saturday; d = addDays(d, 1)) {
    const dow = dayOfWeek(d);
    if (dow === 0 || dow === 6 || isTradingDay(d)) continue;
    const w = holidayWindow(d);
    if (w.tClose.getTime() > t && w.tOpen.getTime() <= weekend.tClose.getTime()) return { kind: "holiday", window: w };
  }
  return { kind: "weekend", window: weekend };
}

// ---------------------------------------------------------------------------------------------------------------
// Candle pages of the window in progress
// ---------------------------------------------------------------------------------------------------------------

export interface LivePlan {
  /** First candle start wanted: `t_close − 60 min`, as in the snapshot windows (C_fri needs ≤ 10 min of look-back). */
  from: number;
  /** Start of the 5-minute candle containing `asOf` (still open: its close is the latest trade so far). */
  anchor: number;
  /** The series is complete up to here (`asOf`, unix s). */
  dataUntil: number;
  /**
   * Pages, newest first. Older pages are anchored on fixed 1000-candle steps from `from`, so they stay the same
   * request (and cache entry) for the whole window; only the newest page moves with the clock.
   */
  pages: (WindowPage & { complete: boolean })[];
}

/** Pages of 5-minute candles covering `[t_close − 60 min, now]` of a closed window. */
export function livePlan(window: MarketWeekend, asOfSec: number): LivePlan {
  const tClose = toSec(window.tClose);
  if (!(asOfSec >= tClose)) throw new RangeError("asOf is before the window's t_close");
  const from = tClose - WINDOW_LEAD_SEC;
  const anchor = candleStartContaining(asOfSec);
  const total = (anchor - from) / CANDLE_SECONDS + 1;
  const pages: LivePlan["pages"] = [];
  // Full pages from the start of the window: [from + k·1000·5 min, …], anchored on their newest candle.
  const full = Math.floor((total - 1) / OHLCV_MAX_LIMIT);
  for (let k = 0; k < full; k++) {
    pages.push({ before_timestamp: from + ((k + 1) * OHLCV_MAX_LIMIT - 1) * CANDLE_SECONDS, limit: OHLCV_MAX_LIMIT, complete: true });
  }
  const rest = total - full * OHLCV_MAX_LIMIT;
  pages.push({ before_timestamp: anchor, limit: rest, complete: false });
  return { from, anchor, dataUntil: asOfSec, pages: pages.reverse() };
}

/** Same request shape as the snapshot windows (`windowRequest`): USD, the stock as base, empty intervals included. */
export function liveRequest(pool: string, page: WindowPage): CgRequest {
  return windowRequest(pool, { before_timestamp: page.before_timestamp, limit: page.limit });
}
