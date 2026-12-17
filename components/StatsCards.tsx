// Statistic cards of the ticker page (A9). Every card shows the two variants side by side (all weekends, and without
// the flagged extreme events) and every highlighted figure carries its <Verify>. Server component: only the Verify
// buttons are client islands.

import type { ReactNode } from "react";

import type { ApiReceipt, CostStatsView, StatsBlock, Verification } from "@/lib/api/types";
import type { GapStats } from "@/lib/gap/stats";
import { tierNetStats, type TicketWeekend, type TierNetStat } from "@/lib/ticket/ticket";
import { tierNetVerification } from "@/lib/ticket/verify";
import { BELOW_RESOLUTION, NOT_ENOUGH_TRADES, costLabel } from "@/lib/ui/cost";
import { formatCi, formatPct } from "@/lib/ui/format";
import { receiptsFor, shortExclusionLabel } from "@/lib/ui/verify";
import { StatBadge } from "./StatBadge";
import { Verify } from "./Verify";

/** A highlighted number and its Verify button. `data-testid="figure"` is what the e2e checks. */
export function Figure({
  children,
  verification,
  receipts = [],
  className = "",
}: {
  children: ReactNode;
  verification: Verification | undefined;
  receipts?: readonly ApiReceipt[];
  className?: string;
}) {
  return (
    <span data-testid="figure" data-verify={verification ? verification.id : "missing"} className={`inline-flex flex-wrap items-center gap-1.5 ${className}`}>
      <span className="tabular">{children}</span>
      {verification ? <Verify verification={verification} receipts={receiptsFor(verification, receipts)} /> : null}
    </span>
  );
}

type Variant = "all" | "withoutExtreme";

const VARIANT_LABEL: Record<Variant, string> = { all: "All weekends", withoutExtreme: "Without extreme events" };

function signed(x: number | null | undefined): string {
  return x === null || x === undefined ? "—" : formatPct(x, { digits: 2, signed: true });
}

function excludedSummary(s: GapStats): string | undefined {
  const parts = Object.entries(s.excludedByReason)
    .filter(([, c]) => (c ?? 0) > 0)
    .map(([r, c]) => `${c} ${shortExclusionLabel(r)}`);
  return parts.length ? parts.join(", ") : undefined;
}

function Card({ title, subtitle, children, testid }: { title: string; subtitle: string; children: ReactNode; testid: string }) {
  return (
    <section data-testid={testid} className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <header>
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="text-xs text-muted">{subtitle}</p>
      </header>
      {children}
    </section>
  );
}

type Props = {
  ticker: string;
  stats: StatsBlock;
  /** Observed trading cost over every recorded weekend, and the weekends (for the result after cost). Both optional. */
  cost?: CostStatsView | null;
  weekends?: readonly TicketWeekend[];
  receipts?: readonly ApiReceipt[];
  /** Link for a weekend id (worst case). */
  weekendHref: (weekendId: string) => string;
};

export function StatsCards({ ticker, stats, weekendHref, cost = null, weekends = [], receipts = [] }: Props) {
  const block = stats.default;
  const hasEvents = block.setAside.length > 0;
  const variants: Variant[] = hasEvents ? ["all", "withoutExtreme"] : ["all"];
  const v = (variant: Variant, key: string) => stats.verify[`default.${variant}.${key}`];

  const columns = (render: (variant: Variant, s: GapStats) => ReactNode) => (
    <div className={`grid gap-3 ${variants.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
      {variants.map((variant) => (
        <div key={variant} className="min-w-0">
          <p className={`mb-1 font-mono text-[10px] uppercase tracking-wider ${variant === "withoutExtreme" ? "text-warn" : "text-muted"}`}>
            {VARIANT_LABEL[variant]} · n = {block[variant].n}
          </p>
          {render(variant, block[variant])}
        </div>
      ))}
    </div>
  );

  const quantiles = (metric: "g" | "r") =>
    columns((variant, s) => {
      const d = s[metric];
      return (
        <dl className="space-y-1 font-mono text-sm">
          {(["p5", "p50", "p95"] as const).map((q) => (
            <div key={q} className="flex flex-wrap items-center justify-between gap-x-2">
              <dt className="text-xs text-muted">{q.toUpperCase()}</dt>
              <dd>
                <Figure verification={v(variant, `${metric}.${q}`)}>{signed(d?.[q])}</Figure>
              </dd>
            </div>
          ))}
        </dl>
      );
    });

  return (
    <div className="space-y-3">
      {!hasEvents ? (
        <p className="text-xs text-muted">No extreme event is flagged for {ticker}, so &ldquo;without extreme events&rdquo; equals &ldquo;all weekends&rdquo;.</p>
      ) : null}
      <div className="grid gap-3 md:grid-cols-2">
        <Card testid="card-above" title="Monday opened above the weekend price" subtitle={`Share of weekends with r > 0: the Monday open was above the price at the observation time. 95 % Wilson interval.`}>
          {columns((variant, s) => {
            const p = s.mondayAboveWeekend;
            return (
              <div className="space-y-1">
                <p className="text-lg font-semibold">
                  {p ? (
                    <Figure verification={v(variant, "mondayAboveWeekend")}>
                      {p.k}/{p.n} <span className="text-sm font-normal text-muted">({formatPct(p.p, { digits: 1 })})</span>
                    </Figure>
                  ) : (
                    "—"
                  )}
                </p>
                <StatBadge n={s.n} ci={p ? [p.lo, p.hi] : undefined} excluded={s.nExcluded} />
                {excludedSummary(s) ? <p className="text-[11px] text-muted">Excluded: {excludedSummary(s)}.</p> : null}
                {p ? <p className="sr-only">95 % confidence interval {formatCi([p.lo, p.hi])}</p> : null}
              </div>
            );
          })}
        </Card>

        <Card testid="card-worst" title="Worst Monday gap" subtitle="Lowest g = O_mon / C_fri − 1 among usable weekends, with its date.">
          {columns((variant, s) => {
            const min = s.g?.min;
            return min ? (
              <div className="space-y-1">
                <p className="text-lg font-semibold text-down">
                  <Figure verification={v(variant, "g.min")}>{signed(min.value)}</Figure>
                </p>
                <a href={weekendHref(min.weekendId)} className="text-xs text-accent underline decoration-dotted underline-offset-2">
                  weekend of {min.weekendId}
                </a>
              </div>
            ) : (
              <p>—</p>
            );
          })}
        </Card>

        <Card testid="card-g" title="Monday gap g" subtitle="g = O_mon / C_fri − 1: Monday open (onchain) against the Friday close (onchain).">
          {quantiles("g")}
        </Card>

        <Card testid="card-r" title="Weekend-to-Monday result r" subtitle="r = O_mon / P_obs − 1: buy at the weekend price, sell at the Monday open, before costs.">
          {quantiles("r")}
        </Card>
      </div>
      {cost ? <CostCard ticker={ticker} cost={cost} tiers={tierNetStats(weekends)} stats={stats} receipts={receipts} /> : null}
      <p className="text-xs text-muted">
        Default criterion (fallback pool on). {stats.comparison.differs ? stats.comparison.summary : "The strict criterion (top-volume pool only) gives the same weekends."}
      </p>
    </div>
  );
}

const pctS = (x: number | null | undefined) => (x === null || x === undefined ? "—" : formatPct(x, { digits: 2, signed: true }));

/** Median one-way cost of one size tier and window, with its n and Verify; or "not enough trades". */
function MedianCost({ cost, window, i, receipts }: { cost: CostStatsView; window: "weekend" | "monday_open"; i: number; receipts: readonly ApiReceipt[] }) {
  const s = cost.windows[window].buckets[i];
  const v = cost.verify[`${window}.${s.bucket}`];
  if (!s || s.median_cost === null || s.n < 3) {
    return (
      <span className="text-muted">
        {NOT_ENOUGH_TRADES}
        <span className="block text-[10px]">n = {s?.n ?? 0} weekends with enough</span>
      </span>
    );
  }
  return (
    <span>
      <Figure verification={v} receipts={receipts}>
        <span className="font-mono">{s.median_cost <= 0 ? BELOW_RESOLUTION : costLabel(s.median_cost)}</span>
      </Figure>
      <span className="block text-[10px] text-muted">
        median of n = {s.n} weekends{s.n < 20 ? " (small sample)" : ""}
      </span>
    </span>
  );
}

function NetStat({ ticker, stat, q, sources }: { ticker: string; stat: TierNetStat; q: "p5" | "p50"; sources: Verification["sources"] }) {
  const value = q === "p5" ? stat.p5_net : stat.p50_net;
  if (value === null) return <span className="text-muted">{NOT_ENOUGH_TRADES}</span>;
  return (
    <Figure verification={tierNetVerification(ticker, stat, q, sources) ?? undefined}>
      <span className="font-mono">{pctS(value)}</span>
    </Figure>
  );
}

function CostCard({ ticker, cost, tiers, stats, receipts }: { ticker: string; cost: CostStatsView; tiers: TierNetStat[]; stats: StatsBlock; receipts: readonly ApiReceipt[] }) {
  const sources = stats.verify["default.all.r.p5"]?.sources ?? [];
  return (
    <Card
      testid="card-cost"
      title="What it costs to trade it, by size"
      subtitle={`Observed one-way cost from real swaps in the measured pool: Sunday 18:00–20:00 ET (entry at the weekend price) and the first 30 minutes after the Monday open (exit). Median over the ${cost.weekends_recorded} weekends with recorded trades.`}
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
          <thead className="font-mono text-[10px] uppercase tracking-wider text-muted">
            <tr>
              <th scope="col" className="py-1 pr-2">Size</th>
              <th scope="col" className="px-2 py-1">Cost in</th>
              <th scope="col" className="px-2 py-1">Cost out</th>
              <th scope="col" className="px-2 py-1">r after cost, P5</th>
              <th scope="col" className="px-2 py-1">r after cost, median</th>
              <th scope="col" className="px-2 py-1">weekends</th>
            </tr>
          </thead>
          <tbody>
            {tiers.map((t, i) => (
              <tr key={t.bucket} data-testid={`cost-card-${t.bucket}`} className="border-t border-border/60 align-top">
                <th scope="row" className="whitespace-nowrap py-1.5 pr-2 font-mono font-normal">{t.label}</th>
                <td className="px-2 py-1.5"><MedianCost cost={cost} window="weekend" i={i} receipts={receipts} /></td>
                <td className="px-2 py-1.5"><MedianCost cost={cost} window="monday_open" i={i} receipts={receipts} /></td>
                <td className="px-2 py-1.5"><NetStat ticker={ticker} stat={t} q="p5" sources={sources} /></td>
                <td className="px-2 py-1.5"><NetStat ticker={ticker} stat={t} q="p50" sources={sources} /></td>
                <td className="px-2 py-1.5 text-xs text-muted">{t.n_net === 0 ? `0 of ${t.n}` : `n = ${t.n_net} of ${t.n}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted">
        Buy at the weekend price, sell at the Monday open. “{BELOW_RESOLUTION}” means trades cannot show a cost above their own noise. A size with too few
        trades has no number at all: large sizes mostly cannot be measured because the pool rarely sees them on a weekend. {cost.pool_fees[0]?.note ?? ""}
      </p>
    </Card>
  );
}
