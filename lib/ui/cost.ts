// View models of the observed trading cost (B2): what sits next to `r` on the Desk and on the ticker page.
// Pure and isomorphic. Every number comes from the API (`WeekendRow.cost`); this module only chooses and words it.
//
// Rules: a size without enough trades is "not enough trades", never a number; a cost of 0 is "≈ 0, below what trades
// can resolve" (the method cannot see a cost smaller than its noise), never "0.000 %".
import type { ApiReceipt, NetResultView, WeekendRow } from "@/lib/api/types";
import { figureCheck, type FigureCheck } from "@/lib/ui/figure-check";
import { formatPct } from "@/lib/ui/format";

export const NOT_ENOUGH_TRADES = "not enough trades";
export const BELOW_RESOLUTION = "≈ 0, below what trades can resolve";

/** "$1,234" / "−$1,234" / "+$20" (signed) with no cents above $100. */
export function formatSignedUsd(value: number | null, opts: { signed?: boolean } = {}): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : 2;
  const text = abs.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (Number(abs.toFixed(digits)) === 0) return `$${text}`;
  return `${value < 0 ? "−" : opts.signed ? "+" : ""}$${text}`;
}

/** One-way cost in words: a percentage with three decimals, the "below resolution" wording, or "not enough trades". */
export function costLabel(cost: number | null): string {
  if (cost === null) return NOT_ENOUGH_TRADES;
  if (cost <= 0) return BELOW_RESOLUTION;
  return formatPct(cost, { digits: 3 });
}

/** Where one cost figure comes from, with its sample size. */
export function originLabel(source: NetResultView["entry_source"], weekends: number | null, trades: number | null): string | null {
  if (source === "this_weekend") return trades !== null ? `this weekend's trades, n = ${trades}` : "this weekend's trades";
  if (source === "ticker_median") return `ticker median over n = ${weekends ?? "?"} weekends`;
  return null;
}

export interface CostLegView {
  cost: number | null;
  text: string;
  origin: string | null;
}

export interface TierView {
  id: string;
  label: string;
  /** r before costs (buy at the weekend price, sell at the Monday open). */
  gross: number | null;
  /** r after both one-way costs; null without enough trades for either cost. */
  net: number | null;
  entry: CostLegView;
  exit: CostLegView;
  /** Verification of the net figure (needs the response's detail: board rows and the selected weekend). */
  check: FigureCheck | null;
}

export interface RowCostSummary {
  poolFeeNote: string;
  tiers: TierView[];
  /** Largest trade the pool took in the weekend window (how big a size the data can speak for). */
  maxTradeUsd: number | null;
  windowLabel: string | null;
  windowComplete: boolean;
}

/** Cost per size tier of one weekend row, or null when the row has no measured cost (not usable, no trades recorded). */
export function rowCostSummary(row: WeekendRow, receipts: readonly ApiReceipt[]): RowCostSummary | null {
  const c = row.cost;
  if (!c) return null;
  const buckets = c.weekend?.buckets ?? [];
  const exits = c.monday_open?.buckets ?? [];
  const tiers = c.net.map((n, i): TierView => {
    const ownEntry = buckets[i];
    const ownExit = exits[i];
    const leg = (cost: number | null, source: NetResultView["entry_source"], weekends: number | null, own: typeof ownEntry): CostLegView => ({
      cost,
      text: costLabel(cost),
      origin: cost === null ? null : originLabel(source, weekends, source === "this_weekend" && own ? own.n_buys + own.n_sells : null),
    });
    return {
      id: n.bucket,
      label: n.label,
      gross: n.gross,
      net: n.net,
      entry: leg(n.entry_cost, n.entry_source, n.entry_weekends, ownEntry),
      exit: leg(n.exit_cost, n.exit_source, n.exit_weekends, ownExit),
      check: figureCheck(c.verify[`net.${n.bucket}`], receipts),
    };
  });
  return {
    poolFeeNote: c.fee.note,
    tiers,
    maxTradeUsd: c.weekend?.max_trade_usd ?? null,
    windowLabel: c.weekend?.label ?? null,
    windowComplete: c.weekend?.complete ?? true,
  };
}

/** The first tier with a net result (the smallest size with enough trades), else the first tier. */
export function headlineTier(tiers: readonly TierView[]): TierView | null {
  return tiers.find((t) => t.net !== null) ?? tiers[0] ?? null;
}
