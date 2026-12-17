// Pure formatting helpers shared by UI components (server and client safe).
// All dates are rendered in UTC or America/New_York explicitly, so server and
// client output match and hydration is stable.

/** Below this sample size a statistic gets the "small sample" badge (docs/METHODOLOGY.md, section 8). */
export const SMALL_SAMPLE_N = 20;

export function isSmallSample(n: number): boolean {
  return n < SMALL_SAMPLE_N;
}

/**
 * Formats a fraction (0.0123) as a percentage ("1.2%").
 * `signed` adds "+" to positive values; uses a real minus sign for negatives.
 */
export function formatPct(
  fraction: number,
  opts: { digits?: number; signed?: boolean } = {},
): string {
  if (!Number.isFinite(fraction)) return "n/a";
  const digits = opts.digits ?? 1;
  const value = fraction * 100;
  const abs = Math.abs(value).toFixed(digits);
  // Avoid "-0.0%" when rounding a tiny negative number.
  const isZero = Number(abs) === 0;
  const sign = isZero ? "" : value < 0 ? "−" : opts.signed ? "+" : "";
  return `${sign}${abs}%`;
}

/** Formats a 95% confidence interval given as fractions: "[31.2–58.4%]". */
export function formatCi(ci: readonly [number, number], digits = 1): string {
  const [lo, hi] = ci;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return "[n/a]";
  return `[${(lo * 100).toFixed(digits)}–${(hi * 100).toFixed(digits)}%]`;
}

const UTC_DATETIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const UTC_DATE = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  year: "numeric",
  month: "short",
  day: "numeric",
});

function toDate(value: string | number | Date): Date | null {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "Dec 3, 2026, 14:05 UTC". Returns the input unchanged if it is not a valid date. */
export function formatUtcDateTime(value: string | number | Date): string {
  const d = toDate(value);
  return d ? `${UTC_DATETIME.format(d)} UTC` : String(value);
}

/** "Dec 3, 2026" (UTC calendar date). */
export function formatUtcDate(value: string | number | Date): string {
  const d = toDate(value);
  return d ? UTC_DATE.format(d) : String(value);
}

/** Shortens a hash or address for display: "3f2a9c…be41". */
export function shortHash(hash: string, head = 6, tail = 4): string {
  if (hash.length <= head + tail + 1) return hash;
  return `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}

const ET_DATETIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const ET_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const ET_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  month: "short",
  day: "numeric",
});

/** "Mon, Nov 23, 09:30 ET" (New York wall clock, DST aware). */
export function formatEtDateTime(value: string | number | Date): string {
  const d = toDate(value);
  return d ? `${ET_DATETIME.format(d)} ET` : String(value);
}

/** "09:30" (New York wall clock). */
export function formatEtTime(value: string | number | Date): string {
  const d = toDate(value);
  return d ? ET_TIME.format(d) : String(value);
}

/** "Mon, Nov 23" (New York date). */
export function formatEtDay(value: string | number | Date): string {
  const d = toDate(value);
  return d ? ET_DAY.format(d) : String(value);
}

/** "Nov 23, 2026, 14:30 UTC · Mon, Nov 23, 09:30 ET". */
export function formatUtcAndEt(value: string | number | Date): string {
  const d = toDate(value);
  return d ? `${formatUtcDateTime(d)} · ${formatEtDateTime(d)}` : String(value);
}

/** USD price: 2 decimals from $1, 6 below ("$240.00"). */
export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return "n/a";
  return `$${Math.abs(value) >= 1 ? value.toFixed(2) : value.toFixed(6)}`;
}

/** Compact USD amount ("$3.00M", "$300.50k", "$640"). */
export function formatUsdCompact(value: number): string {
  if (!Number.isFinite(value)) return "n/a";
  const abs = Math.abs(value);
  if (abs >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(value / 1e3).toFixed(2)}k`;
  return `$${value.toFixed(0)}`;
}

/** A raw input value as shown in a verification: integers as is, other numbers with up to 6 decimals. */
export function formatRawNumber(value: number): string {
  if (!Number.isFinite(value)) return "n/a";
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(6)));
}

/** "Nov 20–23, 2026" for a weekend from its Friday close date to its Monday open date (YYYY-MM-DD). */
export function formatWeekendRange(closeDate: string, openDate: string): string {
  const [cy, cm, cd] = closeDate.split("-").map(Number);
  const [oy, om, od] = openDate.split("-").map(Number);
  const month = (m: number) => ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1] ?? "?";
  if (cy === oy && cm === om) return `${month(cm)} ${cd}–${od}, ${oy}`;
  if (cy === oy) return `${month(cm)} ${cd} – ${month(om)} ${od}, ${oy}`;
  return `${month(cm)} ${cd}, ${cy} – ${month(om)} ${od}, ${oy}`;
}
