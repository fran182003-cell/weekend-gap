// View helpers of the Live overlay (A12b): turn a LiveResponse (lib/live/types.ts) into banner text and row cells.
// Pure and isomorphic. Every price and move comes from the response; the only thing computed here is the countdown
// from the response's own instants to the visitor's clock (client only, after mount).
import type { ApiReceipt } from "@/lib/api/types";
import type { LiveErrorCode, LiveResponse, LiveRow } from "@/lib/live/types";
import { etClock, figureCheck, type FigureCheck } from "@/lib/ui/desk";

/** "2d 05h 12m" or "05:12:09". */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const hh = String(h).padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return d > 0 ? `${d}d ${hh}h ${mm}m` : `${hh}:${mm}:${ss}`;
}

/** Instant (ms) of the next closed window, from the response (its `t_close`, else `as_of + seconds_to_next_window`). */
export function nextWindowAt(body: LiveResponse): number | null {
  const w = body.market.next_window;
  if (w) {
    const t = Date.parse(w.t_close);
    if (Number.isFinite(t)) return t;
  }
  if (body.market.seconds_to_next_window !== null) return Date.parse(body.as_of) + body.market.seconds_to_next_window * 1000;
  return null;
}

/** Instant (ms) of the next NYSE open while the market is closed. */
export function reopenAt(body: LiveResponse): number | null {
  const iso = body.market.window?.t_open ?? body.market.next_open;
  if (iso) {
    const t = Date.parse(iso);
    if (Number.isFinite(t)) return t;
  }
  if (body.market.seconds_to_open !== null) return Date.parse(body.as_of) + body.market.seconds_to_open * 1000;
  return null;
}

export interface ReplayBanner {
  /** Main sentence. */
  title: string;
  /** Countdown line (needs the visitor's clock; null before mount). */
  countdown: string | null;
  /** Secondary sentence (the API label when the title is ours). */
  detail: string | null;
  tone: "open" | "closed" | "off";
}

/**
 * Banner shown when `live.state` is `replay`. `now` is the visitor's clock in ms (null on the server and before mount,
 * so the server HTML never depends on the time).
 */
export function replayBanner(body: LiveResponse, now: number | null): ReplayBanner {
  const reason = body.live.reason;
  const next = nextWindowAt(body);
  const nextText = body.market.next_window && next !== null ? `Next window: ${etClock(next)}` : null;
  const inText = (t: number | null) => (now !== null && t !== null ? ` (in ${countdown(t - now)})` : "");

  if (reason === "market_open") {
    return {
      title: "Market open: the weekend gap is closed.",
      countdown: nextText ? `${nextText}${inText(next)}.` : null,
      detail: "Showing the recorded Replay below.",
      tone: "open",
    };
  }
  if (reason === "market_overnight") {
    return {
      title: "NYSE closed overnight between two sessions: no weekend gap now.",
      countdown: nextText ? `${nextText}${inText(next)}.` : null,
      detail: "Showing the recorded Replay below.",
      tone: "open",
    };
  }
  // No live data (snapshot mode, no key, rejected key, no pool list, outside the calendar): the API's sentence, plus
  // where the market stands so the visitor knows whether a gap is open right now.
  let line: string | null = null;
  if (body.market.closed && body.market.window) {
    const open = reopenAt(body);
    line = open !== null ? `NYSE closed now: the weekend gap is open until ${etClock(open)}${inText(open)}.` : null;
  } else if (nextText) {
    line = `${nextText}${inText(next)}.`;
  }
  return { title: body.live.label, countdown: line, detail: null, tone: body.market.closed ? "closed" : "off" };
}

const ERROR_TEXT: Record<LiveErrorCode, string> = {
  rate_limited: "rate limited by the API",
  upstream_error: "the API answered with an error",
  network_error: "network error",
  auth_failed: "API key rejected",
  no_key: "no API key",
  client_error: "pool not found by the API",
  invalid_body: "unexpected response",
  not_available: "not available",
  internal_error: "internal error",
};

export function liveErrorText(code: LiveErrorCode | null): string {
  return code ? ERROR_TEXT[code] : "unavailable";
}

export interface LiveRowView {
  ticker: string;
  status: LiveRow["status"];
  cFri: number | null;
  cFriAt: string | null;
  last: number | null;
  /** "5 min ago", "in progress". */
  lastAge: string | null;
  lastAt: string | null;
  stale: boolean;
  mNow: number | null;
  mNowCheck: FigureCheck | null;
  m: number | null;
  mCheck: FigureCheck | null;
  /** What to show instead of m when it is not available yet. */
  mNote: string | null;
  pool: string | null;
  fallback: boolean;
  /** Plain-language warnings and exclusions. */
  notes: string[];
  receiptCount: number;
}

function ageText(min: number, inProgress: boolean): string {
  if (inProgress) return "candle in progress";
  if (min < 60) return `${Math.round(min)} min ago`;
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h} h ${m} min ago` : `${h} h ago`;
}

export function liveRowView(row: LiveRow, receipts: readonly ApiReceipt[], observationLabel: string | null): LiveRowView {
  const notes: string[] = [];
  if (row.status === "no_trades") notes.push("No trade on any pool since the close.");
  if (row.status === "error") notes.push(`Price unavailable: ${liveErrorText(row.error)}.`);
  if (row.warnings.includes("stale_price")) notes.push("Price is old: last trade more than 60 min ago.");
  if (row.warnings.includes("pool_unavailable")) {
    const failed = row.candidates.filter((c) => c.error).map((c) => liveErrorText(c.error));
    notes.push(`A pool could not be read (${[...new Set(failed)].join(", ") || "unavailable"}): the volume ranking may be incomplete.`);
  }
  for (const label of row.exclusion_labels) notes.push(`Not usable for statistics: ${label}.`);

  let mNote: string | null = null;
  if (row.m === null) {
    if (row.p_obs === null) mNote = "n/a (holiday window)";
    else if (row.p_obs.status === "pending") mNote = observationLabel ? `after ${observationLabel}` : "pending";
    else mNote = "n/a";
  }

  return {
    ticker: row.ticker,
    status: row.status,
    cFri: row.c_fri?.status === "ok" ? row.c_fri.price : null,
    cFriAt: row.c_fri?.last_trade_at ?? row.c_fri?.ref_at ?? null,
    last: row.last?.price ?? null,
    lastAge: row.last ? ageText(row.last.age_min, row.last.in_progress) : null,
    lastAt: row.last?.candle_start ?? null,
    stale: row.last?.stale ?? false,
    mNow: row.m_now,
    mNowCheck: figureCheck(row.verify.m_now, receipts),
    m: row.m,
    mCheck: figureCheck(row.verify.m, receipts),
    mNote,
    pool: row.pool ? (row.pool.name ?? `${row.pool.address.slice(0, 6)}…`) : null,
    fallback: row.pool?.fallback ?? false,
    notes,
    receiptCount: row.receipt_ids.length,
  };
}
