"use client";

// Desk table (A8): one row per ticker for the selected weekend. Friday close, weekend price, weekend move, pool
// reserve and last-trade age are visible; the Monday columns stay hidden until "Reveal Monday".
// Every m, g and r has a <Verify> control (V1).
import Link from "next/link";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";

import { CostDetail, CostHeadline } from "@/components/CostTiers";
import { Verify } from "@/components/Verify";
import { etClock, formatAge, formatPrice, formatUsd, type DeskRow, type FigureCheck } from "@/lib/ui/desk";
import { formatPct, shortHash } from "@/lib/ui/format";
import { RevealMonday } from "./RevealMonday";

type Props = {
  rows: DeskRow[];
  observationLabel: string;
  openLabel: string;
  /** Weekend id and observation point on screen: the "Paper ticket" link opens the ticker with both already chosen. */
  weekendId: string;
  observationId: string;
};

/** /t/<ticker>?weekend=…&obs=…#ticket: the same URL shape the ticker page reads (obs omitted when it is the default). */
export function ticketHref(ticker: string, weekendId: string, observationId: string): string {
  const q = new URLSearchParams({ weekend: weekendId });
  if (observationId !== "sun19") q.set("obs", observationId);
  return `/t/${ticker}?${q.toString()}#ticket`;
}

function tone(v: number | null): string {
  if (v === null) return "text-muted";
  return v > 0 ? "text-up" : v < 0 ? "text-down" : "text-foreground";
}

function Pct({ value, check, label }: { value: number | null; check: FigureCheck | null; label: string }) {
  return (
    <span className="inline-flex flex-row items-center gap-1.5 whitespace-nowrap sm:flex-col sm:items-start sm:gap-1">
      <span className={`tabular font-mono ${tone(value)}`} title={check?.calculation ?? undefined}>
        {value === null ? "n/a" : formatPct(value, { signed: true, digits: 2 })}
      </span>
      {check ? <Verify verification={check.verification} receipts={check.receipts} label={`Verify ${label}: ${check.calculation ?? ""}`} /> : null}
    </span>
  );
}

export function BoardTable({ rows, observationLabel, openLabel, weekendId, observationId }: Props) {
  const [revealed, setRevealed] = useState(false);
  const [openCost, setOpenCost] = useState<ReadonlySet<string>>(new Set());
  const toggleCost = (ticker: string) =>
    setOpenCost((prev) => {
      const next = new Set(prev);
      if (!next.delete(ticker)) next.add(ticker);
      return next;
    });
  // Sideways-scroll hint: a fade on the right edge while there are more columns to the right (phones and narrow windows).
  const scroller = useRef<HTMLDivElement>(null);
  const [moreRight, setMoreRight] = useState(false);
  // Width of the visible part of the table: the fold-out under a row is as wide as the window, pinned to the left edge,
  // so it never slides under the sticky ticker column or off the screen when the table scrolls sideways.
  const [viewW, setViewW] = useState<number | null>(null);
  const measure = useCallback(() => {
    const el = scroller.current;
    if (el) {
      setMoreRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
      setViewW(el.clientWidth);
    }
  }, []);
  useEffect(() => {
    measure();
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, revealed]);
  const th = "px-2 py-1.5 sm:px-2 sm:py-2 text-left text-[11px] font-medium uppercase tracking-wider text-muted whitespace-nowrap";
  const td = "px-2 py-1.5 align-top sm:px-2 sm:py-2.5";

  return (
    <div data-testid="board" data-revealed={revealed ? "true" : "false"}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">
          {revealed ? "Monday revealed: compare the open with what the weekend showed." : `What did the weekend show by ${observationLabel}? Monday is hidden.`}
        </p>
        <RevealMonday revealed={revealed} onReveal={() => setRevealed(true)} onHide={() => setRevealed(false)} openLabel={openLabel} />
      </div>
      <div className="relative -mx-4 sm:mx-0">
      {moreRight ? (
        <p data-testid="board-scroll-hint" className="px-4 pb-1 text-[11px] text-muted sm:px-0">
          Swipe sideways for more columns →
        </p>
      ) : null}
      <div ref={scroller} onScroll={measure} data-testid="board-scroll" className="overflow-x-auto sm:rounded-lg sm:border sm:border-border">
        <table className="w-full min-w-[44rem] border-collapse text-sm">
          <thead className="border-b border-border bg-surface">
            <tr>
              <th scope="col" className={`${th} max-lg:sticky max-lg:left-0 max-lg:z-10 max-lg:bg-surface`}>
                Ticker
              </th>
              <th scope="col" className={th}>
                Fri close <span className="normal-case tracking-normal">(C_fri)</span>
              </th>
              <th scope="col" className={th}>
                Weekend <span className="normal-case tracking-normal">(P_obs)</span>
              </th>
              <th scope="col" className={th} title="m: how far the weekend price sits from Friday's close">
                vs Fri close <span className="normal-case tracking-normal">(m)</span>
              </th>
              <th scope="col" className={th}>
                Pool reserve <span className="normal-case tracking-normal">today</span>
              </th>
              <th scope="col" className={th} title="Age of the last trade behind the weekend price">
                Last trade <span className="normal-case tracking-normal">age</span>
              </th>
              {revealed ? (
                <>
                  <th scope="col" className={`${th} bg-accent/5`}>
                    Mon open <span className="normal-case tracking-normal">(O_mon)</span>
                  </th>
                  <th scope="col" className={`${th} bg-accent/5`}>
                    Gap <span className="normal-case tracking-normal">(g)</span>
                  </th>
                  <th scope="col" className={`${th} bg-accent/5`}>
                    Weekend → Mon <span className="normal-case tracking-normal">(r)</span>
                  </th>
                </>
              ) : (
                <th scope="col" className={th}>
                  Monday
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <Fragment key={r.ticker}>
                <tr
                  data-testid={`board-row-${r.ticker}`}
                  data-extreme={r.extremeEvent ? "true" : "false"}
                  className={`border-b border-border/60 ${r.extremeEvent ? "bg-warn/[0.04]" : ""}`}
                >
                  <th scope="row" className={`${td} max-lg:sticky max-lg:left-0 max-lg:z-10 max-lg:bg-background text-left font-normal`}>
                    <Link href={`/t/${r.ticker}`} className="font-mono font-semibold text-foreground hover:text-accent">
                      {r.ticker}
                    </Link>
                    <div className="hidden text-[11px] leading-tight text-muted sm:block">{r.underlying}</div>
                    {r.usable ? (
                      <Link
                        href={ticketHref(r.ticker, weekendId, observationId)}
                        data-testid={`paper-ticket-${r.ticker}`}
                        className="mt-0.5 inline-block whitespace-nowrap rounded border border-accent/50 px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/10"
                      >
                        Paper ticket
                      </Link>
                    ) : null}
                    {r.extremeEvent ? (
                      <span
                        data-testid="extreme-event-badge"
                        title={r.extremeEvent.label}
                        className="mt-1 inline-block whitespace-nowrap rounded border border-warn/40 bg-warn/10 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-warn"
                      >
                        {r.extremeEvent.badge}
                      </span>
                    ) : null}
                  </th>
                  <td className={`${td} tabular font-mono`}>
                    {formatPrice(r.cFri)}
                    {r.cFriAt ? <div className="text-[11px] text-muted">{etClock(r.cFriAt)}</div> : null}
                  </td>
                  <td className={`${td} tabular font-mono`}>
                    {formatPrice(r.pObs)}
                    {r.pObsAt ? <div className="text-[11px] text-muted">{etClock(r.pObsAt)}</div> : null}
                  </td>
                  <td className={td}>
                    {r.usable || r.m !== null ? <Pct value={r.m} check={r.checks.m} label={`${r.ticker} m`} /> : <span className="text-muted">n/a</span>}
                  </td>
                  <td className={`${td} tabular font-mono`}>
                    {formatUsd(r.reserveUsdToday, { compact: true })}
                    {r.pool ? (
                      <div className="text-[11px] text-muted" title={r.pool.address}>
                        {r.pool.dex ?? shortHash(r.pool.address)}
                        {r.pool.fallback ? " · fallback pool" : ""}
                      </div>
                    ) : null}
                  </td>
                  <td className={`${td} tabular font-mono`}>
                    <span title="Age of the last traded 5-minute candle behind the weekend price (P_obs)">{formatAge(r.pObsAgeMin)}</span>
                  </td>
                  {revealed ? (
                    <>
                      <td className={`${td} tabular bg-accent/5 font-mono`}>{formatPrice(r.oMon)}</td>
                      <td className={`${td} bg-accent/5`}>
                        <Pct value={r.g} check={r.checks.g} label={`${r.ticker} g`} />
                      </td>
                      <td className={`${td} min-w-[10rem] bg-accent/5`}>
                        <Pct value={r.r} check={r.checks.r} label={`${r.ticker} r`} />
                        {r.usable && r.cost ? (
                          <div data-testid="cost-tiers" className="mt-1.5">
                            <CostHeadline cost={r.cost} />
                            <button
                              type="button"
                              data-testid={`cost-toggle-${r.ticker}`}
                              aria-expanded={openCost.has(r.ticker)}
                              aria-controls={`cost-detail-${r.ticker}`}
                              onClick={() => toggleCost(r.ticker)}
                              className="mt-0.5 text-[11px] text-accent underline decoration-dotted underline-offset-2 hover:text-foreground"
                            >
                              {openCost.has(r.ticker) ? "hide costs by trade size" : "costs by trade size"}
                            </button>
                          </div>
                        ) : r.usable ? (
                          <p data-testid="cost-none" className="mt-1.5 text-[11px] text-muted">
                            Cost: no trades recorded for this weekend.
                          </p>
                        ) : null}
                      </td>
                    </>
                  ) : (
                    <td className={`${td} text-muted`} aria-label="Hidden until Reveal Monday">
                      <span className="select-none font-mono tracking-widest">• • •</span>
                    </td>
                  )}
                </tr>
                {revealed && r.usable && r.cost && openCost.has(r.ticker) ? (
                  <tr id={`cost-detail-${r.ticker}`} className="border-b border-border/60 bg-accent/[0.03]">
                    <td colSpan={9} className="p-0">
                      <div className="sticky left-0 box-border px-3 pb-3 pt-1" style={viewW ? { width: viewW } : undefined}>
                        <p className="mb-1 text-xs font-medium">
                          {r.ticker}: observed trading cost by trade size <span className="font-normal text-muted">({r.cost.windowLabel ?? "weekend window"})</span>
                        </p>
                        <CostDetail ticker={r.ticker} cost={r.cost} />
                      </div>
                    </td>
                  </tr>
                ) : null}
                {!r.usable || r.extremeEvent || r.coverageNote ? (
                  <tr className="border-b border-border/60">
                    <td colSpan={revealed ? 9 : 7} className="p-0 text-xs leading-relaxed text-muted">
                      <div className="sticky left-0 box-border px-3 pb-2.5" style={viewW ? { width: viewW } : undefined}>
                      {!r.usable && r.exclusionLabels.length ? (
                        <p className="text-warn">Excluded from statistics: {r.exclusionLabels.join("; ")}.</p>
                      ) : null}
                      {r.extremeEvent ? (
                        <p>
                          <span className="text-warn">{r.extremeEvent.badge}:</span> {r.extremeEvent.label}{" "}
                          <a
                            href={r.extremeEvent.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-accent underline decoration-dotted underline-offset-2 hover:text-foreground"
                          >
                            {r.extremeEvent.sourceTitle}
                          </a>
                        </p>
                      ) : null}
                      {r.coverageNote ? <p>{r.coverageNote}</p> : null}
                      </div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {moreRight ? (
        <div
          aria-hidden="true"
          data-testid="board-scroll-fade"
          className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-background to-transparent sm:rounded-r-lg"
        />
      ) : null}
      </div>
    </div>
  );
}
