// Every recorded weekend of one ticker (A9), newest first: excluded weekends stay in the table with their reason,
// the extreme event carries its badge, weekends measured on a fallback pool are marked, and the strict criterion is
// shown where it differs. Server component; <Verify> buttons are client islands (only rows the API verified).

import Link from "next/link";

import type { ApiReceipt, WeekendRow } from "@/lib/api/types";
import { weekendFor } from "@/lib/gap/calendar";
import { formatPct, formatUsd, formatWeekendRange, shortHash } from "@/lib/ui/format";
import { receiptsFor, shortExclusionLabel } from "@/lib/ui/verify";
import { CostTiers } from "./CostTiers";
import { Verify } from "./Verify";
import { rowCostSummary } from "@/lib/ui/cost";

type Props = {
  rows: WeekendRow[];
  receipts: readonly ApiReceipt[];
  selected: string | null;
  hrefFor: (weekendId: string) => string;
};

function pct(x: number | null): string {
  return x === null ? "—" : formatPct(x, { digits: 2, signed: true });
}

function tone(x: number | null): string {
  if (x === null) return "text-muted";
  return x > 0 ? "text-up" : x < 0 ? "text-down" : "";
}

function Badge({ children, kind, title }: { children: string; kind: "event" | "fallback" | "info" | "excluded"; title?: string }) {
  const cls = {
    event: "border-warn/60 bg-warn/15 text-warn",
    fallback: "border-accent/40 bg-accent/10 text-accent",
    info: "border-border text-muted",
    excluded: "border-danger/40 bg-danger/10 text-danger",
  }[kind];
  return (
    <span title={title} className={`inline-block whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide ${cls}`}>
      {children}
    </span>
  );
}

export function WeekendHistoryTable({ rows, receipts, selected, hrefFor }: Props) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table data-testid="weekend-table" className="w-full min-w-[60rem] border-collapse text-sm">
        <caption className="sr-only">Every recorded weekend, newest first, including excluded ones with their reason</caption>
        <thead className="bg-surface text-left font-mono text-[11px] uppercase tracking-wider text-muted">
          <tr>
            <th scope="col" className="sticky left-0 z-10 bg-surface px-3 py-2">Weekend</th>
            <th scope="col" className="px-3 py-2">Status</th>
            <th scope="col" className="px-3 py-2 text-right" title="Friday close (onchain)">C_fri</th>
            <th scope="col" className="px-3 py-2 text-right" title="Weekend price at the observation time">P_obs</th>
            <th scope="col" className="px-3 py-2 text-right" title="Monday open (onchain)">O_mon</th>
            <th scope="col" className="px-3 py-2 text-right" title="m = P_obs / C_fri − 1">m</th>
            <th scope="col" className="px-3 py-2 text-right" title="g = O_mon / C_fri − 1">g</th>
            <th scope="col" className="px-3 py-2 text-right" title="r = O_mon / P_obs − 1: buy at the weekend price, sell at the Monday open. Below it, the result after the observed trading cost.">r (before / after cost)</th>
            <th scope="col" className="px-3 py-2">Pool</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const w = weekendFor(row.weekend_id);
            const isSelected = row.weekend_id === selected;
            const verifyG = row.verify.g;
            return (
              <tr
                key={row.weekend_id}
                data-testid="weekend-row"
                data-weekend={row.weekend_id}
                data-status={row.status}
                data-extreme={row.extreme_event ? "true" : "false"}
                aria-current={isSelected ? "true" : undefined}
                className={`border-t border-border/70 align-top ${isSelected ? "bg-accent/5" : row.status === "excluded" ? "text-muted" : ""}`}
              >
                <th scope="row" className={`sticky left-0 z-10 px-3 py-2 text-left font-normal ${isSelected ? "bg-[#151c22]" : "bg-background"}`}>
                  <Link href={hrefFor(row.weekend_id)} scroll={false} className="whitespace-nowrap text-foreground underline decoration-dotted underline-offset-2 hover:text-accent">
                    {formatWeekendRange(w.closeDate, w.openDate)}
                  </Link>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {row.extreme_event ? (
                      <Badge kind="event" title={row.extreme_event.label}>
                        {row.extreme_event.badge}
                      </Badge>
                    ) : null}
                    {w.long ? <Badge kind="info" title={w.holidays.map((h) => h.name).join(", ")}>Long weekend</Badge> : null}
                    {w.earlyClose ? <Badge kind="info" title="Friday session closed at 13:00 ET">Early close</Badge> : null}
                  </div>
                </th>
                <td className="px-3 py-2">
                  {row.status === "usable" ? (
                    <span className="text-xs">usable</span>
                  ) : (
                    <div className="space-y-1">
                      <Badge kind="excluded">{row.status}</Badge>
                      <ul className="text-xs text-muted">
                        {row.exclusions.map((r, i) => (
                          <li key={r} title={row.exclusion_labels[i]}>
                            {row.exclusion_labels[i] ?? shortExclusionLabel(r)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {row.strict ? (
                    <p className="mt-1 text-[11px] text-muted" title="Strict criterion: always the top-volume pool">
                      strict: {row.strict.status === "usable" ? `g ${pct(row.strict.metrics.g)}` : `excluded (${row.strict.exclusions.map(shortExclusionLabel).join(", ")})`}
                    </p>
                  ) : null}
                  {row.coverage_note ? <p className="mt-1 text-[11px] text-warn">{row.coverage_note}</p> : null}
                </td>
                <td className="tabular px-3 py-2 text-right font-mono">{row.points?.c_fri.price != null ? formatUsd(row.points.c_fri.price) : "—"}</td>
                <td className="tabular px-3 py-2 text-right font-mono">{row.points?.p_obs.price != null ? formatUsd(row.points.p_obs.price) : "—"}</td>
                <td className="tabular px-3 py-2 text-right font-mono">{row.points?.o_mon.price != null ? formatUsd(row.points.o_mon.price) : "—"}</td>
                <td className={`tabular px-3 py-2 text-right font-mono ${tone(row.metrics.m)}`}>{pct(row.metrics.m)}</td>
                <td className={`tabular px-3 py-2 text-right font-mono ${tone(row.metrics.g)}`}>
                  <span className="inline-flex items-center justify-end gap-1.5">
                    {verifyG ? (
                      <span data-testid="figure" data-verify={verifyG.id} className="inline-flex items-center gap-1.5">
                        <span>{pct(row.metrics.g)}</span>
                        <Verify verification={verifyG} receipts={receiptsFor(verifyG, receipts)} />
                      </span>
                    ) : (
                      pct(row.metrics.g)
                    )}
                  </span>
                </td>
                <td className="min-w-[14rem] px-3 py-2 text-right">
                  <span className={`tabular font-mono ${tone(row.metrics.r)}`}>{pct(row.metrics.r)}</span>
                  {row.status === "usable" ? (
                    <CostTiers
                      ticker={row.ticker}
                      cost={rowCostSummary(row, receipts)}
                      verifyHint={isSelected ? undefined : "Select this weekend to verify the figures."}
                      className="mt-1 text-left"
                    />
                  ) : null}
                </td>
                <td className="px-3 py-2 text-xs">
                  {row.pool ? (
                    <div className="space-y-1">
                      <span className="font-mono text-muted" title={row.pool.address}>
                        {row.pool.dex ?? "pool"} {shortHash(row.pool.address, 4, 4)}
                      </span>
                      {row.pool.fallback ? (
                        <div>
                          <Badge kind="fallback" title={`The top-volume pool ${row.pool.top_pool ?? ""} had no recent trade at one of the three points`}>
                            Fallback pool
                          </Badge>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
