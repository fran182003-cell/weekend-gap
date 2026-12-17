"use client";

// Exit now or hold (B4): per position, the cost the weekend market has charged for trades of its size, next to the
// historical Monday gap in dollars. Two descriptions of the past, side by side; no advice, no "best" side.

import { StatBadge } from "@/components/StatBadge";
import { Verify } from "@/components/Verify";
import { formatPct } from "@/lib/ui/format";
import { NO_TRADES_AT_SIZE, exitOrHold } from "@/lib/wallet/exit";
import { HISTORICAL_LABEL, formatUsd, type ExposurePosition, type TickerRisk } from "@/lib/wallet/exposure";
import { exitCostVerification, riskVerification } from "@/lib/wallet/verify";

export function ExitOrHoldBlock({ position, risk }: { position: ExposurePosition; risk: TickerRisk | undefined }) {
  const view = exitOrHold(position, risk);
  if (!view || !risk) return null;
  const { exit, hold } = view;
  // The hold side no longer repeats P5, worst and median (they sit in "Monday gap risk" right above): it relates one of
  // them to the cost of leaving, as a multiple, so the card reads in one pass.
  const multiple = hold && exit.status === "ok" && exit.costUsd !== null && exit.costUsd > 0 && hold.p5Usd < 0 ? Math.abs(hold.p5Usd) / exit.costUsd : null;
  return (
    <section
      data-testid="exit-or-hold"
      data-ticker={position.ticker}
      aria-label={`${position.ticker}: cost of trading now next to the Monday gap`}
      className="flex flex-col gap-3 rounded-md border border-border/70 bg-background/40 p-3"
    >
      <h4 className="text-xs font-semibold uppercase tracking-wider text-muted">
        Exit now or hold through Monday <span className="font-normal normal-case tracking-normal">({HISTORICAL_LABEL})</span>
      </h4>
      <div className="grid gap-3 sm:grid-cols-2">
        <div data-testid="exit-side" data-status={exit.status} className="flex flex-col gap-1 rounded border border-border/60 p-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-muted">Cost of leaving now</span>
            {exit.n > 0 ? <StatBadge n={exit.n} /> : null}
          </div>
          {exit.status === "no_data" ? (
            <p className="text-sm" data-testid="exit-no-data">
              {NO_TRADES_AT_SIZE}
              <span className="block text-[11px] text-muted">
                Size bucket {exit.bucketLabel ?? "n/a"}: {exit.insufficient} of {exit.weekendsRecorded} recorded weekends had too few trades of this size to measure
                (at least 5 buys and 5 sells needed). No number is shown.
              </span>
            </p>
          ) : (
            <>
              <p className="flex items-center gap-2">
                {exit.status === "below_resolution" && exit.smallSample ? (
                  <span className="text-xs text-muted" data-testid="exit-cost-usd" data-small="true">
                    Not measurable: only {exit.n} {exit.n === 1 ? "weekend" : "weekends"} with trades
                  </span>
                ) : (
                  <span className="font-mono text-lg font-semibold tabular text-down" data-testid="exit-cost-usd">
                    {exit.status === "below_resolution" ? "≈ $0" : `−${formatUsd(exit.costUsd ?? 0, { cents: true })}`}
                  </span>
                )}
                <Verify verification={exitCostVerification(position, exit, risk)} label={`Verify: ${position.ticker} observed weekend cost of trading`} />
              </p>
              <p className="text-[11px] text-muted">
                {exit.status === "below_resolution"
                  ? "below what the weekend trades of this size can measure"
                  : `½ spread ${formatPct(exit.cost ?? 0, { digits: 2 })} of the value`}{" "}
                · {exit.bucketLabel} trades, median of {exit.n} {exit.n === 1 ? "weekend" : "weekends"}
                {exit.smallSample ? " (small sample)" : ""}
              </p>
            </>
          )}
          <p className="text-[11px] text-muted">What the weekend market charged (Sunday 18:00–20:00 ET), not a quote for an order.</p>
        </div>

        <div data-testid="hold-side" className="flex flex-col gap-1 rounded border border-border/60 p-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-muted">Monday gap if held</span>
            {hold ? <StatBadge n={hold.stats.n} excluded={hold.stats.nExcluded} excludedReason="stale or missing trades" /> : null}
          </div>
          {hold ? (
            <div className="flex flex-col gap-1" data-testid="hold-summary">
              <p className="text-sm">
                {hold.p5Usd >= 0
                  ? "Even a bad Monday (1 weekend in 20) did not cost this position anything."
                  : multiple !== null
                    ? `A bad Monday (1 weekend in 20) cost about ${multiple >= 10 ? Math.round(multiple) : multiple.toFixed(1)} times what leaving now costs.`
                    : "A bad Monday (1 weekend in 20) is the first figure of Monday gap risk, above."}{" "}
                <Verify verification={riskVerification(position, hold, risk, "p5")} label={`Verify: ${position.ticker} Bad Monday (P5) in USD`} />
              </p>
              <p className="text-[11px] text-muted">The three figures (bad, typical, worst) are in Monday gap risk, above.</p>
            </div>
          ) : (
            <p className="text-sm text-muted">No recorded weekends for this ticker.</p>
          )}
        </div>
      </div>
      <p className="text-[11px] text-muted">
        Two measurements of past weekends side by side, not a forecast and not a recommendation to buy, sell or hold. Monday can open further away than
        any recorded weekend; leaving later has its own cost at the open, and taxes and your own execution price are not included.
      </p>
    </section>
  );
}
