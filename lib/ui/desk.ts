// View models of the Desk / Replay page (A8): turns API responses (lib/api/types.ts) into the small, plain props the
// components need. Pure and isomorphic: no I/O, no figures written by hand. Every number shown on the Desk comes from
// a BoardResponse or TickerResponse; this module only selects and reshapes it.
import type { ReceiptView } from "@/components/ReceiptPopover";
import type { ApiReceipt, BoardResponse, ObservationInfo, StatsBlock, WeekendInfo, WeekendRow } from "@/lib/api/types";
import { nyWallClockToUtc } from "@/lib/gap/calendar";
import { rowCostSummary, type RowCostSummary } from "@/lib/ui/cost";
import { figureCheck, type FigureCheck } from "@/lib/ui/figure-check";
import { CANDLE_SECONDS, lastTradedCandle, normalizeCandles, type Candle } from "@/lib/gap/points";

// ---------------------------------------------------------------------------------------------------------------
// Receipts and verification
// ---------------------------------------------------------------------------------------------------------------

/** Receipts referenced by id, resolved against the response's `receipts[]` and trimmed to what the popover shows. */
export function receiptViews(ids: readonly string[], receipts: readonly ApiReceipt[]): ReceiptView[] {
  const byId = new Map(receipts.map((r) => [r.id, r]));
  const out: ReceiptView[] = [];
  for (const id of new Set(ids)) {
    const r = byId.get(id);
    if (!r) continue;
    out.push({
      endpoint: r.endpoint,
      params: r.params,
      fetched_at: r.fetched_at,
      sha256: r.sha256,
      ...(r.origin ? { origin: r.origin } : {}),
      ...(r.slot !== undefined && r.slot !== null ? { slot: r.slot } : {}),
    });
  }
  return out;
}

export { figureCheck, type FigureCheck };

// ---------------------------------------------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------------------------------------------

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function parts(date: string): { y: number; m: number; d: number; dow: number } {
  const [y, m, d] = date.split("-").map(Number);
  return { y, m, d, dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

/** "Fri Nov 20 → Mon Nov 23, 2026" from NY calendar dates. */
export function weekendLabel(w: { close_date: string; open_date: string }): string {
  const a = parts(w.close_date);
  const b = parts(w.open_date);
  const left = `${WEEKDAY[a.dow]} ${MONTH[a.m - 1]} ${a.d}${a.y !== b.y ? `, ${a.y}` : ""}`;
  return `${left} → ${WEEKDAY[b.dow]} ${MONTH[b.m - 1]} ${b.d}, ${b.y}`;
}

/** Short label for the banner: "Nov 20–23, 2026" (or "Dec 31, 2026 – Jan 4, 2027"). */
export function weekendShortLabel(w: { close_date: string; open_date: string }): string {
  const a = parts(w.close_date);
  const b = parts(w.open_date);
  if (a.y !== b.y) return `${MONTH[a.m - 1]} ${a.d}, ${a.y} – ${MONTH[b.m - 1]} ${b.d}, ${b.y}`;
  if (a.m !== b.m) return `${MONTH[a.m - 1]} ${a.d} – ${MONTH[b.m - 1]} ${b.d}, ${b.y}`;
  return `${MONTH[a.m - 1]} ${a.d}–${b.d}, ${b.y}`;
}

// Intl (not TZDate) so labels are stable in server components, client components and prerendering alike.
const ET_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "Mon 09:30 ET" for an instant. */
export function etClock(iso: string | number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = Object.fromEntries(ET_PARTS.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.hour}:${p.minute} ET`;
}

/** "$2.22M", "$218,965" style. */
export function formatUsd(value: number | null, opts: { compact?: boolean } = {}): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  if (opts.compact && Math.abs(value) >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (opts.compact && Math.abs(value) >= 10_000) return `$${(value / 1_000).toFixed(0)}k`;
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

/** Prices: 2 decimals from $1 (same rule as the verification text). */
export function formatPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return `$${Math.abs(value) >= 1 ? value.toFixed(2) : value.toFixed(6)}`;
}

/** "0 min", "35 min", "2 h 10 min". */
export function formatAge(min: number | null): string {
  if (min === null || !Number.isFinite(min)) return "n/a";
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h} h ${m} min` : `${h} h`;
}

// ---------------------------------------------------------------------------------------------------------------
// Desk table rows
// ---------------------------------------------------------------------------------------------------------------

export interface DeskRow {
  ticker: string;
  underlying: string;
  usable: boolean;
  exclusionLabels: string[];
  pool: { name: string | null; dex: string | null; address: string; fallback: boolean } | null;
  reserveUsdToday: number | null;
  cFri: number | null;
  cFriAt: string | null;
  pObs: number | null;
  pObsAt: string | null;
  /** Age of the last trade behind P_obs (minutes). */
  pObsAgeMin: number | null;
  oMon: number | null;
  m: number | null;
  g: number | null;
  r: number | null;
  checks: { m: FigureCheck | null; g: FigureCheck | null; r: FigureCheck | null };
  extremeEvent: { badge: string; label: string; sourceTitle: string; sourceUrl: string } | null;
  coverageNote: string | null;
  /** Observed trading cost per size tier next to r (B2); null without recorded trades. */
  cost: RowCostSummary | null;
}

export function deskRow(row: WeekendRow, receipts: readonly ApiReceipt[]): DeskRow {
  const p = row.points;
  const src = row.extreme_event?.sources[0];
  return {
    ticker: row.ticker,
    underlying: row.underlying,
    usable: row.status === "usable",
    exclusionLabels: row.exclusion_labels,
    pool: row.pool ? { name: row.pool.name, dex: row.pool.dex, address: row.pool.address, fallback: row.pool.fallback } : null,
    reserveUsdToday: row.pool?.reserve_usd_today ?? null,
    cFri: p?.c_fri.price ?? null,
    cFriAt: p?.c_fri.last_trade_at ?? null,
    pObs: p?.p_obs.price ?? null,
    pObsAt: p?.p_obs.last_trade_at ?? null,
    pObsAgeMin: p?.p_obs.age_min ?? null,
    oMon: p?.o_mon.price ?? null,
    m: row.metrics.m,
    g: row.metrics.g,
    r: row.metrics.r,
    checks: {
      m: figureCheck(row.verify.m, receipts),
      g: figureCheck(row.verify.g, receipts),
      r: figureCheck(row.verify.r, receipts),
    },
    extremeEvent:
      row.extreme_event && src
        ? { badge: row.extreme_event.badge, label: row.extreme_event.label, sourceTitle: src.title, sourceUrl: src.url }
        : null,
    coverageNote: row.coverage_note,
    cost: rowCostSummary(row, receipts),
  };
}

/** One pooled statistic with and without extreme events, for the line under the table. */
export interface PooledStat {
  label: string;
  all: { k: number; n: number; p: number; ci: [number, number]; excluded: number; excludedReason: string; check: FigureCheck | null } | null;
  withoutExtreme: { k: number; n: number; p: number; ci: [number, number]; check: FigureCheck | null } | null;
}

export function mondayAboveWeekendStat(stats: StatsBlock, receipts: readonly ApiReceipt[]): PooledStat {
  const a = stats.default.all.mondayAboveWeekend;
  const w = stats.default.withoutExtreme.mondayAboveWeekend;
  return {
    label: "Monday open above the weekend price",
    all: a
      ? {
          k: a.k,
          n: a.n,
          p: a.p,
          ci: [a.lo, a.hi],
          excluded: stats.default.all.nExcluded,
          excludedReason: Object.entries(stats.default.all.excludedByReason)
            .map(([reason, count]) => `${reason.replace(/_/g, " ")}: ${count}`)
            .join(", "),
          check: figureCheck(stats.verify["default.all.mondayAboveWeekend"], receipts),
        }
      : null,
    withoutExtreme: w
      ? { k: w.k, n: w.n, p: w.p, ci: [w.lo, w.hi], check: figureCheck(stats.verify["default.withoutExtreme.mondayAboveWeekend"], receipts) }
      : null,
  };
}

export interface DeskView {
  weekendId: string;
  weekendLabel: string;
  weekendShort: string;
  weekend: WeekendInfo;
  observation: ObservationInfo;
  snapshotDate: string | null;
  isDefaultWeekend: boolean;
  weekends: { id: string; label: string; long: boolean }[];
  rows: DeskRow[];
  pooled: PooledStat;
}

export function deskView(board: BoardResponse): DeskView {
  return {
    weekendId: board.weekend.id,
    weekendLabel: weekendLabel(board.weekend),
    weekendShort: weekendShortLabel(board.weekend),
    weekend: board.weekend,
    observation: board.observation,
    snapshotDate: board.snapshot_date,
    isDefaultWeekend: board.weekend.id === board.default_weekend,
    weekends: board.weekends.map((w) => ({ id: w.id, label: weekendLabel(w), long: w.long })),
    rows: board.rows.map((r) => deskRow(r, board.receipts)),
    pooled: mondayAboveWeekendStat(board.stats.aggregate, board.receipts),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Hour-by-hour path of one weekend (the NVDAx case on the front page)
// ---------------------------------------------------------------------------------------------------------------

export interface PathSpec {
  id: string;
  /** NY date (YYYY-MM-DD) and wall-clock time of the reference candle start. */
  date: string;
  time: string;
  label: string;
  /** Short caption under the label. */
  note?: string;
  /**
   * "last-traded": close of the last traded candle starting at or before the reference (the rule used for C_fri,
   * P_obs and O_mon). "candle": the reference candle itself (open, close, high, low, volume), e.g. one news candle.
   */
  kind: "last-traded" | "candle";
}

export interface PathPoint {
  id: string;
  label: string;
  note: string | null;
  kind: PathSpec["kind"];
  /** Reference candle start, ISO. */
  ref_at: string;
  /** Start of the candle the price was read from, ISO. */
  candle_at: string | null;
  age_min: number | null;
  price: number | null;
  /** price / C_fri − 1. */
  vs_c_fri: number | null;
  /** For kind "candle": the candle's own open, high, low and volume. */
  candle: { open: number; high: number; low: number; close: number; volume_usd: number } | null;
}

/**
 * Reads each spec from 5-minute candles. `cFri` is the Friday close from the API row (the base of every move).
 * Returns `price: null` (never a guess) when no traded candle exists at or before the reference.
 */
export function pathPoints(candles: readonly Candle[], specs: readonly PathSpec[], cFri: number | null): PathPoint[] {
  const sorted = normalizeCandles(candles);
  return specs.map((s) => {
    const ref = Math.floor(nyWallClockToUtc(s.date, s.time).getTime() / 1000);
    const vs = (p: number | null) => (p !== null && cFri !== null && cFri > 0 ? p / cFri - 1 : null);
    if (s.kind === "candle") {
      const c = sorted.find((x) => x[0] === ref && x[5] > 0) ?? null;
      return {
        id: s.id,
        label: s.label,
        note: s.note ?? null,
        kind: s.kind,
        ref_at: new Date(ref * 1000).toISOString(),
        candle_at: c ? new Date(c[0] * 1000).toISOString() : null,
        age_min: c ? 0 : null,
        price: c ? c[4] : null,
        vs_c_fri: vs(c ? c[4] : null),
        candle: c ? { open: c[1], high: c[2], low: c[3], close: c[4], volume_usd: c[5] } : null,
      };
    }
    const c = lastTradedCandle(sorted, ref);
    return {
      id: s.id,
      label: s.label,
      note: s.note ?? null,
      kind: s.kind,
      ref_at: new Date(ref * 1000).toISOString(),
      candle_at: c ? new Date(c[0] * 1000).toISOString() : null,
      age_min: c ? (ref - c[0]) / 60 : null,
      price: c ? c[4] : null,
      vs_c_fri: vs(c ? c[4] : null),
      candle: null,
    };
  });
}

/** Largest-volume traded candle with start in [from, until) (unix s), or null. */
export function maxVolumeCandle(candles: readonly Candle[], from: number, until: number): Candle | null {
  let best: Candle | null = null;
  for (const c of normalizeCandles(candles)) {
    if (c[0] < from || c[0] >= until || c[5] <= 0) continue;
    if (!best || c[5] > best[5]) best = c;
  }
  return best;
}

/** Low / high of the traded candles with start in [from, until) (unix s), or null. */
export function rangeBetween(candles: readonly Candle[], from: number, until: number): { low: number; high: number } | null {
  let low = Infinity;
  let high = -Infinity;
  for (const c of normalizeCandles(candles)) {
    if (c[0] < from || c[0] >= until || c[5] <= 0) continue;
    low = Math.min(low, c[3]);
    high = Math.max(high, c[2]);
  }
  return Number.isFinite(low) ? { low, high } : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Sparkline (server-rendered SVG, no chart library on the front page)
// ---------------------------------------------------------------------------------------------------------------

export interface Sparkline {
  /** SVG path in a 0..width × 0..height box (y grows down). */
  d: string;
  width: number;
  height: number;
  /** y of the C_fri baseline. */
  baseY: number;
  /** Min and max of the plotted move vs C_fri. */
  minVs: number;
  maxVs: number;
  /** x of an instant (unix s), clamped. */
  x: (sec: number) => number;
  /** y of a price. */
  y: (price: number) => number;
  from: number;
  until: number;
}

/**
 * Step line of the close of each traded candle (carried forward across empty candles), from `from` to `until`
 * (unix s), scaled around the C_fri baseline.
 */
export function sparkline(candles: readonly Candle[], from: number, until: number, cFri: number, width = 1000, height = 200): Sparkline | null {
  const pts = normalizeCandles(candles).filter((c) => c[0] >= from && c[0] < until && c[5] > 0);
  if (pts.length < 2 || !(cFri > 0)) return null;
  const vs = pts.map((c) => c[4] / cFri - 1);
  const minVs = Math.min(0, ...vs);
  const maxVs = Math.max(0, ...vs);
  const span = maxVs - minVs || 1;
  const pad = 8;
  const x = (sec: number) => Math.max(0, Math.min(width, ((sec - from) / (until - from)) * width));
  const y = (price: number) => pad + (1 - (price / cFri - 1 - minVs) / span) * (height - 2 * pad);
  let d = "";
  pts.forEach((c, i) => {
    const px = x(c[0] + CANDLE_SECONDS).toFixed(1);
    const py = y(c[4]).toFixed(1);
    if (i === 0) d += `M${x(c[0]).toFixed(1)},${py}H${px}`;
    else d += `V${py}H${px}`;
  });
  return { d, width, height, baseY: y(cFri), minVs, maxVs, x, y, from, until };
}
