// Observed trading cost next to `r` (B2): the net result at the smallest size with enough trades, and a fold-out with
// every size tier: cost in, cost out, where each cost comes from (this weekend's trades or the ticker median) with its
// n, result before and after costs, and <Verify> on the net figure. A tier without enough trades says so; it never
// shows a number. Works in server and client components.
import { Verify } from "@/components/Verify";
import { BELOW_RESOLUTION, NOT_ENOUGH_TRADES, headlineTier, type CostLegView, type RowCostSummary, type TierView } from "@/lib/ui/cost";
import { formatUsd } from "@/lib/ui/desk";
import { formatPct } from "@/lib/ui/format";

const pct = (x: number | null) => (x === null ? "—" : formatPct(x, { digits: 2, signed: true }));
const tone = (x: number | null) => (x === null ? "text-muted" : x > 0 ? "text-up" : x < 0 ? "text-down" : "");

function Leg({ leg }: { leg: CostLegView }) {
  return (
    <span className={leg.cost === null ? "text-muted" : ""}>
      <span className="tabular font-mono">{leg.text}</span>
      {leg.origin ? <span className="block text-[10px] text-muted">{leg.origin}</span> : null}
    </span>
  );
}

function Net({ tier }: { tier: TierView }) {
  if (tier.net === null) return <span className="text-muted">{NOT_ENOUGH_TRADES}</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span className={`tabular font-mono ${tone(tier.net)}`}>{pct(tier.net)}</span>
      {tier.check ? <Verify verification={tier.check.verification} receipts={tier.check.receipts} label={`Verify result after costs, ${tier.label}`} /> : null}
    </span>
  );
}

type Props = {
  ticker: string;
  cost: RowCostSummary | null;
  /** Shown instead of a Verify button when the row has no verification detail (ticker history rows). */
  verifyHint?: string;
  className?: string;
};

/** One line: the net result at the smallest size with enough trades, with its Verify. */
export function CostHeadline({ cost, className = "" }: { cost: RowCostSummary; className?: string }) {
  const head = headlineTier(cost.tiers);
  if (!head) return null;
  return (
    <p data-testid="cost-headline" className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted ${className}`}>
      <span>after observed cost, {head.net !== null ? head.label : "any size"}:</span>
      <Net tier={head} />
    </p>
  );
}

/** The table of every size tier with the explanation under it. */
export function CostDetail({ ticker, cost, verifyHint }: Omit<Props, "className"> & { cost: RowCostSummary }) {
  return (
    <div className="text-[11px] leading-snug">
      <div className="overflow-x-auto rounded border border-border/70 bg-background/70">
        <table className="w-full min-w-[26rem] border-collapse text-left">
          <caption className="sr-only">{ticker}: observed one-way cost and result after cost, by trade size</caption>
          <thead className="font-mono text-[10px] uppercase tracking-wider text-muted">
            <tr>
              <th scope="col" className="px-2 py-1">Size</th>
              <th scope="col" className="px-2 py-1">Cost in</th>
              <th scope="col" className="px-2 py-1">Cost out</th>
              <th scope="col" className="px-2 py-1">r before</th>
              <th scope="col" className="px-2 py-1">r after</th>
            </tr>
          </thead>
          <tbody>
            {cost.tiers.map((t) => (
              <tr key={t.id} data-testid={`cost-tier-${t.id}`} className="border-t border-border/60 align-top">
                <th scope="row" className="whitespace-nowrap px-2 py-1 font-mono font-normal">{t.label}</th>
                <td className="px-2 py-1"><Leg leg={t.entry} /></td>
                <td className="px-2 py-1"><Leg leg={t.exit} /></td>
                <td className={`tabular px-2 py-1 font-mono ${tone(t.gross)}`}>{pct(t.gross)}</td>
                <td className="px-2 py-1"><Net tier={t} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-muted">
        Buy at the weekend price, sell at the Monday open. “Cost in” is the one-way cost at the weekend price (Sunday 18:00–20:00 ET trades); “cost out” at
        the Monday open (first 30 min). “{BELOW_RESOLUTION}” means the trades could not show a cost above their own noise.{" "}
        {cost.maxTradeUsd !== null ? `The pool's largest trade in the weekend window was ${formatUsd(cost.maxTradeUsd)}. ` : ""}
        {cost.windowComplete ? "" : "The window was cut at the page cap: newest trades only. "}
        {verifyHint ?? ""}
      </p>
    </div>
  );
}

/** Headline plus a native fold-out with the detail (works in server components, no JS). */
export function CostTiers({ ticker, cost, verifyHint, className = "" }: Props) {
  if (!cost) {
    return (
      <p data-testid="cost-none" className={`text-[11px] text-muted ${className}`}>
        Cost: no trades recorded for this weekend.
      </p>
    );
  }
  return (
    <div data-testid="cost-tiers" className={className}>
      <CostHeadline cost={cost} />
      <details className="mt-0.5 text-[11px]">
        <summary className="cursor-pointer text-accent underline decoration-dotted underline-offset-2 hover:text-foreground">costs by trade size</summary>
        <div className="mt-1 w-[22rem] max-w-[70vw]">
          <CostDetail ticker={ticker} cost={cost} verifyHint={verifyHint} />
        </div>
      </details>
    </div>
  );
}
