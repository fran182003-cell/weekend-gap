"use client";

// Weekend ticket (B2), on the ticker page. A paper ticket for one recorded weekend: ticker, side, size →
// the observed cost to trade that size, how weekends with a similar |m| ended (with n), the risk in dollars above
// that result, and "Reveal Monday", which settles the ticket (before and after costs). The ticket itself is built by
// the pure `buildTicket` (lib/ticket/ticket.ts); this component only collects the inputs and words the result.
// "Export JSON" saves the ticket, its sha256, the settlement (if revealed) and the receipts behind it; with the optional
// devnet commit (C2, components/PaperTicket.tsx) it also carries the devnet transaction whose memo is that sha256.
import { useEffect, useMemo, useState } from "react";

import { Attribution } from "@/components/Attribution";
import { PaperTicket, type TxClusterStatus } from "@/components/PaperTicket";
import { RiskCard } from "@/components/RiskCard";
import { Verify } from "@/components/Verify";
import type { ApiReceipt, Verification, VerifySourceSummary } from "@/lib/api/types";
import {
  SIDE_LABEL,
  buildTicket,
  parseTicketSize,
  settleTicket,
  ticketDigest,
  ticketExport,
  type DevnetMemoRef,
  type LegView,
  type TicketReceipt,
  type TicketWeekend,
  type TypicalCosts,
} from "@/lib/ticket/ticket";
import { bandVerification, settlementVerification } from "@/lib/ticket/verify";
import { BELOW_RESOLUTION, NOT_ENOUGH_TRADES, costLabel, formatSignedUsd } from "@/lib/ui/cost";
import { formatPct, shortHash } from "@/lib/ui/format";
import { receiptsFor } from "@/lib/ui/verify";
import type { TicketSide } from "@/lib/gap/cost";

type Props = {
  ticker: string;
  observation: string;
  observationLabel: string;
  snapshotDate: string | null;
  weekendId: string | null;
  weekendLabel: string | null;
  weekends: TicketWeekend[];
  typical: TypicalCosts | null;
  /** Recorded responses behind the ticker's weekend statistics (for the Verify of aggregates). */
  sources: VerifySourceSummary[];
  /** Verification of the ticket weekend's cost figures (`cost.<window>.<size>`) and of the typical ones (`typical.<window>.<size>`). */
  verify: Record<string, Verification>;
  receipts: ApiReceipt[];
  /** Ids of the receipts that go into the exported file (the weekend's prices and trade pages). */
  exportReceiptIds: string[];
  /** Cluster of the optional devnet memo (C2): devnet, or why it is disabled. */
  txCluster: TxClusterStatus;
};

const SIZES = [500, 2_500, 10_000, 50_000];
const pct = (x: number | null, digits = 2) => (x === null ? "—" : formatPct(x, { digits, signed: true }));
const tone = (x: number | null) => (x === null ? "text-muted" : x > 0 ? "text-up" : x < 0 ? "text-down" : "");

function legText(l: LegView): string {
  if (l.status === "not_enough_trades") return NOT_ENOUGH_TRADES;
  if (l.status === "below_resolution") return BELOW_RESOLUTION;
  return costLabel(l.cost);
}

function legOrigin(l: LegView): string {
  if (l.status === "not_enough_trades") {
    return l.typical_n > 0 ? `only ${l.typical_n} weekends had enough trades of this size (3 needed)` : "no weekend had enough trades of this size";
  }
  if (l.source === "this_weekend") return `this weekend's trades, n = ${l.n_trades ?? "?"}`;
  return `ticker median over n = ${l.n_weekends ?? "?"} weekends`;
}

function CostBox({ title, leg, verification, receipts, testid }: { title: string; leg: LegView; verification: Verification | undefined; receipts: readonly ApiReceipt[]; testid: string }) {
  return (
    <div data-testid={testid} className="rounded-md border border-border bg-background/60 p-3">
      <p className="text-xs text-muted">{title}</p>
      <p className="flex flex-wrap items-center gap-1.5">
        <span className={`tabular font-mono ${leg.status === "ok" ? "text-lg" : "text-sm"} ${leg.cost === null ? "text-muted" : ""}`}>{legText(leg)}</span>
        {leg.cost !== null && verification ? <Verify verification={verification} receipts={receiptsFor(verification, receipts)} label={`Verify: ${title}`} /> : null}
      </p>
      <p className="text-[11px] text-muted">{legOrigin(leg)}</p>
      {leg.typical_cost !== null && leg.source === "this_weekend" ? (
        <p className="text-[11px] text-muted">
          typical {costLabel(leg.typical_cost)} (median, n = {leg.typical_n})
        </p>
      ) : null}
    </div>
  );
}

export function Ticket({ ticker, observation, observationLabel, snapshotDate, weekendId, weekendLabel, weekends, typical, sources, verify, receipts, exportReceiptIds, txCluster }: Props) {
  // Default side: the one this weekend offers (a discount to Friday's close → buy it; a premium → sell it).
  const [side, setSide] = useState<TicketSide>(() => {
    const m = weekends.find((w) => w.id === weekendId)?.m ?? null;
    return m !== null && m > 0 ? "sell_weekend" : "buy_weekend";
  });
  const [sizeText, setSizeText] = useState("500");
  const [revealed, setRevealed] = useState(false);
  const [digest, setDigest] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [devnetMemo, setDevnetMemo] = useState<DevnetMemoRef | null>(null);

  const size = parseTicketSize(sizeText);
  const ticket = useMemo(
    () => (size === null ? null : buildTicket({ ticker, side, sizeUsd: size, weekends, weekendId, typical, observation, snapshotDate })),
    [ticker, side, size, weekends, weekendId, typical, observation, snapshotDate],
  );
  const settlement = useMemo(() => (ticket && revealed ? settleTicket(ticket, weekends, typical) : null), [ticket, revealed, weekends, typical]);

  // Changing the ticket hides Monday again: the ticket is committed before the reveal.
  const changeSide = (s: TicketSide) => {
    setSide(s);
    setRevealed(false);
  };
  const changeSize = (t: string) => {
    setSizeText(t);
    setRevealed(false);
  };

  useEffect(() => {
    let live = true;
    if (ticket) {
      ticketDigest(ticket).then((h) => {
        if (live) setDigest(h);
      });
    }
    return () => {
      live = false;
      setDigest(null);
    };
  }, [ticket]);

  async function exportJson() {
    if (!ticket) return;
    try {
      setExportError(null);
      const ids = new Set(exportReceiptIds);
      const list: TicketReceipt[] = receipts
        .filter((r) => ids.has(r.id))
        .map((r) => ({ id: r.id, endpoint: r.endpoint, params: r.params, fetched_at: r.fetched_at, sha256: r.sha256, ...(r.status !== undefined ? { status: r.status } : {}), ...(r.origin ? { origin: r.origin } : {}) }));
      const file = await ticketExport(ticket, settlement, list, devnetMemo);
      const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `weekend-gap-ticket-${ticker}-${weekendId ?? "none"}-${side === "buy_weekend" ? "buy" : "sell"}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "The file could not be created.");
    }
  }

  const costsMeasured = observation === "sun19";
  const w = ticket?.weekend ?? null;
  const entryKey = ticket?.bucket ? `${ticket.cost.entry.source === "this_weekend" ? "cost" : "typical"}.weekend.${ticket.bucket}` : "";
  const exitKey = ticket?.bucket ? `typical.monday_open.${ticket.bucket}` : "";
  const settleSources = sources;
  const settleIds = exportReceiptIds;

  const btn = (active: boolean) =>
    `rounded-md border px-3 py-1.5 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${active ? "border-accent bg-accent/15 text-accent" : "border-border text-muted hover:text-foreground"}`;

  return (
    <section id="ticket" data-testid="ticket" aria-labelledby="ticket-title" className="space-y-3 rounded-lg border border-accent/40 bg-surface/50 p-3 sm:space-y-4 sm:p-4">
      <header className="space-y-1">
        <h2 id="ticket-title" className="text-lg font-semibold">
          Weekend ticket · {ticker}
        </h2>
        <p className="max-w-3xl text-sm text-muted">
          Pick a side and a size for {weekendLabel ? `the weekend of ${weekendLabel}` : "this weekend"} (weekend price at {observationLabel}).
          <span className="hidden sm:inline"> See what it costs to trade that size, how weekends like this one ended and how much you could lose, then reveal Monday.</span> Paper only: no order is sent.
        </p>
      </header>

      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <fieldset className="space-y-1">
          <legend className="text-xs text-muted">Side</legend>
          <div className="flex flex-wrap gap-2">
            {(["buy_weekend", "sell_weekend"] as const).map((s) => (
              <button key={s} type="button" data-testid={s === "buy_weekend" ? "ticket-side-buy" : "ticket-side-sell"} aria-pressed={side === s} onClick={() => changeSide(s)} className={btn(side === s)}>
                {SIDE_LABEL[s]}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-muted">{side === "buy_weekend" ? "Buy at the weekend price, sell at the Monday open." : "Sell the units worth your size at the weekend price, buy the same units back at the Monday open (dollar P&L: if Monday opens higher, you lose)."}</p>
        </fieldset>
        <div className="space-y-1">
          <label htmlFor="ticket-size" className="block text-xs text-muted">
            Size (USD)
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-md border border-border bg-background px-2">
              <span className="text-muted">$</span>
              <input
                id="ticket-size"
                data-testid="ticket-size"
                inputMode="decimal"
                value={sizeText}
                onChange={(e) => changeSize(e.target.value)}
                aria-invalid={size === null}
                aria-describedby="ticket-size-help"
                className="tabular w-28 bg-transparent px-1.5 py-1.5 font-mono text-sm outline-none"
              />
            </div>
            {SIZES.map((s) => (
              <button key={s} type="button" onClick={() => changeSize(String(s))} className={btn(size === s)} aria-pressed={size === s}>
                {formatSignedUsd(s)}
              </button>
            ))}
          </div>
          <p id="ticket-size-help" className={`text-[11px] ${size === null ? "text-danger" : "text-muted"}`}>
            {size === null ? "Enter an amount above $0 (for example 2500)." : `Size tier: ${ticket?.bucket_label}`}
          </p>
        </div>
      </div>

      {!ticket ? null : (
        <>
          {!costsMeasured ? (
            <p role="note" data-testid="ticket-cost-note" className="rounded border border-warn/40 bg-warn/5 px-3 py-2 text-xs text-warn">
              The costs below are the ticker&apos;s typical costs (median over its recorded weekends). The costs observed in this weekend&apos;s own trades only exist at Sunday 19:00 ET, and the weekend price here is at {observationLabel}.
            </p>
          ) : null}

          {/* 1. Cost to trade it. */}
          <div className="space-y-2" data-testid="ticket-cost">
            <h3 className="text-sm font-semibold">1. What it costs to trade {formatSignedUsd(ticket.size_usd)} (observed)</h3>
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="rounded-md border border-border bg-background/60 p-3">
                <p className="text-xs text-muted">Weekend move m, at the weekend price</p>
                <p className={`tabular font-mono text-lg ${tone(w?.m ?? null)}`}>{pct(w?.m ?? null)}</p>
                <p className="text-[11px] text-muted">
                  {w?.m_side_fits ? (side === "buy_weekend" ? "a discount to Friday's close" : "a premium to Friday's close") : side === "buy_weekend" ? "not a discount: m ≥ 0" : "not a premium: m ≤ 0"}
                </p>
                {w?.executable_move !== null && w?.executable_move !== undefined ? (
                  <p data-testid="executable-move" className="text-[11px] text-muted">
                    after the entry cost: <span className="tabular font-mono">{pct(w.executable_move)}</span>
                  </p>
                ) : null}
              </div>
              <CostBox testid="ticket-cost-entry" title="Cost in (weekend price)" leg={ticket.cost.entry} verification={verify[entryKey]} receipts={receipts} />
              <CostBox testid="ticket-cost-exit" title="Cost out (Monday open, typical)" leg={ticket.cost.exit} verification={verify[exitKey]} receipts={receipts} />
              <div className="rounded-md border border-border bg-background/60 p-3">
                <p className="text-xs text-muted">Round trip</p>
                <p className={`tabular font-mono text-lg ${ticket.cost.round_trip === null ? "text-muted" : ""}`}>
                  {ticket.cost.round_trip === null ? NOT_ENOUGH_TRADES : formatPct(ticket.cost.round_trip, { digits: 3 })}
                </p>
                {ticket.cost.round_trip !== null ? <p className="tabular text-[11px] text-muted">≈ {formatSignedUsd(ticket.cost.round_trip * ticket.size_usd)} on this size</p> : null}
              </div>
            </div>
            {ticket.cost.largest_trade_usd !== null ? (
              <p className={`text-[11px] ${ticket.cost.size_vs_largest_trade !== null && ticket.cost.size_vs_largest_trade > 1 ? "text-warn" : "text-muted"}`}>
                The pool&apos;s largest trade in this weekend&apos;s Sunday window was {formatSignedUsd(ticket.cost.largest_trade_usd)}
                {ticket.cost.size_vs_largest_trade !== null && ticket.cost.size_vs_largest_trade > 1
                  ? `: your size is ${ticket.cost.size_vs_largest_trade.toFixed(1)} times larger, so the cost above is not a measurement of a trade this big.`
                  : "."}
              </p>
            ) : null}
            <details className="text-[11px] text-muted">
              <summary className="cursor-pointer">How the cost is measured</summary>
              <p className="mt-1">
                Observed from real swaps in the measured pool (GeckoTerminal trades via CoinGecko); the pool fee and the price impact are inside the figure. A cost of
                “{BELOW_RESOLUTION}” means trades cannot show a cost above their own noise. Monday&apos;s cost is not known when the ticket is placed: the typical one is used.
              </p>
            </details>
            <Attribution kind="onchain" note="weekend candles and swaps behind the ticket" />
          </div>

          {/* 2. Risk, above the result. */}
          <RiskCard ticket={ticket} sources={sources} receipts={receipts} />

          {/* 3. Result of similar weekends. */}
          <details className="space-y-2 rounded-lg border border-border/60 p-3" data-testid="ticket-history">
            <summary className="cursor-pointer text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
              3. How weekends with a similar |m| ended ({side === "buy_weekend" ? "discounts" : "premiums"}, n = {ticket.history.n} other weekends)
              <span className="ml-2 text-xs font-normal text-muted">(show the table)</span>
            </summary>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[40rem] border-collapse text-left text-sm">
                <caption className="sr-only">Result of past weekends by size of the weekend move, before and after costs</caption>
                <thead className="bg-surface font-mono text-[11px] uppercase tracking-wider text-muted">
                  <tr>
                    <th scope="col" className="px-3 py-2">|m|</th>
                    <th scope="col" className="px-3 py-2">weekends</th>
                    <th scope="col" className="px-3 py-2">Monday better</th>
                    <th scope="col" className="px-3 py-2">median before cost</th>
                    <th scope="col" className="px-3 py-2">median after cost</th>
                    <th scope="col" className="px-3 py-2">worst</th>
                  </tr>
                </thead>
                <tbody>
                  {ticket.history.bands.map((b) => {
                    const vg = bandVerification(ticket, b, "gross", sources);
                    const vn = bandVerification(ticket, b, "net", sources);
                    return (
                      <tr key={b.id} data-testid={`band-${b.id}`} data-current={b.current ? "true" : "false"} className={`border-t border-border/70 align-top ${b.current ? "bg-accent/10" : ""}`}>
                        <th scope="row" className="whitespace-nowrap px-3 py-2 font-mono font-normal">
                          {b.label}
                          {b.current ? <span className="ml-2 rounded border border-accent/50 px-1 text-[10px] uppercase text-accent">this weekend</span> : null}
                        </th>
                        <td className="tabular px-3 py-2 font-mono">
                          n = {b.n}
                          {b.n > 0 && b.small_sample ? <span className="block text-[10px] text-warn">small sample</span> : null}
                        </td>
                        <td className="tabular px-3 py-2 font-mono">{b.n === 0 ? "—" : `${b.n_positive} of ${b.n}`}</td>
                        <td className="px-3 py-2">
                          {b.median_gross === null ? (
                            <span className="text-muted">—</span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5">
                              <span className={`tabular font-mono ${tone(b.median_gross)}`}>{pct(b.median_gross)}</span>
                              {vg ? <Verify verification={vg} receipts={receiptsFor(vg, receipts)} label={`Verify: median before cost, |m| ${b.label}`} /> : null}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          {b.n === 0 ? (
                            <span className="text-muted">—</span>
                          ) : b.median_net === null ? (
                            <span className="text-muted">{NOT_ENOUGH_TRADES}</span>
                          ) : (
                            <span className="inline-flex flex-col gap-0.5">
                              <span className="inline-flex items-center gap-1.5">
                                <span className={`tabular font-mono ${tone(b.median_net)}`}>{pct(b.median_net)}</span>
                                {vn ? <Verify verification={vn} receipts={receiptsFor(vn, receipts)} label={`Verify: median after cost, |m| ${b.label}`} /> : null}
                              </span>
                              <span className="text-[10px] text-muted">n = {b.n_net} of {b.n}</span>
                            </span>
                          )}
                        </td>
                        <td className="tabular px-3 py-2 font-mono text-xs">{b.worst_gross ? `${pct(b.worst_gross.value)} (${b.worst_gross.weekend_id})` : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-muted">
              Every other recorded weekend where the weekend price sat {side === "buy_weekend" ? "below" : "above"} Friday&apos;s close, grouped by the size of that move.
              {w && !w.m_side_fits ? " This weekend does not match the side: no row is highlighted." : ""} “Monday better” counts weekends where the Monday open beat the weekend price for this side.
              Weekends are not independent (the same market moves them together).
            </p>
          </details>

          {/* 4. Reveal Monday. */}
          <div className="space-y-2" data-testid="ticket-settle">
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="text-sm font-semibold">4. Settle with Monday&apos;s open</h3>
              {weekendId ? (
                revealed ? (
                  <button type="button" data-testid="ticket-hide-monday" onClick={() => setRevealed(false)} className={btn(false)}>
                    Hide Monday
                  </button>
                ) : (
                  <button type="button" data-testid="ticket-reveal-monday" onClick={() => setRevealed(true)} className="rounded-md bg-accent px-3 py-1.5 text-sm font-semibold text-background shadow-sm hover:bg-accent/85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                    Reveal Monday
                  </button>
                )
              ) : null}
            </div>
            {settlement ? (
              <div data-testid="ticket-settlement" className="grid gap-3 sm:grid-cols-3">
                {(["gross", "net"] as const).map((kind) => {
                  const value = kind === "gross" ? settlement.gross : settlement.net;
                  const usd = kind === "gross" ? settlement.gross_usd : settlement.net_usd;
                  const v = settlementVerification(ticket, settlement, kind, settleIds, settleSources);
                  return (
                    <div key={kind} className="rounded-md border border-border bg-background/60 p-3">
                      <p className="text-xs text-muted">{kind === "gross" ? "Result before costs" : "Result after observed costs"}</p>
                      {value === null || usd === null ? (
                        <p data-testid={`settle-${kind}`} className="text-sm text-muted">
                          {NOT_ENOUGH_TRADES}
                          <span className="block text-[11px]">no cost for {ticket.bucket_label} on this weekend: no number is shown</span>
                        </p>
                      ) : (
                        <p data-testid={`settle-${kind}`} className="flex flex-wrap items-baseline gap-x-2">
                          <span className={`tabular font-mono text-2xl font-semibold ${tone(usd)}`}>{formatSignedUsd(usd, { signed: true })}</span>
                          <span className="tabular font-mono text-sm text-muted">({pct(value)})</span>
                          {v ? <Verify verification={v} receipts={receiptsFor(v, receipts)} label={`Verify: ticket result ${kind === "gross" ? "before" : "after"} costs`} /> : null}
                        </p>
                      )}
                    </div>
                  );
                })}
                <div className="rounded-md border border-border bg-background/60 p-3 text-xs text-muted">
                  <p>
                    Monday open O_mon: <span className="tabular font-mono text-foreground">{settlement.o_mon === null ? "n/a" : `$${settlement.o_mon.toFixed(2)}`}</span>
                  </p>
                  <p>cost in: {costLabel(settlement.entry_cost)}</p>
                  <p>
                    cost out: {legText(settlement.exit)} ({legOrigin(settlement.exit)})
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted">{weekendId ? "Monday is hidden. Decide first, then reveal it." : "No weekend is selected."}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-border/60 pt-3">
            <button type="button" data-testid="ticket-export" onClick={exportJson} className={btn(false)}>
              Export ticket JSON
            </button>
            <p className="text-[11px] text-muted">
              Ticket sha256: <code data-testid="ticket-digest" title={digest ?? ""}>{digest ? shortHash(digest, 10, 6) : "…"}</code> · the file holds the ticket, this hash, the
              settlement once revealed and the receipts (endpoint, params, fetched_at, sha256) of the weekend&apos;s prices and trades.
            </p>
            {exportError ? <p role="alert" className="text-xs text-danger">{exportError}</p> : null}
          </div>

          {/* 5. Optional commit of the ticket hash in a devnet memo (C2). */}
          <PaperTicket
            ticker={ticker}
            observation={observation}
            ticket={ticket}
            digest={digest}
            weekends={weekends}
            typical={typical}
            cluster={txCluster}
            onCommitted={setDevnetMemo}
          />
        </>
      )}
    </section>
  );
}
