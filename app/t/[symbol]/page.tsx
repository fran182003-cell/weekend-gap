// Ticker page (A9): /t/NVDAx?weekend=2026-11-21&obs=sun19
//
// One tokenized stock, every recorded weekend: the 5-minute path of the selected weekend with the closed market
// shaded and the Friday close (onchain) line, a Monday-morning zoom, the statistics (all weekends and without
// extreme events, each figure with <Verify>), the histogram of the Monday gap, ~100 days of hourly prices with every
// weekend shaded, and the table of every weekend (excluded ones with their reason).
//
// Data: `cachedTicker` on the server (the same builder as /api/ticker, cached 60 s). The response is ~1 MB for
// NVDAx; the page sends the browser only trimmed series (lib/ui/ticker.ts) and the receipts each figure needs.
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { Fold } from "@/components/Fold";
import { Attribution } from "@/components/Attribution";
import { NoRecording } from "@/components/NoRecording";
import { Disclaimer } from "@/components/Disclaimer";
import { Ticket } from "@/components/Ticket";
import { Distribution } from "@/components/Distribution";
import { HistoryChart, MondayZoomChart, WeekendPathChart, type ChartMark, type ChartPoint } from "@/components/GapChart";
import { ModeBanner } from "@/components/ModeBanner";
import { ReceiptPopover } from "@/components/ReceiptPopover";
import { Figure, StatsCards } from "@/components/StatsCards";
import { WeekendHistoryTable } from "@/components/WeekendHistoryTable";
import { cachedTicker } from "@/lib/api/cached";
import { parseObservation, parseTicker, parseWeekend } from "@/lib/api/params";
import type { ApiReceipt, TickerResponse, WeekendRow } from "@/lib/api/types";
import { txClusterStatus } from "@/lib/solana/paperTicket";
import { ticketWeekends, type TypicalCosts } from "@/lib/ticket/ticket";
import { verificationReceiptIds } from "@/lib/ui/verify";
import { OBSERVATION_POINTS, weekendFor, type ObservationPoint } from "@/lib/gap/calendar";
import { extremeEventsFor, findExtremeEvent } from "@/lib/gap/events";
import { UNIVERSE } from "@/lib/data/universe";
import {
  formatEtDateTime,
  formatEtTime,
  formatPct,
  formatUsd,
  formatUsdCompact,
  formatUtcDate,
  formatWeekendRange,
  shortHash,
} from "@/lib/ui/format";
import {
  candleAt,
  candleBars,
  clipWindows,
  closeLine,
  histogram,
  largestMoveCandle,
  largestVolumeCandle,
  rangeBetween,
  type CandleFact,
  type LinePoint,
} from "@/lib/ui/ticker";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: PageProps<"/t/[symbol]">): Promise<Metadata> {
  const { symbol } = await params;
  const t = parseTicker(symbol);
  if (!t.ok) return { title: "Unknown ticker · Weekend Gap" };
  return {
    title: `${t.value.ticker} weekend gaps · Weekend Gap`,
    description: `How ${t.value.ticker} (tokenized ${t.value.underlying} on Solana) moved between Friday's close and Monday's open, every weekend, with real GeckoTerminal onchain data.`,
  };
}

export default function TickerPage({ params, searchParams }: PageProps<"/t/[symbol]">) {
  return (
    <main className="flex flex-col gap-4 py-6 sm:gap-6">
      <Suspense fallback={<TickerSkeleton />}>
        <TickerContent params={params} searchParams={searchParams as SearchParams} />
      </Suspense>
    </main>
  );
}

function first(v: string | string[] | undefined): string | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

function TickerSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite" className="space-y-4">
      <p className="text-sm text-muted">Loading recorded weekends…</p>
      <div className="h-10 w-2/3 animate-pulse rounded bg-surface" />
      <div className="h-72 animate-pulse rounded-lg bg-surface" />
      <div className="grid gap-3 md:grid-cols-2">
        <div className="h-40 animate-pulse rounded-lg bg-surface" />
        <div className="h-40 animate-pulse rounded-lg bg-surface" />
      </div>
    </div>
  );
}

function ErrorPanel({ title, message, children }: { title: string; message: string; children?: React.ReactNode }) {
  return (
    <div role="alert" className="space-y-2 rounded-lg border border-danger/40 bg-danger/5 p-4 text-sm">
      <p className="font-semibold text-danger">{title}</p>
      <p className="text-muted">{message}</p>
      {children}
    </div>
  );
}

function TickerNoRecording({ ticker }: { ticker: string }) {
  return (
    <>
      <h1 className="text-2xl font-semibold">{ticker} weekend gaps</h1>
      <NoRecording />
    </>
  );
}

async function TickerContent({ params, searchParams }: { params: Promise<{ symbol: string }>; searchParams: SearchParams }) {
  const { symbol } = await params;
  const parsed = parseTicker(symbol);
  if (!parsed.ok) notFound();
  // Request-time render (it reads searchParams; the NYSE calendar builds dates): the data itself is cached 60 s.
  await connection();
  const ticker = parsed.value.ticker;
  const sp = await searchParams;
  const obsParam = parseObservation(first(sp.obs));
  const weekendParam = parseWeekend(first(sp.weekend));
  if (!obsParam.ok || !weekendParam.ok) {
    return (
      <ErrorPanel title="Invalid link" message={!obsParam.ok ? obsParam.message : !weekendParam.ok ? weekendParam.message : ""}>
        <Link href={`/t/${ticker}`} className="text-accent underline">
          Open {ticker} with the defaults
        </Link>
      </ErrorPanel>
    );
  }
  const obs = obsParam.value;

  // Default weekend: the latest flagged extreme event of the ticker (the case worth seeing), else the newest one.
  let selectedId = weekendParam.value ?? extremeEventsFor(ticker).at(-1)?.weekendId ?? null;
  if (selectedId === null) {
    const list = await cachedTicker(ticker, obs, null);
    if (!list.ok && list.body.error === "no_snapshot") return <TickerNoRecording ticker={ticker} />;
    if (!list.ok) return <ErrorPanel title="Data unavailable" message={list.body.message} />;
    selectedId = list.body.weekends.find((w) => w.status === "usable")?.weekend_id ?? list.body.weekends[0]?.weekend_id ?? null;
  }
  const result = await cachedTicker(ticker, obs, selectedId);
  if (!result.ok && result.body.error === "no_snapshot") return <TickerNoRecording ticker={ticker} />;
  if (!result.ok) {
    return (
      <ErrorPanel title={result.status === 404 ? "Weekend not recorded" : "Data unavailable"} message={result.body.message}>
        {result.body.available ? (
          <Link href={`/t/${ticker}`} className="text-accent underline">
            Show the latest recorded weekend
          </Link>
        ) : null}
      </ErrorPanel>
    );
  }
  return <TickerBody data={result.body} obs={obs} weekendChosen={weekendParam.value !== null} />;
}

function hrefFor(ticker: string, obs: ObservationPoint, weekend: string | null): string {
  const q = new URLSearchParams();
  if (weekend) q.set("weekend", weekend);
  if (obs !== "sun19") q.set("obs", obs);
  const s = q.toString();
  return `/t/${ticker}${s ? `?${s}` : ""}`;
}

const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);

/** "08:57:54" in New York time (the seconds are the same in UTC and ET). */
function etHms(iso: string): string {
  return `${formatEtTime(iso)}:${new Date(iso).toISOString().slice(17, 19)}`;
}

function TickerBody({ data, obs, weekendChosen }: { data: TickerResponse; obs: ObservationPoint; weekendChosen: boolean }) {
  const t = data.ticker;
  const detail = data.detail;
  const row: WeekendRow | null = detail?.row ?? null;
  const receipts: ApiReceipt[] = data.receipts;
  const receiptById = new Map(receipts.map((r) => [r.id, r]));
  const weekend = detail?.weekend ?? null;
  const event = row?.extreme_event ? findExtremeEvent(t.ticker, row.weekend_id) : null;
  const measured = detail?.series.find((s) => s.measured) ?? detail?.series[0] ?? null;
  const linkTo = (id: string | null) => hrefFor(t.ticker, obs, id);

  // 5-minute path of the selected weekend (measured pool only, closes rounded for the chart).
  const tClose = weekend ? sec(weekend.t_close) : 0;
  const tOpen = weekend ? sec(weekend.t_open) : 0;
  const candles = measured?.candles ?? [];
  const pathLine = closeLine(candles, detail ? sec(detail.window.from) : undefined, detail ? sec(detail.window.until) : undefined);
  const cFri = row?.points?.c_fri.price ?? null;
  const pointKeys = [
    ["c_fri", "C_fri"],
    ["p_obs", "P_obs"],
    ["o_mon", "O_mon"],
  ] as const;
  const chartPoints: ChartPoint[] = [];
  for (const [k, label] of pointKeys) {
    const p = row?.points?.[k];
    if (p?.price != null && p.last_trade_at) chartPoints.push({ key: k, label, t: sec(p.last_trade_at), price: Math.round(p.price * 100) / 100 });
  }
  const marks: ChartMark[] = (event?.timeline ?? []).map((m) => ({ t: sec(m.at), label: m.label }));
  const markFacts = (event?.timeline ?? []).map((m) => ({ mark: m, candle: candleAt(candles, sec(m.at)) }));
  const markCandle: CandleFact | null = markFacts[0]?.candle ?? null;

  // Monday morning zoom: from 07:00 ET (2.5 h before the open) to the end of the window.
  const zoomFrom = tOpen - 150 * 60;
  const zoomBars = detail ? candleBars(candles, zoomFrom, sec(detail.window.until)) : [];
  const windowFrom = tClose - 5 * 60;
  const bigMove = largestMoveCandle(candles, windowFrom, tOpen);
  const bigVolume = largestVolumeCandle(candles, windowFrom, tOpen);
  const weekendVolumeMax = largestVolumeCandle(candles, tClose, zoomFrom);
  const afterMark = markCandle ? rangeBetween(candles, markCandle.t + 300, tOpen) : null;
  const oMonCandle = row?.points?.o_mon.ref_at ? candleAt(candles, sec(row.points.o_mon.ref_at)) : null;
  const zoomHighlight = markCandle?.t ?? (bigMove && bigMove.t >= zoomFrom ? bigMove.t : null);

  // Other stored pools: the Monday gap measured on each one (quality control).
  const poolGs = (row?.candidates ?? []).filter((c) => c.stored && c.g !== null).map((c) => c.g as number);

  // Hourly history with every weekend window shaded; the aggregated tokenized price joined by hour when recorded.
  const hourly = data.chart.hourly;
  const histLine: (LinePoint & { rwa?: number })[] = hourly ? closeLine(hourly.candles) : [];
  const rwaPrices = data.rwa_market_chart?.prices ?? [];
  if (rwaPrices.length > 0) {
    const byHour = new Map(rwaPrices.map(([ms, p]) => [Math.floor(ms / 3_600_000) * 3600, Math.round(p * 100) / 100]));
    for (const p of histLine) {
      const v = byHour.get(p.t);
      if (v !== undefined) p.rwa = v;
    }
  }
  const histFrom = histLine[0]?.t ?? 0;
  const histTo = histLine.at(-1)?.t ?? 0;
  const windows = clipWindows(
    data.weekends.map((w) => {
      const mw = weekendFor(w.weekend_id);
      return { id: w.weekend_id, from: Math.floor(mw.tClose.getTime() / 1000), to: Math.floor(mw.tOpen.getTime() / 1000) };
    }),
    histFrom,
    histTo,
  );

  // Histogram of g (usable weekends, default criterion).
  const gValues = data.weekends
    .filter((w) => w.status === "usable" && w.metrics.g !== null)
    .map((w) => ({ value: w.metrics.g as number, extreme: w.extreme_event !== null }));
  const hist = histogram(gValues);
  const s = data.stats.default;

  const metricReceipts = (ids: string[]) => ids.map((id) => receiptById.get(id)).filter((r): r is ApiReceipt => r !== undefined);
  const snapshotDate = data.snapshot_date ?? undefined;
  const oldest = data.weekends.at(-1);
  const firstClose = oldest ? weekendFor(oldest.weekend_id).closeDate : null;
  const others = UNIVERSE.filter((u) => u.ticker !== t.ticker);

  // Weekend ticket (B2): only what it needs goes to the browser (trimmed weekends, the verifications of the cost figures,
  // and the receipts those and the exported file reference).
  const tickets = ticketWeekends(data.weekends);
  const typical: TypicalCosts | null = data.cost ? { weekend: data.cost.windows.weekend.buckets, monday_open: data.cost.windows.monday_open.buckets } : null;
  const ticketVerify = {
    ...(row?.cost?.verify ?? {}),
    ...Object.fromEntries(Object.entries(data.cost?.verify ?? {}).map(([k, v]) => [`typical.${k}`, v])),
  };
  const ticketSources = data.stats.verify["default.all.r.p5"]?.sources ?? [];
  const exportReceiptIds = [
    ...(row?.receipt_ids ?? []),
    ...(row?.cost?.weekend?.receipt_ids ?? []),
    ...(row?.cost?.monday_open?.receipt_ids ?? []),
    ...(row?.cost?.fee.receipt_ids ?? []),
  ];
  const ticketReceiptIds = new Set([...exportReceiptIds, ...Object.values(ticketVerify).flatMap(verificationReceiptIds)]);
  const ticketReceipts = receipts.filter((r) => ticketReceiptIds.has(r.id));

  return (
    <>
      {/* Header: what this page is in one sentence. */}
      <header className="space-y-3">
        <nav aria-label="Breadcrumb" className="text-xs text-muted">
          <Link href="/" className="hover:text-foreground">
            Desk
          </Link>{" "}
          / {t.ticker}
        </nav>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="font-mono text-2xl font-semibold sm:text-3xl">{t.ticker}</h1>
          <span className="text-sm text-muted">
            {t.name ?? `${t.underlying} xStock`} · tokenized {t.underlying} on Solana · mint{" "}
            <a href={`https://solscan.io/token/${t.mint}`} target="_blank" rel="noopener noreferrer" className="font-mono underline decoration-dotted underline-offset-2 hover:text-foreground" title={t.mint}>
              {shortHash(t.mint, 4, 4)}
            </a>
          </span>
        </div>
        <p className="max-w-3xl text-sm text-foreground/90 sm:text-base">
          Wall Street closes Friday at 16:00 ET; {t.ticker} keeps trading on Solana. Here is how far its Monday open landed from the Friday close and from
          the weekend price, every weekend since {firstClose ? formatUtcDate(`${firstClose}T12:00:00Z`) : "the first recording"}.
        </p>
        <ModeBanner
          mode="snapshot"
          snapshotDate={snapshotDate}
          weekendLabel={weekend ? formatWeekendRange(weekend.close_date, weekend.open_date) : undefined}
          observationLabel={OBSERVATION_POINTS[obs].label}
        />
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted">Weekend price at:</span>
          {(Object.keys(OBSERVATION_POINTS) as ObservationPoint[]).map((o) => (
            <Link
              key={o}
              href={hrefFor(t.ticker, o, row?.weekend_id ?? null)}
              aria-current={o === obs ? "true" : undefined}
              className={`rounded border px-2 py-1 ${o === obs ? "border-accent text-accent" : "border-border text-muted hover:text-foreground"}`}
            >
              {OBSERVATION_POINTS[o].label}
            </Link>
          ))}
          <span className="ml-auto hidden flex-wrap gap-1 sm:flex">
            {others.map((u) => (
              <Link key={u.ticker} href={`/t/${u.ticker}`} className="rounded border border-border px-2 py-1 font-mono text-muted hover:text-foreground">
                {u.ticker}
              </Link>
            ))}
          </span>
        </div>
      </header>

      {/* Weekend ticket (B2). */}
      <Ticket
        key={`${t.ticker}-${row?.weekend_id ?? "none"}-${obs}`}
        ticker={t.ticker}
        observation={obs}
        observationLabel={OBSERVATION_POINTS[obs].label}
        snapshotDate={data.snapshot_date}
        weekendId={row?.weekend_id ?? null}
        weekendLabel={weekend ? formatWeekendRange(weekend.close_date, weekend.open_date) : null}
        weekends={tickets}
        typical={typical}
        sources={ticketSources}
        verify={ticketVerify}
        receipts={ticketReceipts}
        exportReceiptIds={exportReceiptIds}
        txCluster={txClusterStatus(process.env.SOLANA_TX_CLUSTER)}
      />

      {/* Selected weekend. */}
      {row && weekend ? (
        <Fold
          id="weekend"
          testid="fold-weekend"
          open={weekendChosen}
          title={<>Weekend of {formatWeekendRange(weekend.close_date, weekend.open_date)}</>}
          hint={
            <>
              prices, 5-minute path and Monday morning
              {weekend.long ? ` · long weekend (${weekend.holidays.map((h) => h.name).join(", ")})` : ""}
            </>
          }
        >
          <p className="text-xs text-muted">
            Market closed {formatEtDateTime(weekend.t_close)} → {formatEtDateTime(weekend.t_open)} ({weekend.duration_hours} h)
          </p>

          {row.extreme_event ? (
            <div data-testid="extreme-event" className="space-y-2 rounded-md border border-warn/50 bg-warn/10 p-3 text-sm">
              <p>
                <span className="mr-2 rounded bg-warn px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-background">{row.extreme_event.badge}</span>
                {row.extreme_event.label}
              </p>
              <p className="text-xs text-muted">
                Source:{" "}
                {row.extreme_event.sources.slice(0, 2).map((src, i) => (
                  <span key={src.url}>
                    {i > 0 ? " · " : ""}
                    <a href={src.url} target="_blank" rel="noopener noreferrer" className="text-foreground underline decoration-dotted underline-offset-2">
                      {src.title}
                    </a>{" "}
                    ({src.publisher})
                  </span>
                ))}
                . Facts checked {row.extreme_event.verified_at}. Flagged, never excluded: it stays in the table and in &ldquo;all weekends&rdquo;; the cards also
                show the statistics without it.
              </p>
            </div>
          ) : null}

          {row.status !== "usable" ? (
            <p className="rounded border border-danger/40 bg-danger/5 px-3 py-2 text-sm">
              Excluded from the statistics: {row.exclusion_labels.join("; ")}. Nothing is interpolated.
            </p>
          ) : null}

          {/* Three prices and three metrics. */}
          <div className="grid gap-3 sm:grid-cols-3">
            {pointKeys.map(([k, label]) => {
              const p = row.points?.[k];
              const names = { c_fri: "Friday close (onchain)", p_obs: `Weekend price (${OBSERVATION_POINTS[obs].label})`, o_mon: "Monday open (onchain)" } as const;
              return (
                <div key={k} className="rounded-md border border-border bg-background/60 p-3">
                  <p className="text-xs text-muted">
                    {names[k]} · <span className="font-mono">{label}</span>
                  </p>
                  <p className="flex flex-wrap items-center gap-2 font-mono text-xl">
                    <span className="tabular">{p?.price != null ? formatUsd(p.price) : "—"}</span>
                    <ReceiptPopover receipts={metricReceipts(row.receipt_ids)} label={`Receipts for ${t.ticker} ${label}`} />
                  </p>
                  <p className="text-[11px] text-muted">
                    {p ? `candle ${formatEtDateTime(p.ref_at)}${p.status !== "ok" ? ` · ${p.status}` : ""}` : "no data"}
                  </p>
                </div>
              );
            })}
          </div>
          <dl className="grid gap-3 sm:grid-cols-3">
            {(
              [
                ["m", "Weekend move m", "P_obs / C_fri − 1"],
                ["g", "Monday gap g", "O_mon / C_fri − 1"],
                ["r", "Weekend-to-Monday r", "O_mon / P_obs − 1"],
              ] as const
            ).map(([k, label, def]) => {
              const value = row.metrics[k];
              return (
                <div key={k} className="rounded-md border border-border bg-background/60 p-3">
                  <dt className="text-xs text-muted">
                    {label} <span className="font-mono">= {def}</span>
                  </dt>
                  <dd className={`text-2xl font-semibold ${value === null ? "text-muted" : value > 0 ? "text-up" : value < 0 ? "text-down" : ""}`}>
                    {value === null ? (
                      "—"
                    ) : (
                      <Figure verification={row.verify[k]} receipts={receipts}>
                        {formatPct(value, { digits: 2, signed: true })}
                      </Figure>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>

          {/* 5-minute path. */}
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Every 5 minutes, Friday close to Monday open</h3>
            <WeekendPathChart
              line={pathLine}
              closed={{ from: tClose, to: tOpen }}
              cFri={cFri}
              points={chartPoints}
              marks={marks}
              ariaLabel={`${t.ticker} 5-minute closes from ${formatEtDateTime(detail!.window.from)} to ${formatEtDateTime(detail!.window.until)}; US market closed between the Friday close and the Monday open`}
            />
            <p className="text-[11px] text-muted">
              Shaded: US market closed. Dashed line: Friday close (onchain). Times in New York (ET). Pool{" "}
              <a href={`https://www.geckoterminal.com/solana/pools/${measured?.pool ?? ""}?utm_source=weekend-gap&utm_medium=referral`} target="_blank" rel="noopener noreferrer" className="font-mono underline decoration-dotted underline-offset-2">
                {shortHash(measured?.pool ?? "", 6, 4)}
              </a>{" "}
              ({row.pool?.dex ?? "?"}, volume rank {row.pool?.rank ?? "?"} in the window{row.pool?.fallback ? "; fallback pool" : ""}).
            </p>
            <Attribution kind="onchain" note={snapshotDate ? `recorded ${formatUtcDate(snapshotDate)}` : undefined} />
          </div>

          {/* Monday morning, candle by candle. */}
          {zoomBars.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">Monday morning before the open, candle by candle</h3>
              <MondayZoomChart
                bars={zoomBars}
                cFri={cFri}
                open={tOpen}
                marks={marks.map((m) => ({ ...m, label: `8-K ${formatEtTime(m.t * 1000)}` }))}
                highlight={zoomHighlight}
                ariaLabel={`${t.ticker} 5-minute candles on Monday from ${formatEtTime(zoomFrom * 1000)} ET to ${formatEtTime(sec(detail!.window.until) * 1000)} ET`}
              />
              <ul data-testid="candle-facts" className="list-disc space-y-1 pl-5 text-sm text-foreground/90">
                {markCandle && markFacts[0] ? (
                  <>
                    <li>
                      The {formatEtTime(markCandle.t * 1000)}–{formatEtTime((markCandle.t + 300) * 1000)} ET candle contains the mark &ldquo;{markFacts[0].mark.label}&rdquo;. In
                      that candle {t.ticker} went from {formatUsd(markCandle.open)} to {formatUsd(markCandle.close)} ({formatPct(markCandle.move, { digits: 1, signed: true })}
                      {cFri ? `; ${formatPct(markCandle.close / cFri - 1, { digits: 1, signed: true })} vs the Friday close` : ""}) with {formatUsdCompact(markCandle.volumeUsd)} of
                      volume{bigVolume && bigVolume.t === markCandle.t ? ", the largest 5-minute volume of the weekend window" : ""}.
                    </li>
                    {afterMark ? (
                      <li>
                        From {formatEtTime((markCandle.t + 300) * 1000)} to the 09:30 open it traded between {formatUsd(afterMark.low)} and {formatUsd(afterMark.high)}.
                      </li>
                    ) : null}
                    {oMonCandle ? (
                      <li>
                        The 09:30 candle (O_mon) opened at {formatUsd(oMonCandle.open)} and closed at {formatUsd(oMonCandle.close)}.
                      </li>
                    ) : null}
                    {weekendVolumeMax ? (
                      <li>
                        Largest 5-minute volume from Friday close to 07:00 ET Monday: {formatUsdCompact(weekendVolumeMax.volumeUsd)} ({formatEtDateTime(weekendVolumeMax.t * 1000)}).
                      </li>
                    ) : null}
                    <li className="text-muted">
                      5-minute candles cannot tell whether the first trade at the new price came before or after {etHms(markFacts[0].mark.at)} ET.
                    </li>
                  </>
                ) : bigMove ? (
                  <li>
                    Largest 5-minute move of the weekend window: {formatPct(bigMove.move, { digits: 2, signed: true })} ({formatUsd(bigMove.open)} → {formatUsd(bigMove.close)}) in
                    the candle starting {formatEtDateTime(bigMove.t * 1000)}, volume {formatUsdCompact(bigMove.volumeUsd)}.
                  </li>
                ) : null}
                {poolGs.length > 1 ? (
                  <li>
                    The {poolGs.length} recorded pools give g between {formatPct(Math.min(...poolGs), { digits: 2, signed: true })} and{" "}
                    {formatPct(Math.max(...poolGs), { digits: 2, signed: true })} (quality control; the statistics use one pool per weekend).
                  </li>
                ) : null}
              </ul>
              <Attribution kind="onchain" />
            </div>
          ) : null}
        </Fold>
      ) : (
        <p className="text-sm text-muted">No weekend selected.</p>
      )}

      {/* Statistics. */}
      <Fold
        testid="fold-stats"
        title={`${t.ticker} over ${s.all.n} usable weekends`}
        hint={`statistics · ${s.all.nExcluded} excluded (stale or missing trades) · ${s.all.nFallbackPool} on a fallback pool · weekend price at ${OBSERVATION_POINTS[obs].label}`}
      >
        <StatsCards ticker={t.ticker} stats={data.stats} cost={data.cost} weekends={tickets} receipts={receipts} weekendHref={(id) => `${linkTo(id)}#weekend`} />
        <Disclaimer variant="block" />
      </Fold>

      <Fold testid="fold-charts" title="Charts" hint="distribution of the Monday gap · last ~100 days, hourly">
        <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2 rounded-lg border border-border p-4">
          <h2 id="hist-title" className="text-sm font-semibold">
            Distribution of the Monday gap g ({gValues.length} usable weekends)
          </h2>
          <Distribution bins={hist.bins} width={hist.width} ariaLabel={`Histogram of the Monday gap g of ${t.ticker} over ${gValues.length} weekends`} />
          {gValues.some((v) => v.extreme) ? <p className="text-[11px] text-warn">Amber bar: the flagged extreme event.</p> : null}
          <Attribution kind="onchain" />
        </div>
        <div className="space-y-2 rounded-lg border border-border p-4">
          <h2 className="text-sm font-semibold">Last ~100 days, hourly</h2>
          <>
            <HistoryChart
              line={histLine}
              closed={windows}
              selected={row?.weekend_id ?? null}
              hasRwa={rwaPrices.length > 0}
              ariaLabel={`${t.ticker} hourly closes with weekends shaded`}
            />
            <p className="text-[11px] text-muted">
              Shaded: weekends (Friday close → Monday open); amber: the selected weekend. Green: largest pool (hourly closes).
              {rwaPrices.length > 0 ? " Blue: aggregated tokenized price from /rwas/{id}/market_chart." : ""}
            </p>
            <Attribution kind="onchain" />
            {rwaPrices.length > 0 ? <Attribution kind="price" note="tokenized price (blue line)" /> : null}
          </>
        </div>
        </div>
      </Fold>

      <Fold testid="fold-history" title={`Every recorded weekend (${data.weekends.length})`} hint="click a weekend to see its 5-minute path; excluded weekends stay listed with their reason">
        <WeekendHistoryTable rows={data.weekends} receipts={receipts} selected={row?.weekend_id ?? null} hrefFor={(id) => `${linkTo(id)}#weekend`} />
        <Attribution kind="onchain" note={snapshotDate ? `recorded ${formatUtcDate(snapshotDate)}` : undefined} />
      </Fold>
    </>
  );
}
