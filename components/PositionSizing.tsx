"use client";

// Position sizing against a loss limit (correction 2): one control for the limit, and one block per position with
// the units that fit it at the recorded P5 and at the worst recorded weekend. Descriptive, never imperative: it says
// what fits and how far the holding is from it, not what to do.

import { useId, type ReactNode } from "react";
import { StatBadge } from "@/components/StatBadge";
import { Verify } from "@/components/Verify";
import { formatPct } from "@/lib/ui/format";
import { HISTORICAL_LABEL, formatMultiplier, formatUsd, formatWeekend, type ExposurePosition, type TickerRisk } from "@/lib/wallet/exposure";
import { floorUnits, positionSizing, type SizingLine } from "@/lib/wallet/sizing";
import { sizingVerification } from "@/lib/wallet/verify";

function units(v: number): string {
  return floorUnits(v).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

/** Units over the cap, rounded up to 2 decimals (never shows "0 over"). */
function over(v: number): string {
  return (Math.ceil(v * 100 - 1e-9) / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function held(v: number): string {
  return v.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

export function LossLimitControl({
  value,
  onChange,
  valid,
}: {
  value: string;
  onChange: (value: string) => void;
  valid: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <section data-testid="sizing-control" aria-labelledby={`${id}-title`} className="flex flex-col gap-2 rounded-lg border border-accent/40 bg-accent/5 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`${id}-title`} className="text-sm font-semibold">
          Size to a loss limit <span className="font-normal text-muted">({HISTORICAL_LABEL})</span>
        </h2>
      </div>
      <label htmlFor={id} className="flex flex-wrap items-center gap-2 text-sm">
        <span>Largest loss you accept on one weekend, per position:</span>
        <span className="inline-flex items-center rounded-md border border-border bg-background focus-within:border-accent">
          <span className="pl-2 font-mono text-muted" aria-hidden="true">
            $
          </span>
          <input
            id={id}
            data-testid="loss-limit-input"
            inputMode="decimal"
            autoComplete="off"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            aria-invalid={!valid}
            aria-describedby={hintId}
            className="w-28 bg-transparent px-1.5 py-1 font-mono tabular outline-none"
          />
        </span>
      </label>
      <p id={hintId} className="text-xs text-muted">
        {valid ? (
          <>
            Each position below shows how many units fit that limit if Monday opened like the recorded P5 weekend (1 weekend
            in 20 was worse) or like the worst recorded weekend: units = limit / (price × |gap|) before costs. Arithmetic on past weekends,
            not a forecast and not advice. When the cost of trading that size was measured, the figure includes the round trip
            (in during the weekend, out at the Monday open): units = limit / (price × (|gap| + costs)).
          </>
        ) : (
          <span className="text-warn" role="alert">
            Type a positive dollar amount, e.g. 500.
          </span>
        )}
      </p>
    </section>
  );
}

const BASIS_LABEL = { p5: "Bad Monday (P5)", worst: "Worst recorded" } as const;

export function PositionSizingBlock({ position, risk, maxLossUsd }: { position: ExposurePosition; risk: TickerRisk | undefined; maxLossUsd: number | null }) {
  const stats = risk?.all ?? null;
  if (maxLossUsd === null || !risk || !stats) return null;
  const sizing = positionSizing(position, stats, maxLossUsd, risk.exitCost ?? null);
  if (!sizing) return null;
  const multiplierNote = position.multiplier !== null && position.multiplier !== 1;
  return (
    <section data-testid="sizing-block" data-ticker={position.ticker} aria-label={`${position.ticker} units within the loss limit`} className="flex flex-col gap-2 rounded-md border border-border/70 bg-background/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted">
          Units within a {formatUsd(maxLossUsd)} weekend loss <span className="font-normal normal-case tracking-normal">({HISTORICAL_LABEL})</span>
        </h4>
        <StatBadge n={sizing.n} />
      </div>
      <ul className="flex flex-col gap-2">
        {sizing.lines.map((l) => (
          <Line key={l.basis} line={l} heldUnits={sizing.held}>
            <Verify verification={sizingVerification(position, sizing, l, risk, stats)} label={`Verify: ${position.ticker} units within the limit, ${BASIS_LABEL[l.basis]}`} />
          </Line>
        ))}
      </ul>
      <p className="text-[11px] text-muted">
        Held: {held(sizing.held)} units at {formatUsd(sizing.price, { cents: true })}
        {position.priceRecordedAt ? " (recorded price)" : ""}.
        {multiplierNote ? ` Token units before the ×${formatMultiplier(position.multiplier!)} display multiplier.` : ""}
      </p>
    </section>
  );
}

function Line({ line: l, heldUnits, children }: { line: SizingLine; heldUnits: number; children: ReactNode }) {
  const gText = formatPct(l.g, { digits: 2, signed: true });
  const when = l.basis === "worst" && l.weekendId ? `, ${formatWeekend(l.weekendId)}` : "";
  const c = l.withCost;
  return (
    <li data-testid="sizing-line" data-basis={l.basis} data-status={l.status} data-cap={l.capBasis ?? "none"} className="flex flex-col gap-0.5 text-sm">
      <span className="text-[11px] text-muted">
        {BASIS_LABEL[l.basis]} ({gText}
        {when})
      </span>
      {l.maxUnits === null ? (
        <span className="text-muted">No recorded loss at this level: no cap from it. {children}</span>
      ) : (
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span>
            up to{" "}
            <strong className="font-mono tabular" data-testid="sizing-max-units">
              {units(c ? c.maxUnits : l.maxUnits)}
            </strong>{" "}
            units <span className="font-mono text-xs text-muted">(≈ {formatUsd(c ? c.maxValueUsd : (l.maxValueUsd ?? 0))})</span>
            {c ? <span className="text-xs text-muted"> after costs</span> : null}
          </span>
          <span
            data-testid="sizing-status"
            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ${l.status === "over" ? "border-warn/50 text-warn" : "border-up/40 text-up"}`}
          >
            {l.status === "over" ? `held ${held(heldUnits)}: ${over(l.unitsOver)} over (${formatPct(l.shareOver, { digits: 0 })})` : `held ${held(heldUnits)}: within`}
          </span>
          {children}
          <span className="basis-full text-[11px] text-muted" data-testid="sizing-with-cost" data-cost={c ? "measured" : "missing"}>
            {c ? (
              <>
                {units(l.maxUnits)} before costs; the round trip at {c.tierLabel} costs {formatPct(c.entryCost, { digits: 2 })} in and{" "}
                {formatPct(c.exitCost, { digits: 2 })} out at the Monday open (medians, n = {c.entryN} and {c.exitN} weekends), about{" "}
                {formatUsd(c.costUsd)} at this size
              </>
            ) : (
              <>
                {units(l.maxUnits)} units before costs. Cost not included: no measured weekend and Monday-open cost
                {l.costMissingTier ? ` for ${l.costMissingTier} trades` : " for this ticker"}
              </>
            )}
          </span>
        </span>
      )}
    </li>
  );
}
