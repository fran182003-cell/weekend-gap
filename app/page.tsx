// Desk / Replay (A8). Front page: one sentence of value, the NVDAx case (the wow moment), then the Desk for any
// recorded weekend with Monday hidden until "Reveal Monday". Data comes from the internal API builders through
// `cachedBoard` / `cachedTicker` (60 s cache), served from the recorded snapshot. While NYSE is closed, <LiveBadge>
// (A12b) adds the LIVE rows of the weekend in progress from /api/live above the Replay; otherwise it says when the
// next window opens and the Replay stays the default.
import Link from "next/link";
import { Suspense } from "react";

import { Attribution } from "@/components/Attribution";
import { BoardTable } from "@/components/BoardTable";
import { Disclaimer } from "@/components/Disclaimer";
import { LiveBadge } from "@/components/LiveBadge";
import { ModeBanner } from "@/components/ModeBanner";
import { NoRecording } from "@/components/NoRecording";
import { NvdaCase, NvdaCaseSkeleton } from "@/components/NvdaCase";
import { Verify } from "@/components/Verify";
import { StatBadge } from "@/components/StatBadge";
import { WeekendPicker } from "@/components/WeekendPicker";
import { cachedBoard } from "@/lib/api/cached";
import { parseObservation, parseWeekend } from "@/lib/api/params";
import { EXTREME_EVENT_NOTE } from "@/lib/gap/events";
import { deskView, etClock } from "@/lib/ui/desk";
import { formatPct } from "@/lib/ui/format";

export default function Home({ searchParams }: PageProps<"/">) {
  return (
    <main className="flex flex-col gap-8 py-6 sm:py-10">
      <header className="flex flex-col gap-3">
        <p className="font-mono text-xs uppercase tracking-widest text-accent">Weekend Gap · tokenized stocks on Solana</p>
        <h1 className="max-w-4xl text-2xl font-semibold leading-tight sm:text-4xl">
          Wall Street closes on Friday. Tokenized stocks keep trading on Solana. See how far Monday&apos;s open lands from
          the weekend price, measured with real onchain data.
        </h1>
        <p className="max-w-3xl text-sm text-muted sm:text-base">
          Every figure is read from GeckoTerminal 5-minute candles via the{" "}
          <a
            href="https://www.coingecko.com/en/api/?utm_source=weekend-gap&utm_medium=referral"
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline decoration-dotted underline-offset-2 hover:text-foreground"
          >
            CoinGecko API
          </a>
          , recorded with a hash and a timestamp. Click any receipt to check where a number comes from.
        </p>
      </header>

      <Suspense fallback={<NvdaCaseSkeleton />}>
        <NvdaCase />
      </Suspense>

      <section aria-labelledby="desk-title" className="flex flex-col gap-4">
        <div>
          <h2 id="desk-title" className="text-xl font-semibold">
            Weekend desk
          </h2>
          <p className="text-sm text-muted">
            Live while NYSE is closed; any recorded weekend in Replay. Pick a weekend and the time you would have looked,
            decide, then reveal Monday.
          </p>
        </div>
        <Suspense fallback={<DeskSkeleton />}>
          <Desk searchParams={searchParams} />
        </Suspense>
      </section>
    </main>
  );
}

async function Desk({ searchParams }: Pick<PageProps<"/">, "searchParams">) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const weekend = parseWeekend(one(sp.weekend));
  const obs = parseObservation(one(sp.obs));
  if (!weekend.ok || !obs.ok) {
    return (
      <DeskError
        message={!weekend.ok ? weekend.message : !obs.ok ? obs.message : "Bad request"}
      />
    );
  }

  const res = await cachedBoard(weekend.value, obs.value);
  if (!res.ok && res.body.error === "no_snapshot") return <NoRecording />;
  if (!res.ok) {
    return <DeskError message={res.body.message} />;
  }
  const view = deskView(res.body);
  const { pooled } = view;

  return (
    <div className="flex flex-col gap-4" data-testid="desk">
      <LiveBadge obs={obs.value} />
      <ModeBanner
        mode="snapshot"
        snapshotDate={res.body.receipts[0]?.fetched_at ?? view.snapshotDate ?? undefined}
        weekendLabel={view.weekendShort}
        observationLabel={view.observation.label}
        fallbackReason={res.body.mode.fallback_reason ?? undefined}
      />
      <WeekendPicker
        weekends={view.weekends}
        weekendId={view.weekendId}
        defaultWeekendId={res.body.default_weekend}
        observation={view.observation.id}
      />
      <p className="text-xs text-muted">
        {view.weekendLabel}: NYSE closed {etClock(view.weekend.t_close)} → opened {etClock(view.weekend.t_open)} (
        {Math.round(view.weekend.duration_hours)} h)
        {view.weekend.early_close ? " · early close on Friday" : ""}
        {view.weekend.holidays.length ? ` · holiday: ${view.weekend.holidays.map((h) => h.name).join(", ")}` : ""}
      </p>

      <PlainWords />
      <BoardTable
        key={`${view.weekendId}-${view.observation.id}`}
        rows={view.rows}
        observationLabel={view.observation.label}
        openLabel={etClock(view.weekend.t_open)}
        weekendId={view.weekendId}
        observationId={view.observation.id}
      />
      <Attribution
        kind="onchain"
        note={`5-minute OHLCV of the top-volume pool per ticker · pool reserves from the pools endpoint, as of the snapshot`}
      />

      {pooled.all ? (
        <div data-testid="pooled-stat" className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>
              Across all recorded weekends and tickers ({view.observation.label}), the Monday open was above the weekend
              price in <strong className="tabular font-mono">{pooled.all.k}</strong> of{" "}
              <strong className="tabular font-mono">{pooled.all.n}</strong> (
              <strong className="tabular font-mono">{formatPct(pooled.all.p)}</strong>).
            </span>
            {pooled.all.check ? (
              <Verify verification={pooled.all.check.verification} receipts={pooled.all.check.receipts} />
            ) : null}
          </div>
          <StatBadge className="mt-2" n={pooled.all.n} ci={pooled.all.ci} excluded={pooled.all.excluded} excludedReason={pooled.all.excludedReason || undefined} />
          {pooled.withoutExtreme ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-muted">
              <span>
                Without extreme events: {pooled.withoutExtreme.k} of {pooled.withoutExtreme.n} (
                {formatPct(pooled.withoutExtreme.p)}). {EXTREME_EVENT_NOTE}
              </span>
              {pooled.withoutExtreme.check ? (
                <Verify verification={pooled.withoutExtreme.check.verification} receipts={pooled.withoutExtreme.check.receipts} />
              ) : null}
            </div>
          ) : null}
          <p className="mt-2 text-xs text-muted">
            Pooled weekends are not independent (same market, same dates). Per-ticker histories are on each ticker page.
          </p>
          <Attribution kind="onchain" className="mt-2" />
        </div>
      ) : null}

      <Disclaimer variant="block" />
    </div>
  );
}

/** m, g and r in plain words (iteration 1, #9): what each column answers, before any formula. */
function PlainWords() {
  const items = [
    {
      k: "m",
      title: "The weekend move",
      body: "How far the token's price on Solana sits from Wall Street's last close, at the time you look. m = +2 % means it trades 2 % above Friday's close.",
      f: "m = P_obs / C_fri − 1",
    },
    {
      k: "g",
      title: "The Monday gap",
      body: "How far Monday's open on Wall Street lands from Friday's close, measured on the same token.",
      f: "g = O_mon / C_fri − 1",
    },
    {
      k: "r",
      title: "What the weekend trader gets",
      body: "Buy at the weekend price and sell at Monday's open: r is that result before costs. Next to it, the same trade after the costs observed in real trades of that size.",
      f: "r = O_mon / P_obs − 1",
    },
  ];
  return (
    <section aria-label="What m, g and r mean" data-testid="plain-words" className="grid gap-3 rounded-lg border border-border bg-surface/60 p-3 text-sm sm:grid-cols-3">
      {items.map((i) => (
        <div key={i.k} className="space-y-1">
          <p className="font-semibold">
            <span className="mr-2 rounded bg-accent/15 px-1.5 py-0.5 font-mono text-accent">{i.k}</span>
            {i.title}
          </p>
          <p className="text-muted">{i.body}</p>
          <p className="font-mono text-[11px] text-muted">{i.f}</p>
        </div>
      ))}
      <p className="text-xs text-muted sm:col-span-3">
        C_fri is the Friday close on Solana (Wall Street shuts at 16:00 ET); P_obs the weekend price at the time picked below; O_mon the Monday open at 09:30 ET.
        Each number has a Verify button that shows its inputs and recorded sources.
      </p>
    </section>
  );
}

function DeskError({ message }: { message: string }) {
  return (
    <div role="alert" data-testid="desk-error" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">
      <p className="font-medium text-danger">The weekend board could not be loaded.</p>
      <p className="mt-1 text-foreground/80">{message}</p>
      <Link href="/" className="mt-2 inline-block text-accent underline decoration-dotted underline-offset-2">
        Show the latest complete weekend
      </Link>
    </div>
  );
}

function DeskSkeleton() {
  return (
    <div aria-busy="true" className="flex animate-pulse flex-col gap-3">
      <div className="h-10 rounded-md bg-foreground/5" />
      <div className="h-9 w-80 max-w-full rounded-md bg-foreground/5" />
      <div className="h-72 rounded-lg bg-foreground/5" />
      <p className="sr-only">Loading the weekend desk…</p>
    </div>
  );
}
