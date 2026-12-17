"use client";

// Risk card of the weekend ticket (B2), in dollars and placed above the historical result: how much of the ticket's
// size was lost in the bad weekends on record. P5 ("1 weekend in 20 ended worse") and the worst recorded weekend with
// its date, after observed costs when the size has them and before costs otherwise. Every figure has <Verify>.
import { Verify } from "@/components/Verify";
import type { ApiReceipt, VerifySourceSummary } from "@/lib/api/types";
import type { Ticket } from "@/lib/ticket/ticket";
import { riskVerification } from "@/lib/ticket/verify";
import { NOT_ENOUGH_TRADES, formatSignedUsd } from "@/lib/ui/cost";
import { formatPct } from "@/lib/ui/format";
import { receiptsFor } from "@/lib/ui/verify";

type Props = { ticket: Ticket; sources: VerifySourceSummary[]; receipts: readonly ApiReceipt[] };

const pct = (x: number | null) => (x === null ? "—" : formatPct(x, { digits: 2, signed: true }));

function Line({ label, usd, value, ticket, kind, sources, receipts, big }: {
  label: string;
  usd: number | null;
  value: number | null;
  ticket: Ticket;
  kind: "p5_net" | "p5_gross" | "worst";
  sources: VerifySourceSummary[];
  receipts: readonly ApiReceipt[];
  big?: boolean;
}) {
  const v = usd === null ? null : riskVerification(ticket, kind, sources);
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="flex items-center gap-1.5">
        {usd === null ? (
          <span className="text-sm text-muted">{NOT_ENOUGH_TRADES}</span>
        ) : (
          <>
            <span className={`tabular font-mono ${big ? "text-2xl font-semibold" : "text-base"} ${usd < 0 ? "text-down" : "text-up"}`}>{formatSignedUsd(usd)}</span>
            <span className="tabular font-mono text-xs text-muted">({pct(value)})</span>
            {v ? <Verify verification={v} receipts={receiptsFor(v, receipts)} label={`Verify: ${label}`} /> : null}
          </>
        )}
      </dd>
    </div>
  );
}

export function RiskCard({ ticket, sources, receipts }: Props) {
  const r = ticket.risk;
  const hasNet = r.p5_net_usd !== null;
  return (
    <section data-testid="ticket-risk" aria-label="Risk in dollars" className="space-y-2 rounded-md border border-border bg-background/60 p-3">
      <header>
        <h4 className="text-sm font-semibold">Risk in dollars on {formatSignedUsd(ticket.size_usd)}</h4>
        <p className="text-xs text-muted">
          What this ticket would have lost in the bad weekends on record (n = {r.n} other weekends
          {hasNet ? `; ${r.n_net} with an observed cost for ${ticket.bucket_label}` : ""}). Historical, not a prediction.
        </p>
      </header>
      {r.n === 0 ? (
        <p className="text-sm text-muted">No other recorded weekend with a result.</p>
      ) : (
        <dl className="space-y-1.5">
          <Line label="1 weekend in 20 ended worse than (P5), after costs" usd={r.p5_net_usd} value={r.p5_net} ticket={ticket} kind="p5_net" sources={sources} receipts={receipts} big />
          <Line label="1 weekend in 20 ended worse than (P5), before costs" usd={r.p5_gross_usd} value={r.p5_gross} ticket={ticket} kind="p5_gross" sources={sources} receipts={receipts} />
          {r.worst ? (
            <Line
              label={`Worst recorded weekend: ${r.worst.weekend_id}${r.worst.net_usd === null ? " (before costs)" : " (after costs)"}`}
              usd={r.worst.net_usd ?? r.worst.gross_usd}
              value={r.worst.net ?? r.worst.gross}
              ticket={ticket}
              kind="worst"
              sources={sources}
              receipts={receipts}
              big
            />
          ) : null}
        </dl>
      )}
      <p className="text-[11px] text-muted">
        {r.n_losing} of {r.n} weekends lost money before costs.{r.small_sample ? " Small sample: fewer than 20 weekends." : ""} Monday can gap further than any weekend recorded.
      </p>
    </section>
  );
}
