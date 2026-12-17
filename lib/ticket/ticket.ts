// Weekend ticket (task B2). Pure and isomorphic: no I/O, no clock, no randomness. The same input always gives the same
// canonical ticket, so C2 can hash it and sign the hash in devnet.
//
// A ticket is a paper trade placed on one recorded weekend: ticker, side, size in USD.
//   buy_weekend   buy at the weekend price P_obs (the token trades at a discount to the Friday close), sell at the Monday open
//   sell_weekend  sell at P_obs (the token trades at a premium), buy the same units back at the Monday open
// It holds only what was known when the ticket is placed (Friday close, P_obs, observed costs, other weekends). The
// Monday open of the ticket's own weekend never enters it: `settleTicket` adds that afterwards.
//
// Costs are the observed one-way costs of `trades/range` (lib/gap/cost.ts). A size with too few trades has no cost and
// no net result (`null`, "not_enough_trades"): nothing is estimated from other sizes.
import { SIZE_BUCKETS, bucketFor, bucketLabel, executableMove, netResult, type SizeBucketId, type TicketSide } from "../gap/cost";
import type { CostSummary } from "../gap/cost";
import { quantile, SMALL_SAMPLE_N } from "../gap/stats";
import type { WeekendRow } from "../api/types";

export const TICKET_SCHEMA = "weekend-gap.ticket/1" as const;

export const SIDE_LABEL: Record<TicketSide, string> = {
  buy_weekend: "Buy the weekend discount",
  sell_weekend: "Sell the weekend premium",
};

/** A median cost rests on at least this many weekends (the same rule as the API's net result). */
export const MIN_WEEKENDS_FOR_TYPICAL = 3;

/** Largest ticket accepted (USD). */
export const MAX_TICKET_USD = 1e9;

export const TICKET_LIMITS: readonly string[] = [
  "Paper ticket: nothing is traded and no order is sent.",
  "Historical results of other recorded weekends, not a forecast; the next weekend can end outside every recorded one.",
  "Costs are observed one-way costs of past trades of a similar size in the measured pool (the pool fee and the price impact are inside them). A larger or thinner trade can cost more.",
  "A size with too few trades has no cost: it is shown as 'not enough trades', never estimated.",
];

// ---------------------------------------------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------------------------------------------

/** One-way cost of one size bucket on one weekend, with where it comes from. */
export interface TicketLeg {
  cost: number | null;
  source: "this_weekend" | "ticker_median" | null;
  /** Weekends behind a ticker median. */
  weekends: number | null;
  /** Buys + sells behind a figure of this weekend's own window. */
  trades: number | null;
}

const NO_LEG: TicketLeg = { cost: null, source: null, weekends: null, trades: null };

/** What a ticket needs of one recorded weekend (no candles, no receipts). */
export interface TicketWeekend {
  id: string;
  usable: boolean;
  extreme: boolean;
  cFri: number | null;
  pObs: number | null;
  oMon: number | null;
  m: number | null;
  r: number | null;
  /** In SIZE_BUCKETS order. */
  entry: TicketLeg[];
  exit: TicketLeg[];
  /** Largest trade the pool took in the weekend window (USD). */
  maxTradeUsd: number | null;
}

/** Trimmed weekend rows of a ticker response (`WeekendRow[]`) for the ticket. */
export function ticketWeekends(rows: readonly WeekendRow[]): TicketWeekend[] {
  return rows.map((row) => {
    const cost = row.cost;
    const leg = (kind: "entry" | "exit", i: number): TicketLeg => {
      const n = cost?.net[i];
      if (!n) return NO_LEG;
      const own = kind === "entry" ? cost.weekend?.buckets[i] : cost.monday_open?.buckets[i];
      const source = kind === "entry" ? n.entry_source : n.exit_source;
      return {
        cost: kind === "entry" ? n.entry_cost : n.exit_cost,
        source,
        weekends: kind === "entry" ? n.entry_weekends : n.exit_weekends,
        trades: source === "this_weekend" && own ? own.n_buys + own.n_sells : null,
      };
    };
    return {
      id: row.weekend_id,
      usable: row.status === "usable",
      extreme: row.extreme_event !== null,
      cFri: row.points?.c_fri.price ?? null,
      pObs: row.points?.p_obs.price ?? null,
      oMon: row.points?.o_mon.price ?? null,
      m: row.metrics.m,
      r: row.metrics.r,
      entry: SIZE_BUCKETS.map((_, i) => leg("entry", i)),
      exit: SIZE_BUCKETS.map((_, i) => leg("exit", i)),
      maxTradeUsd: cost?.weekend?.max_trade_usd ?? null,
    };
  });
}

/** Typical (median over weekends) cost per size bucket, for both windows. */
export interface TypicalCosts {
  weekend: readonly CostSummary[];
  monday_open: readonly CostSummary[];
}

export interface TicketInput {
  ticker: string;
  side: TicketSide;
  sizeUsd: number;
  /** Every recorded weekend of the ticker (any order). */
  weekends: readonly TicketWeekend[];
  /** The weekend the ticket is placed on, or null (no weekend chosen: only history and typical costs). */
  weekendId: string | null;
  typical: TypicalCosts | null;
  /** Observation id (costs are measured around Sunday 19:00 ET only). */
  observation: string;
  snapshotDate: string | null;
}

// ---------------------------------------------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------------------------------------------

export type LegStatus = "ok" | "below_resolution" | "not_enough_trades";

export interface LegView {
  window: "weekend" | "monday_open";
  status: LegStatus;
  /** Fraction (0.001 = 0.1 %); 0 when below resolution; null without enough trades. */
  cost: number | null;
  source: "this_weekend" | "ticker_median" | null;
  /** Weekends behind a ticker median / buys + sells behind this weekend's window. */
  n_weekends: number | null;
  n_trades: number | null;
  /** Median over weekends for this size and window, for context (null when fewer than MIN_WEEKENDS_FOR_TYPICAL). */
  typical_cost: number | null;
  typical_n: number;
  typical_insufficient: number;
}

export interface Band {
  id: string;
  label: string;
  /** |m| in [min, max). */
  min: number;
  max: number | null;
  /** True for the band of the ticket weekend's own |m| (when its sign fits the side). */
  current: boolean;
  /** Weekends in the band (usable, sign of m fits the side). */
  n: number;
  weekend_ids: string[];
  /** Weekends where the gross result was above 0. */
  n_positive: number;
  median_gross: number | null;
  worst_gross: { weekend_id: string; value: number } | null;
  /** Weekends of the band with a net result (observed cost for the size), and its median. */
  n_net: number;
  median_net: number | null;
  small_sample: boolean;
}

export interface HistoryRow {
  weekend_id: string;
  m: number;
  gross: number;
  net: number | null;
  extreme: boolean;
}

export interface RiskView {
  /** Other usable weekends with a result for this side. */
  n: number;
  n_net: number;
  n_losing: number;
  p5_gross: number | null;
  p5_net: number | null;
  p5_gross_usd: number | null;
  p5_net_usd: number | null;
  worst: { weekend_id: string; gross: number; net: number | null; gross_usd: number; net_usd: number | null } | null;
  small_sample: boolean;
}

export interface Ticket {
  schema: typeof TICKET_SCHEMA;
  ticker: string;
  side: TicketSide;
  side_label: string;
  size_usd: number;
  bucket: SizeBucketId | null;
  bucket_label: string;
  observation: string;
  weekend_id: string | null;
  snapshot_date: string | null;
  /** What the weekend showed at P_obs (no Monday data). Null without a weekend. */
  weekend: { c_fri: number | null; p_obs: number | null; m: number | null; executable_move: number | null; m_side_fits: boolean } | null;
  cost: {
    entry: LegView;
    exit: LegView;
    /** Sum of the one-way costs, null if either is missing. */
    round_trip: number | null;
    /** Size over the largest trade the pool took in the weekend window (>1: bigger than anything observed then). */
    size_vs_largest_trade: number | null;
    largest_trade_usd: number | null;
  };
  history: { excludes_weekend_id: string | null; sign: "m<0" | "m>0"; n: number; bands: Band[]; rows: HistoryRow[] };
  risk: RiskView;
  limits: readonly string[];
}

export interface Settlement {
  weekend_id: string;
  o_mon: number | null;
  /** r for the side, as a fraction of size_usd: buy → O_mon / P_obs − 1; sell → −(O_mon / P_obs − 1) (the same units bought back at the Monday open). */
  gross: number | null;
  gross_usd: number | null;
  net: number | null;
  net_usd: number | null;
  /** One-way costs paid at entry (the ticket's) and at exit (this weekend's Monday window, else the typical). */
  entry_cost: number | null;
  exit: LegView;
  status: "settled" | "no_monday_open" | "not_enough_trades";
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

/** |m| bands of the history table (fractions). */
export const M_BANDS: readonly { id: string; label: string; min: number; max: number | null }[] = [
  { id: "lt0.5", label: "< 0.5 %", min: 0, max: 0.005 },
  { id: "0.5-1.5", label: "0.5–1.5 %", min: 0.005, max: 0.015 },
  { id: "1.5-3", label: "1.5–3 %", min: 0.015, max: 0.03 },
  { id: "ge3", label: "≥ 3 %", min: 0.03, max: null },
];

/** Parses a size typed by the user ("$2,500", "500.5"); null if not a positive amount within MAX_TICKET_USD. */
export function parseTicketSize(input: string): number | null {
  const cleaned = input.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const v = Number(cleaned);
  return Number.isFinite(v) && v > 0 && v <= MAX_TICKET_USD ? v : null;
}

/** Result of the weekend round trip before costs as a fraction of size_usd (units worth size_usd at P_obs; sell: sold at P_obs, the same units bought back at O_mon). Null if r is missing or ≤ −100 %. */
export function sideGross(r: number | null, side: TicketSide): number | null {
  if (r === null || !Number.isFinite(r) || r <= -1) return null;
  return side === "buy_weekend" ? r : -r;
}

function legView(window: LegView["window"], leg: TicketLeg, typical: CostSummary | undefined): LegView {
  const cost = leg.cost;
  const typicalOk = typical && typical.median_cost !== null && typical.n >= MIN_WEEKENDS_FOR_TYPICAL;
  return {
    window,
    status: cost === null ? "not_enough_trades" : cost === 0 ? "below_resolution" : "ok",
    cost,
    source: cost === null ? null : leg.source,
    n_weekends: cost === null ? null : leg.weekends,
    n_trades: cost === null ? null : leg.trades,
    typical_cost: typicalOk ? typical.median_cost : null,
    typical_n: typical?.n ?? 0,
    typical_insufficient: typical?.insufficient ?? 0,
  };
}

/** The ticket's entry cost: this weekend's own, else the typical one; null without enough trades. */
function entryLeg(w: TicketWeekend | undefined, i: number, typical: CostSummary | undefined): TicketLeg {
  const own = w?.entry[i];
  if (own && own.cost !== null) return own;
  if (typical && typical.median_cost !== null && typical.n >= MIN_WEEKENDS_FOR_TYPICAL) {
    return { cost: typical.median_cost, source: "ticker_median", weekends: typical.n, trades: null };
  }
  return NO_LEG;
}

/** At placement the Monday-open cost is not known yet: only the typical one can be shown. */
function exitLegTypical(typical: CostSummary | undefined): TicketLeg {
  if (typical && typical.median_cost !== null && typical.n >= MIN_WEEKENDS_FOR_TYPICAL) {
    return { cost: typical.median_cost, source: "ticker_median", weekends: typical.n, trades: null };
  }
  return NO_LEG;
}

const median = (xs: readonly number[]) => quantile(xs, 0.5);

// ---------------------------------------------------------------------------------------------------------------
// The ticket
// ---------------------------------------------------------------------------------------------------------------

export function buildTicket(input: TicketInput): Ticket {
  const { side, sizeUsd } = input;
  const bucket = bucketFor(sizeUsd);
  const bi = bucket ? SIZE_BUCKETS.findIndex((b) => b.id === bucket) : -1;
  const own = input.weekendId ? input.weekends.find((w) => w.id === input.weekendId) : undefined;
  const typEntry = bi >= 0 ? input.typical?.weekend[bi] : undefined;
  const typExit = bi >= 0 ? input.typical?.monday_open[bi] : undefined;

  const entryL = bi >= 0 ? entryLeg(own, bi, typEntry) : NO_LEG;
  const exitL = bi >= 0 ? exitLegTypical(typExit) : NO_LEG;
  const entry = legView("weekend", entryL, typEntry);
  const exit = legView("monday_open", exitL, typExit);

  const sign = side === "buy_weekend" ? "m<0" : "m>0";
  const fits = (m: number | null) => m !== null && (side === "buy_weekend" ? m < 0 : m > 0);

  // History: every other usable weekend whose m has the sign the side trades against.
  const others = input.weekends.filter((w) => w.usable && w.id !== input.weekendId);
  const rows: HistoryRow[] = [];
  const all: { id: string; gross: number; net: number | null }[] = [];
  for (const w of others) {
    const gross = sideGross(w.r, side);
    if (gross === null) continue;
    const net = bi >= 0 ? netResult(w.r, side, w.entry[bi]?.cost ?? null, w.exit[bi]?.cost ?? null) : null;
    all.push({ id: w.id, gross, net });
    if (fits(w.m) && w.m !== null) rows.push({ weekend_id: w.id, m: w.m, gross, net, extreme: w.extreme });
  }
  rows.sort((a, b) => (a.weekend_id < b.weekend_id ? -1 : 1));

  const ownM = own?.m ?? null;
  const currentBand = ownM !== null && fits(ownM) ? M_BANDS.find((b) => Math.abs(ownM) >= b.min && (b.max === null || Math.abs(ownM) < b.max))?.id : undefined;
  const bands: Band[] = M_BANDS.map((b) => {
    const inBand = rows.filter((x) => Math.abs(x.m) >= b.min && (b.max === null || Math.abs(x.m) < b.max));
    const nets = inBand.map((x) => x.net).filter((x): x is number => x !== null);
    const worst = inBand.reduce<HistoryRow | null>((acc, x) => (acc === null || x.gross < acc.gross ? x : acc), null);
    return {
      id: b.id,
      label: b.label,
      min: b.min,
      max: b.max,
      current: b.id === currentBand,
      n: inBand.length,
      weekend_ids: inBand.map((x) => x.weekend_id),
      n_positive: inBand.filter((x) => x.gross > 0).length,
      median_gross: median(inBand.map((x) => x.gross)),
      worst_gross: worst ? { weekend_id: worst.weekend_id, value: worst.gross } : null,
      n_net: nets.length,
      median_net: median(nets),
      small_sample: inBand.length < SMALL_SAMPLE_N,
    };
  });

  // Risk in USD over every other usable weekend (not only the band): P5 and the worst weekend with its date.
  const nets = all.map((x) => x.net).filter((x): x is number => x !== null);
  const p5g = quantile(all.map((x) => x.gross), 0.05);
  const p5n = quantile(nets, 0.05);
  const worst = all.reduce<(typeof all)[number] | null>((acc, x) => (acc === null || x.gross < acc.gross ? x : acc), null);
  const risk: RiskView = {
    n: all.length,
    n_net: nets.length,
    n_losing: all.filter((x) => x.gross < 0).length,
    p5_gross: p5g,
    p5_net: p5n,
    p5_gross_usd: p5g === null ? null : sizeUsd * p5g,
    p5_net_usd: p5n === null ? null : sizeUsd * p5n,
    worst: worst
      ? {
          weekend_id: worst.id,
          gross: worst.gross,
          net: worst.net,
          gross_usd: sizeUsd * worst.gross,
          net_usd: worst.net === null ? null : sizeUsd * worst.net,
        }
      : null,
    small_sample: all.length < SMALL_SAMPLE_N,
  };

  const largest = own?.maxTradeUsd ?? null;
  return {
    schema: TICKET_SCHEMA,
    ticker: input.ticker,
    side,
    side_label: SIDE_LABEL[side],
    size_usd: sizeUsd,
    bucket,
    bucket_label: bucket ? bucketLabel(bucket) : "no size",
    observation: input.observation,
    weekend_id: input.weekendId,
    snapshot_date: input.snapshotDate,
    weekend: own
      ? {
          c_fri: own.cFri,
          p_obs: own.pObs,
          m: own.m,
          // The entry cost is a one-way cost; `executableMove` applies it to m (buying pays more, selling gets less).
          executable_move: executableMove(own.m, side, entryL.cost),
          m_side_fits: fits(own.m),
        }
      : null,
    cost: {
      entry,
      exit,
      round_trip: entryL.cost !== null && exitL.cost !== null ? entryL.cost + exitL.cost : null,
      size_vs_largest_trade: largest !== null && largest > 0 ? sizeUsd / largest : null,
      largest_trade_usd: largest,
    },
    history: { excludes_weekend_id: input.weekendId, sign, n: rows.length, bands, rows },
    risk,
    limits: TICKET_LIMITS,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Settlement (Reveal Monday)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Settles the ticket with its own weekend: gross and net result and USD, with the entry cost fixed by the ticket and
 * the exit cost of that weekend's Monday-open window (else the ticker median; else no net result).
 */
export function settleTicket(ticket: Ticket, weekends: readonly TicketWeekend[], typical: TypicalCosts | null): Settlement | null {
  if (!ticket.weekend_id || !ticket.bucket) return null;
  const w = weekends.find((x) => x.id === ticket.weekend_id);
  if (!w) return null;
  const bi = SIZE_BUCKETS.findIndex((b) => b.id === ticket.bucket);
  const typ = typical?.monday_open[bi];
  const ownExit = w.exit[bi];
  const exitL = ownExit && ownExit.cost !== null ? ownExit : exitLegTypical(typ);
  const exit = legView("monday_open", exitL, typ);
  const gross = sideGross(w.r, ticket.side);
  if (w.oMon === null || gross === null) {
    return { weekend_id: w.id, o_mon: w.oMon, gross: null, gross_usd: null, net: null, net_usd: null, entry_cost: ticket.cost.entry.cost, exit, status: "no_monday_open" };
  }
  const net = netResult(w.r, ticket.side, ticket.cost.entry.cost, exit.cost);
  return {
    weekend_id: w.id,
    o_mon: w.oMon,
    gross,
    gross_usd: ticket.size_usd * gross,
    net,
    net_usd: net === null ? null : ticket.size_usd * net,
    entry_cost: ticket.cost.entry.cost,
    exit,
    status: net === null ? "not_enough_trades" : "settled",
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Canonical form, hash and export
// ---------------------------------------------------------------------------------------------------------------

/** JSON with sorted keys and no whitespace: the byte string that is hashed (and, in C2, committed in a devnet Memo). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) return "null";
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/** sha256 (hex) of the canonical ticket. Web Crypto: available in the browser and in Node ≥ 20. */
export async function ticketDigest(ticket: Ticket): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(ticket));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface TicketReceipt {
  id: string;
  endpoint: string;
  params: Record<string, unknown>;
  fetched_at: string;
  sha256: string;
  status?: number;
  origin?: string;
}

export interface TicketExport {
  /** The pre-trade ticket (what a devnet memo commits to, via `ticket_sha256`). */
  ticket: Ticket;
  ticket_sha256: string;
  /** Only after Reveal Monday. */
  settlement: Settlement | null;
  /** Recorded responses behind the prices and the costs of the ticket weekend (bodies are not included). */
  receipts: TicketReceipt[];
  attribution: string[];
  /** C2: the devnet transaction whose memo commits to `ticket_sha256` (outside the hashed ticket). */
  devnet_memo?: DevnetMemoRef;
}

/** Where a paper ticket was committed: a devnet transaction with the memo `weekend-gap:v1:<ticket_sha256>`. */
export interface DevnetMemoRef {
  cluster: "devnet";
  signature: string;
  memo: string;
  explorer: string;
}

export async function ticketExport(ticket: Ticket, settlement: Settlement | null, receipts: readonly TicketReceipt[], devnetMemo?: DevnetMemoRef | null): Promise<TicketExport> {
  const ticket_sha256 = await ticketDigest(ticket);
  return {
    ticket,
    ticket_sha256,
    settlement,
    receipts: [...receipts],
    attribution: ["Data provided by CoinGecko (https://www.coingecko.com/en/api)", "On-chain data provided by GeckoTerminal"],
    // Only a memo of this very ticket is attached (a memo of an earlier version of the ticket is left out).
    ...(devnetMemo && devnetMemo.memo.endsWith(ticket_sha256) ? { devnet_memo: devnetMemo } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Result after cost across weekends, per size tier (ticker statistics card)
// ---------------------------------------------------------------------------------------------------------------

export interface TierNetStat {
  bucket: SizeBucketId;
  label: string;
  side: TicketSide;
  /** Usable weekends with a result before costs. */
  n: number;
  /** Of those, weekends with an observed cost for this size (this weekend's window or a ticker median of ≥ 3 weekends). */
  n_net: number;
  p5_net: number | null;
  p50_net: number | null;
  p5_gross: number | null;
  p50_gross: number | null;
  rows: { weekend_id: string; gross: number; net: number | null }[];
}

/** P5 and median of the result before and after costs per size tier, over every usable weekend with a result. */
export function tierNetStats(weekends: readonly TicketWeekend[], side: TicketSide = "buy_weekend"): TierNetStat[] {
  return SIZE_BUCKETS.map((b, bi) => {
    const rows: TierNetStat["rows"] = [];
    for (const w of weekends) {
      if (!w.usable) continue;
      const gross = sideGross(w.r, side);
      if (gross === null) continue;
      rows.push({ weekend_id: w.id, gross, net: netResult(w.r, side, w.entry[bi]?.cost ?? null, w.exit[bi]?.cost ?? null) });
    }
    rows.sort((a, b2) => (a.weekend_id < b2.weekend_id ? -1 : 1));
    const nets = rows.map((x) => x.net).filter((x): x is number => x !== null);
    const grosses = rows.map((x) => x.gross);
    return {
      bucket: b.id,
      label: b.label,
      side,
      n: rows.length,
      n_net: nets.length,
      p5_net: quantile(nets, 0.05),
      p50_net: quantile(nets, 0.5),
      p5_gross: quantile(grosses, 0.05),
      p50_gross: quantile(grosses, 0.5),
      rows,
    };
  });
}
