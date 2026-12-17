/**
 * NYSE trading calendar and weekend windows.
 *
 * Pure functions, no I/O. All market times are wall-clock times in
 * America/New_York, converted to UTC instants with real DST rules through
 * `@date-fns/tz`. Calendar dates are plain `YYYY-MM-DD` strings (NY dates).
 *
 * Definitions (see docs/METHODOLOGY.md):
 * - `t_close`: last NYSE trading day before the weekend, 16:00 ET
 *   (13:00 ET on scheduled early closes).
 * - `t_open`: next NYSE trading day after the weekend, 09:30 ET.
 * - A weekend is "long" when a holiday falls on the Friday before or the
 *   Monday after it (Good Friday, MLK, Presidents, Memorial, Labor, …), i.e.
 *   `t_close` is not on Friday or `t_open` is not on Monday.
 *
 * Holidays and early closes are hard-coded from the official NYSE sources
 * below. Dates outside `NYSE_CALENDAR_COVERAGE` throw `CalendarRangeError`
 * instead of guessing.
 */
import { TZDate } from "@date-fns/tz";

export const NYSE_TZ = "America/New_York";

/** Official sources for the hard-coded holidays and early closes. */
export const NYSE_CALENDAR_SOURCES = [
  {
    label: "NYSE Holidays & Trading Hours (2026–2028)",
    url: "https://www.nyse.com/markets/hours-calendars",
  },
  {
    label: "NYSE Group 2025, 2026 and 2027 Holiday and Early Closings Calendar (ICE press release, 2024)",
    url: "https://ir.theice.com/press/news-details/2024/NYSE-Group-Announces-2025-2026-and-2027-Holiday-and-Early-Closings-Calendar/default.aspx",
  },
  {
    label: "NYSE closes on January 9, 2025 (National Day of Mourning for President Carter)",
    url: "https://ir.theice.com/press/news-details/2024/The-New-York-Stock-Exchange-Will-Close-Markets-on-January-9-to-Honor-the-Passing-of-Former-President-Jimmy-Carter-on-National-Day-of-Mourning/default.aspx",
  },
] as const;

/** Inclusive range of NY calendar dates the hard-coded tables cover. */
export const NYSE_CALENDAR_COVERAGE = { from: "2025-01-01", to: "2027-12-31" } as const;

export const REGULAR_OPEN = "09:30";
export const REGULAR_CLOSE = "16:00";
export const EARLY_CLOSE = "13:00";

export interface CalendarDay {
  /** NY calendar date, `YYYY-MM-DD`. */
  date: string;
  name: string;
}

/** Full-day NYSE closures (weekdays only), checked 2026-12-03 against the sources above. */
export const NYSE_HOLIDAYS: readonly CalendarDay[] = [
  // 2025
  { date: "2025-01-01", name: "New Year's Day" },
  { date: "2025-01-09", name: "National Day of Mourning (President Carter)" },
  { date: "2025-01-20", name: "Martin Luther King, Jr. Day" },
  { date: "2025-02-17", name: "Washington's Birthday" },
  { date: "2025-04-18", name: "Good Friday" },
  { date: "2025-05-26", name: "Memorial Day" },
  { date: "2025-06-19", name: "Juneteenth National Independence Day" },
  { date: "2025-07-04", name: "Independence Day" },
  { date: "2025-09-01", name: "Labor Day" },
  { date: "2025-11-27", name: "Thanksgiving Day" },
  { date: "2025-12-25", name: "Christmas Day" },
  // 2026
  { date: "2026-01-01", name: "New Year's Day" },
  { date: "2026-01-19", name: "Martin Luther King, Jr. Day" },
  { date: "2026-02-16", name: "Washington's Birthday" },
  { date: "2026-04-03", name: "Good Friday" },
  { date: "2026-05-25", name: "Memorial Day" },
  { date: "2026-06-19", name: "Juneteenth National Independence Day" },
  { date: "2026-07-03", name: "Independence Day (observed)" },
  { date: "2026-09-07", name: "Labor Day" },
  { date: "2026-11-26", name: "Thanksgiving Day" },
  { date: "2026-12-25", name: "Christmas Day" },
  // 2027
  { date: "2027-01-01", name: "New Year's Day" },
  { date: "2027-01-18", name: "Martin Luther King, Jr. Day" },
  { date: "2027-02-15", name: "Washington's Birthday" },
  { date: "2027-03-26", name: "Good Friday" },
  { date: "2027-05-31", name: "Memorial Day" },
  { date: "2027-06-18", name: "Juneteenth National Independence Day (observed)" },
  { date: "2027-07-05", name: "Independence Day (observed)" },
  { date: "2027-09-06", name: "Labor Day" },
  { date: "2027-11-25", name: "Thanksgiving Day" },
  { date: "2027-12-24", name: "Christmas Day (observed)" },
];

/** Scheduled 13:00 ET early closes (equities), checked 2026-12-03 against the sources above. */
export const NYSE_EARLY_CLOSES: readonly CalendarDay[] = [
  { date: "2025-07-03", name: "Day before Independence Day" },
  { date: "2025-11-28", name: "Day after Thanksgiving" },
  { date: "2025-12-24", name: "Christmas Eve" },
  { date: "2026-11-27", name: "Day after Thanksgiving" },
  { date: "2026-12-24", name: "Christmas Eve" },
  { date: "2027-11-26", name: "Day after Thanksgiving" },
];

const HOLIDAY_BY_DATE = new Map(NYSE_HOLIDAYS.map((h) => [h.date, h.name]));
const EARLY_BY_DATE = new Map(NYSE_EARLY_CLOSES.map((e) => [e.date, e.name]));

export class CalendarRangeError extends Error {
  constructor(date: string) {
    super(
      `NYSE calendar only covers ${NYSE_CALENDAR_COVERAGE.from}..${NYSE_CALENDAR_COVERAGE.to}; got ${date}`,
    );
    this.name = "CalendarRangeError";
  }
}

// ---------------------------------------------------------------------------
// Plain calendar-date helpers (no time zone involved)
// ---------------------------------------------------------------------------

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDate(date: string): { y: number; m: number; d: number } {
  const match = DATE_RE.exec(date);
  if (!match) throw new TypeError(`Expected YYYY-MM-DD, got "${date}"`);
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    throw new TypeError(`Invalid calendar date "${date}"`);
  }
  return { y, m, d };
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

/** Adds `days` to a `YYYY-MM-DD` date (calendar arithmetic, DST-proof). */
export function addDays(date: string, days: number): string {
  const { y, m, d } = parseDate(date);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Day of week of a `YYYY-MM-DD` date: 0 = Sunday … 6 = Saturday. */
export function dayOfWeek(date: string): number {
  const { y, m, d } = parseDate(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function assertCovered(date: string): void {
  parseDate(date);
  if (date < NYSE_CALENDAR_COVERAGE.from || date > NYSE_CALENDAR_COVERAGE.to) {
    throw new CalendarRangeError(date);
  }
}

// ---------------------------------------------------------------------------
// Time zone conversions
// ---------------------------------------------------------------------------

/** UTC instant of a New York wall-clock time (`HH:MM`) on a NY date. */
export function nyWallClockToUtc(date: string, hhmm: string): Date {
  const { y, m, d } = parseDate(date);
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!match) throw new TypeError(`Expected HH:MM, got "${hhmm}"`);
  const tz = new TZDate(y, m - 1, d, Number(match[1]), Number(match[2]), NYSE_TZ);
  return new Date(tz.getTime());
}

/** NY calendar date (`YYYY-MM-DD`) and minutes since NY midnight for an instant. */
export function toNy(instant: Date | number): { date: string; minutes: number; dayOfWeek: number } {
  const tz = new TZDate(typeof instant === "number" ? instant : instant.getTime(), NYSE_TZ);
  return {
    date: `${pad(tz.getFullYear(), 4)}-${pad(tz.getMonth() + 1)}-${pad(tz.getDate())}`,
    minutes: tz.getHours() * 60 + tz.getMinutes(),
    dayOfWeek: tz.getDay(),
  };
}

/** UTC offset of New York at an instant, e.g. "-04:00" (EDT) or "-05:00" (EST). */
export function nyUtcOffset(instant: Date | number): string {
  const tz = new TZDate(typeof instant === "number" ? instant : instant.getTime(), NYSE_TZ);
  const offset = -tz.getTimezoneOffset(); // minutes east of UTC
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** Display label in ET, e.g. "Fri 2026-11-27 13:00 ET (EST)". */
export function formatEt(instant: Date | number): string {
  const { date, minutes, dayOfWeek: dow } = toNy(instant);
  const abbr = nyUtcOffset(instant) === "-04:00" ? "EDT" : "EST";
  return `${WEEKDAY_SHORT[dow]} ${date} ${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)} ET (${abbr})`;
}

/** Display label in UTC, e.g. "Fri 2026-11-27 18:00 UTC". */
export function formatUtc(instant: Date | number): string {
  const t = new Date(typeof instant === "number" ? instant : instant.getTime());
  return `${WEEKDAY_SHORT[t.getUTCDay()]} ${t.toISOString().slice(0, 10)} ${t.toISOString().slice(11, 16)} UTC`;
}

// ---------------------------------------------------------------------------
// Trading days and sessions
// ---------------------------------------------------------------------------

/** Holiday name if the date is a full-day NYSE closure, else `null`. */
export function holidayName(date: string): string | null {
  assertCovered(date);
  return HOLIDAY_BY_DATE.get(date) ?? null;
}

/** True when NYSE holds a regular or early-close session on that NY date. */
export function isTradingDay(date: string): boolean {
  assertCovered(date);
  const dow = dayOfWeek(date);
  if (dow === 0 || dow === 6) return false;
  return !HOLIDAY_BY_DATE.has(date);
}

export interface Session {
  date: string;
  open: Date;
  close: Date;
  earlyClose: boolean;
  /** Reason for the early close, if any. */
  earlyCloseName: string | null;
}

/** Regular-hours session of a trading day, or `null` if the market is closed that day. */
export function sessionFor(date: string): Session | null {
  if (!isTradingDay(date)) return null;
  const earlyName = EARLY_BY_DATE.get(date) ?? null;
  return {
    date,
    open: nyWallClockToUtc(date, REGULAR_OPEN),
    close: nyWallClockToUtc(date, earlyName ? EARLY_CLOSE : REGULAR_CLOSE),
    earlyClose: earlyName !== null,
    earlyCloseName: earlyName,
  };
}

/** Last trading day strictly before `date`. */
export function previousTradingDay(date: string): string {
  let d = addDays(date, -1);
  while (!isTradingDay(d)) d = addDays(d, -1);
  return d;
}

/** First trading day strictly after `date`. */
export function nextTradingDay(date: string): string {
  let d = addDays(date, 1);
  while (!isTradingDay(d)) d = addDays(d, 1);
  return d;
}

// ---------------------------------------------------------------------------
// Weekend windows
// ---------------------------------------------------------------------------

export interface MarketWeekend {
  /** Stable id: the Saturday's NY date. */
  id: string;
  saturday: string;
  sunday: string;
  /** NY date of the last session before the weekend (`t_close` day). */
  closeDate: string;
  /** NY date of the first session after the weekend (`t_open` day). */
  openDate: string;
  /** `t_close` as a UTC instant. */
  tClose: Date;
  /** `t_open` as a UTC instant. */
  tOpen: Date;
  /** `t_close` was a scheduled 13:00 ET early close. */
  earlyClose: boolean;
  /** A holiday made the weekend longer than Friday close → Monday open. */
  long: boolean;
  /** Weekday holidays inside the window (between `closeDate` and `openDate`). */
  holidays: CalendarDay[];
  /** Length of the closed window, in hours (DST-aware). */
  durationHours: number;
}

/** Saturday (NY date) of the weekend a date belongs to: Sat → itself, Sun → day before. */
function saturdayOf(date: string): string {
  const dow = dayOfWeek(date);
  if (dow === 6) return date;
  if (dow === 0) return addDays(date, -1);
  throw new TypeError(`${date} is not a Saturday or Sunday`);
}

/** Weekend window for a Saturday or Sunday (`YYYY-MM-DD`, NY date). */
export function weekendFor(date: string): MarketWeekend {
  const saturday = saturdayOf(date);
  const sunday = addDays(saturday, 1);
  const closeDate = previousTradingDay(saturday);
  const openDate = nextTradingDay(sunday);
  const closeSession = sessionFor(closeDate);
  const openSession = sessionFor(openDate);
  if (!closeSession || !openSession) {
    // Unreachable: previous/nextTradingDay only return trading days.
    throw new Error(`No session around weekend ${saturday}`);
  }

  const holidays: CalendarDay[] = [];
  for (let d = addDays(closeDate, 1); d < openDate; d = addDays(d, 1)) {
    const name = HOLIDAY_BY_DATE.get(d);
    if (name) holidays.push({ date: d, name });
  }

  const tClose = closeSession.close;
  const tOpen = openSession.open;
  return {
    id: saturday,
    saturday,
    sunday,
    closeDate,
    openDate,
    tClose,
    tOpen,
    earlyClose: closeSession.earlyClose,
    long: dayOfWeek(closeDate) !== 5 || dayOfWeek(openDate) !== 1,
    holidays,
    durationHours: (tOpen.getTime() - tClose.getTime()) / 3_600_000,
  };
}

/**
 * All weekends whose Saturday falls in `[from, to]` (NY dates, inclusive),
 * oldest first.
 */
export function weekendsBetween(from: string, to: string): MarketWeekend[] {
  parseDate(from);
  parseDate(to);
  const out: MarketWeekend[] = [];
  const dow = dayOfWeek(from);
  let saturday = addDays(from, (6 - dow + 7) % 7);
  while (saturday <= to) {
    out.push(weekendFor(saturday));
    saturday = addDays(saturday, 7);
  }
  return out;
}

/** Weekends whose `t_open` is at or before `now` (complete Friday → Monday windows), oldest first. */
export function completedWeekends(from: string, now: Date): MarketWeekend[] {
  const today = toNy(now).date;
  return weekendsBetween(from, today).filter((w) => w.tOpen.getTime() <= now.getTime());
}

// ---------------------------------------------------------------------------
// Observation points (P_obs)
// ---------------------------------------------------------------------------

export const OBSERVATION_POINTS = {
  sat12: { label: "Saturday 12:00 ET", day: "saturday", time: "12:00" },
  sun12: { label: "Sunday 12:00 ET", day: "sunday", time: "12:00" },
  sun19: { label: "Sunday 19:00 ET", day: "sunday", time: "19:00" },
} as const;

export type ObservationPoint = keyof typeof OBSERVATION_POINTS;

export const DEFAULT_OBSERVATION_POINT: ObservationPoint = "sun19";

/** UTC instant of the weekend observation time (`P_obs`), DST-aware. */
export function observationTime(weekend: MarketWeekend, point: ObservationPoint = DEFAULT_OBSERVATION_POINT): Date {
  const spec = OBSERVATION_POINTS[point];
  return nyWallClockToUtc(spec.day === "saturday" ? weekend.saturday : weekend.sunday, spec.time);
}

// ---------------------------------------------------------------------------
// Market status (Live mode)
// ---------------------------------------------------------------------------

export type MarketPhase =
  /** Regular session in progress. */
  | "open"
  /** Inside a weekend window (`t_close` ≤ now < `t_open`): the gap is live. */
  | "weekend"
  /** Weekday full-day holiday outside a weekend window (e.g. Thanksgiving Thursday). */
  | "holiday"
  /** Weekday before the open or after the close. */
  | "overnight";

export interface MarketStatus {
  phase: MarketPhase;
  /** The weekend window the instant is in (`phase === "weekend"`), else `null`. */
  weekend: MarketWeekend | null;
  /** Next weekend window that has not started yet. */
  nextWeekend: MarketWeekend;
  /** Next regular open strictly after `now` (or `null` while the market is open). */
  nextOpen: Date | null;
  /** Close of the session in progress (`phase === "open"`), else `null`. */
  sessionClose: Date | null;
  /** Holiday name when `phase === "holiday"`. */
  holiday: string | null;
}

/** NYSE status at an instant, for the Live overlay. */
export function marketStatus(now: Date): MarketStatus {
  const t = now.getTime();
  const { date, dayOfWeek: dow } = toNy(now);

  // Saturday of the weekend that is current or upcoming relative to `date`.
  const upcomingSaturday = dow === 0 ? addDays(date, -1) : addDays(date, (6 - dow + 7) % 7);
  const candidates = [weekendFor(addDays(upcomingSaturday, -7)), weekendFor(upcomingSaturday)];
  const current = candidates.find((w) => w.tClose.getTime() <= t && t < w.tOpen.getTime()) ?? null;
  const nextWeekend =
    [...candidates, weekendFor(addDays(upcomingSaturday, 7))].find((w) => w.tClose.getTime() > t) ??
    weekendFor(addDays(upcomingSaturday, 14));

  if (current) {
    return {
      phase: "weekend",
      weekend: current,
      nextWeekend,
      nextOpen: current.tOpen,
      sessionClose: null,
      holiday: null,
    };
  }

  const session = sessionFor(date);
  if (session && session.open.getTime() <= t && t < session.close.getTime()) {
    return { phase: "open", weekend: null, nextWeekend, nextOpen: null, sessionClose: session.close, holiday: null };
  }

  const nextOpen =
    session && t < session.open.getTime() ? session.open : (sessionFor(nextTradingDay(date))?.open ?? null);
  const holiday = HOLIDAY_BY_DATE.get(date) ?? null;
  return {
    phase: holiday ? "holiday" : "overnight",
    weekend: null,
    nextWeekend,
    nextOpen,
    sessionClose: null,
    holiday,
  };
}
