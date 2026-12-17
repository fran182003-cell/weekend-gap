// <Verify> data for the figures of a ticket (B2): the history bands and the risk card. Pure and isomorphic.
//
// These figures are computed in the browser from the weekends the page already holds, so their verification lists
// every weekend behind the figure (m, result before and after cost); the recorded responses are those of the ticker's
// weekend statistics (`sources`, passed in by the page from the API's own verification of r).
import type { Verification, VerifySourceSummary } from "../api/types";
import { formatSignedUsd } from "../ui/cost";
import { formatPct } from "../ui/format";
import type { Band, HistoryRow, Settlement, Ticket, TierNetStat } from "./ticket";
import { SMALL_SAMPLE_N } from "../gap/stats";

const pct = (x: number | null) => (x === null ? "n/a" : formatPct(x, { digits: 2, signed: true }));

const SIDE_FORMULA = {
  buy_weekend: "result = O_mon / P_obs − 1; net = (1 + r)·(1 − c_exit) / (1 + c_entry) − 1",
  sell_weekend: "result = −(O_mon / P_obs − 1) (sell the units worth the size at P_obs, buy the same units back at O_mon); net = (1 − c_entry) − (1 + r)·(1 + c_exit)",
} as const;

function sample(n: number) {
  return { n, excluded: 0, excluded_by_reason: {}, fallback_pool: 0, set_aside: 0, small_sample: n < SMALL_SAMPLE_N };
}

function notes(ticket: Ticket): string[] {
  return [
    "Other recorded weekends only: the ticket's own weekend is left out.",
    "A weekend counts in a net figure only if its size had enough trades for a cost (this weekend's window, or the ticker median over at least 3 weekends).",
    "Historical results, not a prediction.",
    ...(ticket.weekend_id ? [] : ["No weekend chosen."]),
  ];
}

function rowInputs(rows: readonly HistoryRow[]) {
  return rows.map((x) => ({
    name: x.weekend_id,
    value: x.net ?? x.gross,
    detail: `m ${pct(x.m)}; before cost ${pct(x.gross)}; after cost ${x.net === null ? "not enough trades" : pct(x.net)}${x.extreme ? "; extreme event" : ""}`,
  }));
}

export function bandVerification(ticket: Ticket, band: Band, kind: "gross" | "net", sources: VerifySourceSummary[]): Verification | null {
  const rows = ticket.history.rows.filter((r) => band.weekend_ids.includes(r.weekend_id));
  const value = kind === "gross" ? band.median_gross : band.median_net;
  const used = kind === "gross" ? rows.length : rows.filter((r) => r.net !== null).length;
  if (value === null) return null;
  return {
    id: `${ticket.ticker}.ticket.${ticket.side}.${ticket.bucket ?? "none"}.band.${band.id}.${kind}`,
    label: `Median ${kind === "gross" ? "result before costs" : "result after observed costs"}, ${ticket.side_label.toLowerCase()}, |m| ${band.label}, ${ticket.bucket_label} (${ticket.ticker})`,
    value,
    unit: "fraction",
    formula: `median over weekends with ${ticket.history.sign} and |m| ${band.label}; ${SIDE_FORMULA[ticket.side]}`,
    calculation: `median of ${used} weekends = ${pct(value)}`,
    inputs: rowInputs(rows),
    sample: sample(used),
    receipt_ids: [],
    sources,
    notes: notes(ticket),
  };
}

export function riskVerification(ticket: Ticket, kind: "p5_net" | "p5_gross" | "worst", sources: VerifySourceSummary[]): Verification | null {
  const r = ticket.risk;
  const size = ticket.size_usd;
  let value: number | null;
  let calculation: string | null;
  let label: string;
  let n: number;
  if (kind === "worst") {
    if (!r.worst) return null;
    value = r.worst.net ?? r.worst.gross;
    n = r.n;
    label = `Worst recorded weekend (${r.worst.weekend_id}), ${ticket.side_label.toLowerCase()}, ${ticket.bucket_label} (${ticket.ticker})`;
    calculation = `weekend of ${r.worst.weekend_id}: ${pct(r.worst.gross)} before costs${r.worst.net === null ? "" : `, ${pct(r.worst.net)} after costs`}; × ${formatSignedUsd(size)} = ${formatSignedUsd(r.worst.net_usd ?? r.worst.gross_usd)}`;
  } else {
    value = kind === "p5_net" ? r.p5_net : r.p5_gross;
    n = kind === "p5_net" ? r.n_net : r.n;
    label = `P5 of the result ${kind === "p5_net" ? "after observed costs" : "before costs"}, ${ticket.side_label.toLowerCase()}, ${ticket.bucket_label} (${ticket.ticker})`;
    const usd = kind === "p5_net" ? r.p5_net_usd : r.p5_gross_usd;
    calculation = value === null || usd === null ? null : `P5 over ${n} weekends = ${pct(value)}; × ${formatSignedUsd(size)} = ${formatSignedUsd(usd)}`;
  }
  if (value === null) return null;
  return {
    id: `${ticket.ticker}.ticket.${ticket.side}.${ticket.bucket ?? "none"}.risk.${kind}`,
    label,
    value,
    unit: "fraction",
    formula: `P5 = type-7 percentile (h = (n − 1)·0.05) of the weekend results; ${SIDE_FORMULA[ticket.side]}; USD = size × result`,
    calculation,
    inputs: [
      { name: "size", value: size, detail: "USD, as typed" },
      { name: "weekends in the sample", value: n },
      { name: "weekends that lost money before costs", value: r.n_losing, detail: `of ${r.n}` },
    ],
    sample: sample(n),
    receipt_ids: [],
    sources,
    notes: notes(ticket),
  };
}

/** Verification of P5 / median of the result after costs of one size tier (ticker statistics card). */
export function tierNetVerification(ticker: string, stat: TierNetStat, q: "p5" | "p50", sources: VerifySourceSummary[]): Verification | null {
  const value = q === "p5" ? stat.p5_net : stat.p50_net;
  if (value === null) return null;
  return {
    id: `${ticker}.tier.${stat.bucket}.net.${q}`,
    label: `${q === "p5" ? "P5" : "Median"} of the result after observed costs, ${stat.label} trades (${ticker})`,
    value,
    unit: "fraction",
    formula: `${q === "p5" ? "type-7 percentile (h = (n − 1)·0.05)" : "median"} of net = (1 + r)·(1 − c_exit) / (1 + c_entry) − 1 over the weekends with an observed cost for this size`,
    calculation: `${q === "p5" ? "P5" : "median"} of ${stat.n_net} weekends = ${pct(value)}`,
    inputs: stat.rows.map((x) => ({ name: x.weekend_id, value: x.net ?? x.gross, detail: `before cost ${pct(x.gross)}; after cost ${x.net === null ? "not enough trades (left out)" : pct(x.net)}` })),
    sample: { n: stat.n_net, excluded: stat.n - stat.n_net, excluded_by_reason: {}, fallback_pool: 0, set_aside: 0, small_sample: stat.n_net < SMALL_SAMPLE_N },
    receipt_ids: [],
    sources,
    notes: ["\"Excluded\" here means weekends whose size had too few trades for a cost: they are left out of the net figure, never estimated.", "Historical results, not a prediction."],
  };
}

/** Verification of a settled ticket (Reveal Monday): the round trip with the costs the ticket paid. */
export function settlementVerification(
  ticket: Ticket,
  s: Settlement,
  kind: "gross" | "net",
  receiptIds: string[],
  sources: VerifySourceSummary[],
): Verification | null {
  const value = kind === "gross" ? s.gross : s.net;
  if (value === null || s.o_mon === null) return null;
  const p = ticket.weekend?.p_obs ?? null;
  const entry = s.entry_cost;
  const exit = s.exit.cost;
  const grossText =
    p === null
      ? null
      : ticket.side === "buy_weekend"
        ? `r = ${s.o_mon.toFixed(2)} / ${p.toFixed(2)} − 1 = ${pct(s.gross)}`
        : `r = ${p.toFixed(2)} / ${s.o_mon.toFixed(2)} − 1 = ${pct(s.gross)}`;
  const netText =
    entry === null || exit === null || s.net === null
      ? null
      : ticket.side === "buy_weekend"
        ? `net = (1 + r) · (1 − ${(exit * 100).toFixed(3)} %) / (1 + ${(entry * 100).toFixed(3)} %) − 1 = ${pct(s.net)}`
        : `net = (1 − ${(entry * 100).toFixed(3)} %) / ((1 + r') · (1 + ${(exit * 100).toFixed(3)} %)) − 1 = ${pct(s.net)}, with r' = O_mon / P_obs − 1`;
  return {
    id: `${ticket.ticker}.ticket.${ticket.weekend_id}.${ticket.side}.${ticket.bucket}.settle.${kind}`,
    label: `Ticket result ${kind === "gross" ? "before costs" : "after observed costs"}, ${ticket.side_label.toLowerCase()}, ${ticket.bucket_label} (${ticket.ticker}, weekend of ${ticket.weekend_id})`,
    value,
    unit: "fraction",
    formula: SIDE_FORMULA[ticket.side],
    calculation: kind === "gross" ? grossText : netText,
    inputs: [
      { name: "P_obs", value: p, detail: "weekend price at the observation time" },
      { name: "O_mon", value: s.o_mon, detail: "Monday open, first traded 5-minute candle at 09:30 ET" },
      { name: "c_entry", value: entry, detail: ticket.cost.entry.source === "this_weekend" ? "this weekend's Sunday window" : "ticker median over weekends" },
      { name: "c_exit", value: exit, detail: s.exit.source === "this_weekend" ? "this weekend's Monday-open window" : s.exit.source === "ticker_median" ? "ticker median over weekends" : "not enough trades" },
      { name: "size (USD)", value: ticket.size_usd },
    ],
    sample: null,
    receipt_ids: receiptIds,
    sources,
    notes: ["Paper ticket: nothing was traded.", "Historical result of one weekend, not a prediction."],
  };
}
