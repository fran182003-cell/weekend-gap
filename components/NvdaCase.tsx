// Front-page case (A8, docs/METHODOLOGY.md, section 7): NVDAx over the weekend of Nov 21–22, 2026.
// Server component. Every figure comes from cachedTicker (the internal API, served from the recorded snapshot);
// the only hand-written values are the instants to read (lib/ui/nvda-case.ts) and the sourced corporate facts
// (lib/gap/events.ts).
//
// m, g, r and the P95 figures carry <Verify> (V1); the hour-by-hour path points are read from the candles here, so
// they carry the receipts of those candle pages (ReceiptPopover).
import Link from "next/link";

import { Attribution } from "@/components/Attribution";
import { ReceiptPopover } from "@/components/ReceiptPopover";
import { Verify } from "@/components/Verify";
import { cacheLife } from "next/cache";

import { cachedTicker } from "@/lib/api/cached";
import { API_CACHE_SECONDS, type TickerResponse } from "@/lib/api/types";
import { nyWallClockToUtc } from "@/lib/gap/calendar";
import {
  etClock,
  figureCheck,
  formatPrice,
  formatUsd,
  maxVolumeCandle,
  pathPoints,
  rangeBetween,
  receiptViews,
  sparkline,
  type FigureCheck,
  type PathPoint,
} from "@/lib/ui/desk";
import { formatPct, formatUtcDate, formatUtcDateTime } from "@/lib/ui/format";
import {
  CASE_8K_ACCEPTED_ET,
  CASE_8K_INDEX_URL,
  CASE_PATH,
  CASE_PREOPEN_WINDOW,
  CASE_QUIET_WINDOW,
  CASE_TICKER,
  CASE_WEEKEND,
} from "@/lib/ui/nvda-case";

const sec = (p: { date: string; time: string }) => Math.floor(nyWallClockToUtc(p.date, p.time).getTime() / 1000);

function Check({ check, label }: { check: FigureCheck | null; label: string }) {
  if (!check) return null;
  return <Verify verification={check.verification} receipts={check.receipts} label={`Verify ${label}`} />;
}

function tone(v: number | null): string {
  if (v === null) return "text-muted";
  return v > 0 ? "text-up" : v < 0 ? "text-down" : "text-foreground";
}

export async function NvdaCase() {
  const res = await caseModel();
  if (!res.ok) {
    return (
      <section data-testid="nvda-case" className="rounded-lg border border-border bg-surface p-4 text-sm text-muted">
        {res.recorded
          ? `The featured ${CASE_TICKER} weekend is not in this recording (${res.message}).`
          : `The ${CASE_TICKER} case of Nov 20–23, 2026 appears here once a recording that covers that weekend exists.`}
      </section>
    );
  }
  return <NvdaCaseView model={res.model} />;
}

/**
 * Everything the case shows, as plain data, built once per cache period from the API response (the ~1 MB ticker
 * response stays on the server; the browser gets only these figures, the SVG path and the receipts each figure uses).
 * Cached so the front page prerenders (time-zone conversions happen here, not at request time).
 */
async function caseModel(): Promise<{ ok: true; model: CaseModel } | { ok: false; recorded: boolean; message: string }> {
  "use cache";
  cacheLife({ stale: API_CACHE_SECONDS, revalidate: API_CACHE_SECONDS, expire: 5 * API_CACHE_SECONDS });
  const res = await cachedTicker(CASE_TICKER, "sun19", CASE_WEEKEND);
  if (!res.ok) return { ok: false, recorded: res.body.error !== "no_snapshot", message: res.body.message };
  if (!res.body.detail) return { ok: false, recorded: true, message: "no weekend detail" };
  return { ok: true, model: buildCaseModel(res.body) };
}

type CaseModel = ReturnType<typeof buildCaseModel>;

function buildCaseModel(data: TickerResponse) {
  const detail = data.detail!;
  const row = detail.row;
  const measured = detail.series.find((s) => s.measured) ?? detail.series[0];
  const candles = measured?.candles ?? [];
  const cFri = row.points?.c_fri.price ?? null;
  const event = row.extreme_event;

  // Path points from the measured pool's 5-min candles; C_fri, P_obs and O_mon are the API's own points.
  const apiPoint: Record<string, "c_fri" | "p_obs" | "o_mon"> = { fri: "c_fri", sun: "p_obs", mon0930: "o_mon" };
  const path: PathPoint[] = pathPoints(candles, CASE_PATH, cFri).map((p) => {
    const k = apiPoint[p.id];
    const pt = k ? row.points?.[k] : undefined;
    if (!pt || pt.price === null) return p;
    return { ...p, price: pt.price, candle_at: pt.last_trade_at, age_min: pt.age_min, vs_c_fri: cFri ? pt.price / cFri - 1 : null };
  });
  const quiet = maxVolumeCandle(candles, sec(CASE_QUIET_WINDOW.from), sec(CASE_QUIET_WINDOW.until));

  // Two sparklines on the same scale idea (move vs C_fri): the whole weekend, and Monday 07:00–10:35 ET zoomed in.
  const tCloseSec = Date.parse(detail.weekend.t_close) / 1000;
  const tOpenSec = Date.parse(detail.weekend.t_open) / 1000;
  const newsSec = sec({ date: "2026-11-23", time: "08:55" });
  const sparkModel = (fromSec: number, untilSec: number) => {
    const sp = cFri ? sparkline(candles, fromSec, untilSec, cFri) : null;
    return sp
      ? { d: sp.d, width: sp.width, height: sp.height, baseY: sp.baseY, closedX0: sp.x(tCloseSec), closedX1: sp.x(tOpenSec), newsX: sp.x(newsSec), newsW: sp.x(newsSec + 300) - sp.x(newsSec) }
      : null;
  };
  const spark = sparkModel(sec({ date: "2026-11-20", time: "15:00" }), sec({ date: "2026-11-23", time: "10:35" }));
  const sparkMon = sparkModel(sec({ date: "2026-11-23", time: "07:00" }), sec({ date: "2026-11-23", time: "10:35" }));
  const seriesReceipts = receiptViews(measured?.receipt_ids ?? [], data.receipts);

  return {
    snapshotDate: data.snapshot_date,
    recordedAt: seriesReceipts[0]?.fetched_at ?? data.snapshot_date,
    metrics: row.metrics,
    event: event ? { badge: event.badge, label: event.label, source: event.sources[0] ?? null } : null,
    pool: row.pool ? { name: row.pool.name, dex: row.pool.dex } : null,
    path,
    newsCandle: path.find((p) => p.id === "mon0855")?.candle ?? null,
    quiet: quiet ? { volume: quiet[5], at: etClock(quiet[0] * 1000) } : null,
    preopen: rangeBetween(candles, sec(CASE_PREOPEN_WINDOW.from), sec(CASE_PREOPEN_WINDOW.until)),
    seriesReceipts,
    checks: {
      m: figureCheck(row.verify.m, data.receipts),
      g: figureCheck(row.verify.g, data.receipts),
      r: figureCheck(row.verify.r, data.receipts),
    },
    statAll: data.stats.default.all.g,
    statWithout: data.stats.default.withoutExtreme.g,
    p95All: figureCheck(data.stats.verify["default.all.g.p95"], data.receipts),
    p95Without: figureCheck(data.stats.verify["default.withoutExtreme.g.p95"], data.receipts),
    spark,
    sparkMon,
  };
}

function NvdaCaseView({ model }: { model: CaseModel }) {
  const { event, pool, path, newsCandle, quiet, preopen, seriesReceipts, checks, statAll, statWithout, p95All, p95Without, spark, sparkMon } = model;
  const source = event?.source ?? null;

  const headline: { key: "m" | "g" | "r"; label: string; hint: string }[] = [
    { key: "m", label: "Sunday 19:00 ET vs Friday close", hint: "m = P_obs / C_fri − 1" },
    { key: "g", label: "Monday 09:30 ET vs Friday close", hint: "g = O_mon / C_fri − 1" },
    { key: "r", label: "Monday 09:30 ET vs Sunday 19:00 ET", hint: "r = O_mon / P_obs − 1" },
  ];

  return (
    <section
      id="nvda-case"
      data-testid="nvda-case"
      aria-labelledby="nvda-case-title"
      className="overflow-hidden rounded-lg border border-border bg-surface"
    >
      <div className="border-b border-border px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-accent/15 px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-accent">
            Case study
          </span>
          {event ? (
            <span
              data-testid="extreme-event-badge"
              className="rounded border border-warn/40 bg-warn/10 px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider text-warn"
            >
              {event.badge}
            </span>
          ) : null}
          <span className="text-xs text-muted">Replay · recorded {model.snapshotDate ? formatUtcDate(model.snapshotDate) : "snapshot"}</span>
        </div>
        <h2 id="nvda-case-title" className="mt-2 text-xl font-semibold leading-snug sm:text-2xl">
          {CASE_TICKER} on Solana, Nov 20–23, 2026: Wall Street was closed, the token was not.
        </h2>
        {event ? (
          <p className="mt-2 text-sm leading-relaxed text-foreground/85">
            {event.label}{" "}
            {source ? (
              <a
                href={source.url}
                target="_blank"
                rel="noopener noreferrer"
                className="break-words text-accent underline decoration-dotted underline-offset-2 hover:text-foreground"
              >
                Source: {source.title}
              </a>
            ) : null}
          </p>
        ) : null}
      </div>

      {/* Headline figures: m, g, r with their verification. */}
      <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {headline.map((h) => {
          const v = model.metrics[h.key];
          const check = checks[h.key];
          return (
            <div key={h.key} className="px-4 py-3 sm:px-5" data-testid={`case-${h.key}`}>
              <p className="text-xs text-muted">{h.label}</p>
              <div className="mt-1 flex items-baseline gap-2">
                <span className={`tabular font-mono text-3xl font-semibold ${tone(v)}`}>
                  {v === null ? "n/a" : formatPct(v, { signed: true })}
                </span>
                <Check check={check} label={`${CASE_TICKER} ${h.key}`} />
              </div>
              <p className="mt-1 break-words font-mono text-[11px] text-muted">{check?.calculation ?? h.hint}</p>
            </div>
          );
        })}
      </div>

      {/* Sparklines: the whole weekend, then Monday morning zoomed in. */}
      {spark && sparkMon ? (
        <figure className="grid grid-cols-1 gap-4 border-t border-border px-4 pb-2 pt-4 sm:px-5 md:grid-cols-[2fr_1fr]">
          <div>
            <p className="mb-1 text-[11px] text-muted">Fri 15:00 → Mon 10:35 ET</p>
            <Spark s={spark} label={`${CASE_TICKER} price on Solana from Friday 15:00 ET to Monday 10:35 ET, 5-minute candles, relative to the Friday close`} />
          </div>
          <div>
            <p className="mb-1 text-[11px] text-muted">Monday 07:00 → 10:35 ET (zoom)</p>
            <Spark s={sparkMon} label={`${CASE_TICKER} price on Solana on Monday from 07:00 to 10:35 ET, 5-minute candles, relative to the Friday close`} />
          </div>
          <figcaption className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted md:col-span-2">
            <span>
              <span className="mr-1 inline-block h-2 w-3 bg-foreground/10 align-middle" />
              NYSE closed
            </span>
            <span>
              <span className="mr-1 inline-block h-2 w-3 bg-warn/40 align-middle" />
              8-K candle (08:55–09:00 ET)
            </span>
            <span>
              <span className="text-foreground/70">│</span> NYSE open 09:30 ET
            </span>
            <span>dashed: Friday close (C_fri)</span>
          </figcaption>
        </figure>
      ) : null}

      {/* Hour-by-hour path */}
      <div className="border-t border-border px-4 py-4 sm:px-5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Hour by hour, vs the Friday close</h3>
          <ReceiptPopover receipts={seriesReceipts} label={`Verify the ${CASE_TICKER} 5-minute candles`} />
        </div>
        <ol data-testid="case-path" className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {path.map((p) => (
            <li
              key={p.id}
              data-testid={`case-path-${p.id}`}
              className={`rounded-md border px-2.5 py-2 ${p.id === "mon0855" ? "border-warn/50 bg-warn/5" : "border-border bg-background/50"}`}
            >
              <p className="font-mono text-[11px] text-muted">{p.label}</p>
              <p className="tabular mt-0.5 font-mono text-base font-semibold">{formatPrice(p.price)}</p>
              <p className={`tabular font-mono text-sm ${tone(p.vs_c_fri)}`}>
                {p.id === "fri" ? "base" : p.vs_c_fri === null ? "n/a" : formatPct(p.vs_c_fri, { signed: true })}
              </p>
              {p.note ? <p className="mt-0.5 text-[11px] leading-snug text-muted">{p.note}</p> : null}
              {p.candle ? (
                <p className="mt-0.5 text-[11px] leading-snug text-muted">
                  {formatPrice(p.candle.open)} → {formatPrice(p.candle.close)} · vol {formatUsd(p.candle.volume_usd, { compact: true })}
                </p>
              ) : p.age_min !== null && p.age_min > 0 ? (
                <p className="mt-0.5 text-[11px] text-muted">last trade {p.age_min} min earlier</p>
              ) : null}
            </li>
          ))}
        </ol>

        <ul className="mt-3 space-y-1.5 text-sm leading-relaxed text-foreground/85">
          {newsCandle ? (
            <li>
              The 8-K was{" "}
              <a
                href={CASE_8K_INDEX_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-accent underline decoration-dotted underline-offset-2 hover:text-foreground"
              >
                accepted on SEC EDGAR at {CASE_8K_ACCEPTED_ET} ET
              </a>{" "}
              on Monday. In the 5-minute candle that contains that time, {CASE_TICKER} went from{" "}
              {formatPrice(newsCandle.open)} to {formatPrice(newsCandle.close)} on{" "}
              {formatUsd(newsCandle.volume_usd, { compact: true })} of volume
              {quiet ? (
                <>
                  ; the largest candle between Friday&apos;s close and then was {formatUsd(quiet.volume, { compact: true })} (
                  {quiet.at})
                </>
              ) : null}
              . Five-minute candles cannot tell whether the move started before or after {CASE_8K_ACCEPTED_ET}.
            </li>
          ) : null}
          {preopen ? (
            <li>
              Between 09:00 and 09:30 ET, before the NYSE opened, it traded between {formatPrice(preopen.low)} and{" "}
              {formatPrice(preopen.high)}. The Monday open used here (O_mon) is the close of the 09:30–09:35 candle.
            </li>
          ) : null}
          {statAll && statWithout ? (
            <li className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                Across {statAll.n} {CASE_TICKER} weekends, the 95th percentile of the Monday gap is{" "}
                <strong className="tabular font-mono">{formatPct(statAll.p95, { signed: true, digits: 2 })}</strong>
              </span>
              <Check check={p95All} label={`${CASE_TICKER} P95 of g, all weekends`} />
              <span>
                and{" "}
                <strong className="tabular font-mono">{formatPct(statWithout.p95, { signed: true, digits: 2 })}</strong> without
                this weekend (n = {statWithout.n}).
              </span>
              <Check check={p95Without} label={`${CASE_TICKER} P95 of g without extreme events`} />
            </li>
          ) : null}
        </ul>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <Attribution
            kind="onchain"
            note={`${pool?.name ?? "measured pool"}${pool?.dex ? ` (${pool.dex})` : ""}, 5-min OHLCV · recorded ${
              model.recordedAt ? formatUtcDateTime(model.recordedAt) : "in the snapshot"
            }`}
          />
          <Link
            href={`/t/${CASE_TICKER}?weekend=${CASE_WEEKEND}`}
            className="text-sm text-accent underline decoration-dotted underline-offset-2 hover:text-foreground"
          >
            Open the {CASE_TICKER} history →
          </Link>
        </div>
      </div>
    </section>
  );
}

type SparkModel = NonNullable<CaseModel["spark"]>;

function Spark({ s, label }: { s: SparkModel; label: string }) {
  return (
    <svg viewBox={`0 0 ${s.width} ${s.height}`} preserveAspectRatio="none" className="h-32 w-full sm:h-40" role="img" aria-label={label}>
      <rect x={s.closedX0} y={0} width={Math.max(0, s.closedX1 - s.closedX0)} height={s.height} className="fill-foreground/[0.05]" />
      <rect x={s.newsX} y={0} width={Math.max(3, s.newsW)} height={s.height} className="fill-warn/30" />
      <line x1={0} x2={s.width} y1={s.baseY} y2={s.baseY} className="stroke-muted/60" strokeDasharray="6 6" vectorEffect="non-scaling-stroke" />
      <line x1={s.closedX1} x2={s.closedX1} y1={0} y2={s.height} className="stroke-foreground/50" vectorEffect="non-scaling-stroke" />
      <path d={s.d} fill="none" className="stroke-accent" strokeWidth={2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function NvdaCaseSkeleton() {
  return (
    <section aria-busy="true" className="animate-pulse rounded-lg border border-border bg-surface p-5">
      <div className="h-4 w-40 rounded bg-foreground/10" />
      <div className="mt-3 h-6 w-3/4 rounded bg-foreground/10" />
      <div className="mt-6 grid grid-cols-3 gap-4">
        <div className="h-14 rounded bg-foreground/10" />
        <div className="h-14 rounded bg-foreground/10" />
        <div className="h-14 rounded bg-foreground/10" />
      </div>
      <div className="mt-6 h-36 rounded bg-foreground/5" />
      <p className="sr-only">Loading the NVDAx case…</p>
    </section>
  );
}
