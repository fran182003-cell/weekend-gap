"use client";

// One position of the exposure panel (A11): value, historical Monday-gap risk in USD and the mint flags.
// Every highlighted figure has a <Verify> (V1) with its calculation, inputs, sample and sources.

import Link from "next/link";
import { Attribution } from "@/components/Attribution";
import { ExitOrHoldBlock } from "@/components/ExitOrHold";
import { MintFlags } from "@/components/MintFlags";
import { PositionSizingBlock } from "@/components/PositionSizing";
import { StatBadge } from "@/components/StatBadge";
import { Verify } from "@/components/Verify";
import { formatPct, formatUtcDate, formatUtcDateTime } from "@/lib/ui/format";
import {
  HISTORICAL_LABEL,
  WARNING_LABELS,
  checkLabel,
  formatMultiplier,
  formatUsd,
  formatWeekend,
  positionGapRisk,
  type ExposurePosition,
  type PositionGapRisk,
  type SourceNote,
  type TickerRisk,
} from "@/lib/wallet/exposure";
import {
  riskVerification,
  valueVerification,
  withIds,
} from "@/lib/wallet/verify";

type Props = {
  position: ExposurePosition;
  risk: TickerRisk | undefined;
  balances: SourceNote;
  mints: SourceNote;
  /** Loss limit typed in the sizing control (null: invalid or not shown). */
  maxLossUsd: number | null;
  /** The address is a pool or another account that holds tokens for others: its balances are an inventory. */
  inventory?: boolean;
};

function formatAmount(v: number): string {
  return v.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

function formatPrice(v: number): string {
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 6 : 2 })}`;
}

const CHECK_TONE = {
  ok: "border-up/40 text-up",
  warn: "border-warn/50 text-warn",
  muted: "border-border text-muted",
} as const;

export function ExposureCard({
  position: p,
  risk,
  balances,
  mints,
  maxLossUsd,
  inventory = false,
}: Props) {
  const all = positionGapRisk(p.valueUsd, risk?.all ?? null);
  const withoutExtreme = positionGapRisk(
    p.valueUsd,
    risk?.withoutExtreme ?? null,
  );
  const check = checkLabel(p);
  const valueNote =
    p.amountSource === "example"
      ? `example amount · price recorded ${balances.fetchedAt ? formatUtcDateTime(balances.fetchedAt) : ""}`.trim()
      : p.amountSource === "rpc" && p.priceRecordedAt
        ? `amount from the Solana RPC · price recorded ${formatUtcDate(p.priceRecordedAt)}, not today's`
        : balances.origin === "snapshot" && balances.fetchedAt
          ? `recorded ${formatUtcDateTime(balances.fetchedAt)}`
          : "wallet balances";

  return (
    <article
      data-testid="exposure-card"
      data-ticker={p.ticker}
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3 sm:gap-4 sm:p-4"
    >
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div>
          <h3 className="flex items-baseline gap-2">
            <Link
              href={`/t/${p.ticker}`}
              className="font-mono text-lg font-semibold hover:text-accent"
            >
              {p.ticker}
            </Link>
            <span className="text-sm text-muted">{p.name}</span>
            {inventory ? (
              <span
                data-testid="inventory-tag"
                className="rounded border border-warn/50 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-warn"
              >
                Pool inventory
              </span>
            ) : null}
          </h3>
          <p
            className="font-mono text-xs text-muted tabular"
            data-testid="value-formula"
          >
            {formatAmount(p.amount)} ×{" "}
            {p.priceUsd === null ? "no price" : formatPrice(p.priceUsd)}
            {p.valueUsd !== null ? ` = ${formatUsd(p.valueUsd)}` : ""}
          </p>
          {p.uiAmount !== null &&
          p.multiplier !== null &&
          p.multiplier !== 1 ? (
            <p className="text-[11px] text-muted">
              Wallets display {formatAmount(p.uiAmount)} (×
              {formatMultiplier(p.multiplier)} multiplier); the value uses the
              raw amount.
            </p>
          ) : null}
        </div>
        <div className="flex flex-col items-end gap-1 text-right">
          <div className="flex items-center gap-2">
            <span
              className="font-mono text-2xl font-semibold tabular"
              data-testid="position-value"
            >
              {p.valueUsd === null ? "—" : formatUsd(p.valueUsd)}
            </span>
            <Verify
              verification={valueVerification(p)}
              receipts={withIds(p.valueReceipts)}
              label={`Verify: ${p.ticker} position value`}
            />
          </div>
        </div>
      </header>

      {p.warnings.length > 0 ? (
        <ul className="flex flex-col gap-1" data-testid="position-warnings">
          {p.warnings.map((w) => (
            <li
              key={w}
              className={`text-xs ${WARNING_LABELS[w].tone === "danger" ? "text-danger" : "text-warn"}`}
            >
              ⚠ {WARNING_LABELS[w].text}
            </li>
          ))}
        </ul>
      ) : null}

      <details data-testid="card-details" className="group flex flex-col gap-4">
        <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
          <span
            aria-hidden
            className="font-mono text-xs text-accent transition-transform group-open:rotate-90"
          >
            ▶
          </span>
          <span className="font-semibold">
            Gap risk, exit or hold, sizing, mint flags
          </span>
          {all ? (
            <span data-testid="card-summary-p5" className="text-xs text-muted">
              bad Monday (P5){" "}
              <span
                className={`font-mono tabular ${all.p5Usd < 0 ? "text-down" : "text-up"}`}
              >
                {formatUsd(all.p5Usd, { signed: true })}
              </span>
            </span>
          ) : null}
          <span className="ml-auto text-[11px] text-muted group-open:hidden">
            show
          </span>
          <span className="ml-auto hidden text-[11px] text-muted group-open:inline">
            hide
          </span>
        </summary>
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="amount-check"
            data-check={p.check}
            title={check.detail}
            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ${CHECK_TONE[check.tone]}`}
          >
            RPC check: {check.text}
          </span>
        </div>

        {check.explain ? (
          <p
            data-testid="amount-check-explain"
            className="max-w-prose text-[11px] leading-snug text-muted"
          >
            {check.explain}
          </p>
        ) : null}
        <section
          className="flex flex-col gap-2 rounded-md border border-border/70 bg-background/40 p-3"
          aria-label={`${p.ticker} Monday gap risk`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted">
              Monday gap risk{" "}
              <span className="font-normal normal-case tracking-normal">
                ({HISTORICAL_LABEL})
              </span>
            </h4>
            {risk?.all ? (
              <StatBadge
                n={risk.all.n}
                excluded={risk.all.nExcluded}
                excludedReason="stale or missing trades"
              />
            ) : null}
          </div>
          {all && risk ? (
            <RiskFigures position={p} ticker={risk} risk={all} variant="all" />
          ) : (
            <p className="text-xs text-muted">
              {p.valueUsd === null
                ? "Not valued: no price."
                : "No recorded weekends for this ticker."}
            </p>
          )}
          {withoutExtreme && risk ? (
            <div
              className="flex flex-col gap-1 border-t border-border/60 pt-2"
              data-testid="without-extreme"
            >
              <p className="text-[11px] text-muted">
                Without the extreme event
                {risk.setAside
                  .map(
                    (s) =>
                      ` (${formatWeekend(s.weekendId)}, g ${formatPct(s.g, { signed: true })})`,
                  )
                  .join("")}{" "}
                · n = {withoutExtreme.stats.n}
              </p>
              <RiskFigures
                position={p}
                ticker={risk}
                risk={withoutExtreme}
                variant="withoutExtreme"
              />
            </div>
          ) : null}
          <p className="text-[11px] text-muted">
            Value × Monday gap g = O_mon / C_fri − 1 of each usable weekend
            (onchain price, Friday close to Monday open).{" "}
            <Link
              href={`/t/${p.ticker}`}
              className="underline decoration-dotted hover:text-foreground"
            >
              Every weekend of {p.ticker}
            </Link>
          </p>
          <Attribution kind="onchain" note="historical 5-min candles" />
        </section>

        <ExitOrHoldBlock position={p} risk={risk} />

        <PositionSizingBlock position={p} risk={risk} maxLossUsd={maxLossUsd} />

        <MintFlags
          ticker={p.ticker}
          flags={p.flags}
          receipts={p.flagReceipts}
          recordedAt={mints.origin === "snapshot" ? mints.fetchedAt : null}
        />

        <Attribution kind="api" note={valueNote} />
      </details>
    </article>
  );
}

function RiskFigures({
  position,
  ticker,
  risk,
  variant,
}: {
  position: ExposurePosition;
  ticker: TickerRisk;
  risk: PositionGapRisk;
  variant: "all" | "withoutExtreme";
}) {
  const compact = variant === "withoutExtreme";
  const s = risk.stats;
  const items = [
    {
      id: "p5" as const,
      label: "Bad Monday (P5)",
      usd: risk.p5Usd,
      pct: s.p5,
      note: "1 weekend in 20 was worse",
    },
    {
      id: "min" as const,
      label: "Worst recorded",
      usd: risk.minUsd,
      pct: s.min.value,
      note: formatWeekend(s.min.weekendId),
    },
    {
      id: "p50" as const,
      label: "Typical (median)",
      usd: risk.p50Usd,
      pct: s.p50,
      note: "half the weekends",
    },
  ];
  return (
    <dl className={`grid grid-cols-3 gap-2 ${compact ? "opacity-85" : ""}`}>
      {items.map((it) => (
        <div
          key={it.id}
          data-risk={it.id}
          data-variant={variant}
          className="flex min-w-0 flex-col items-start gap-0.5"
        >
          <dt className="w-full break-words text-[11px] leading-tight text-muted">
            {it.label}
          </dt>
          <dd
            className={`font-mono tabular ${compact ? "text-sm" : "text-lg"} font-semibold leading-tight ${it.usd < 0 ? "text-down" : "text-up"}`}
          >
            {formatUsd(it.usd, { signed: true })}
          </dd>
          <dd className="font-mono text-[11px] text-muted">
            {formatPct(it.pct, { signed: true })}
          </dd>
          <dd className="text-[11px] leading-tight text-muted">{it.note}</dd>
          <dd>
            <Verify
              verification={riskVerification(
                position,
                risk,
                ticker,
                it.id,
                variant,
              )}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}
