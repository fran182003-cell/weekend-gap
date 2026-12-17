"use client";

// Live overlay on the Desk (A12b). Reads GET /api/live (A12a) after mount and again every `refresh_after_s`:
// - `live.state === "live"` (NYSE closed, live CoinGecko data): one LIVE row per ticker with C_fri, the latest
//   onchain price and its age, m_now and (after the observation time) m, each with <Verify> and its receipts, plus
//   warnings for an old price or a pool that could not be read;
// - otherwise: a banner ("Market open: the weekend gap is closed. Next window: Fri 16:00 ET (in …)", or the API's
//   label), and the recorded Replay below stays the default view.
// Nothing time-dependent is in the server HTML: the first render is a placeholder, the fetch and the clock run in the
// browser only (same rule as <MarketClock>).
import Link from "next/link";
import { useEffect, useState } from "react";

import { Attribution } from "@/components/Attribution";
import { MarketClock } from "@/components/MarketClock";
import { Verify } from "@/components/Verify";
import type { ObservationPoint } from "@/lib/gap/calendar";
import { LIVE_CACHE_SECONDS, type LiveResponse } from "@/lib/live/types";
import { etClock, formatPrice, type FigureCheck } from "@/lib/ui/desk";
import { formatPct } from "@/lib/ui/format";
import { liveRowView, replayBanner } from "@/lib/ui/live";

type Load = { status: "loading" } | { status: "ok"; body: LiveResponse } | { status: "error"; body: LiveResponse | null };

function isLiveResponse(x: unknown): x is LiveResponse {
  return typeof x === "object" && x !== null && (x as { kind?: unknown }).kind === "live" && typeof (x as { live?: unknown }).live === "object";
}

function tone(v: number | null): string {
  if (v === null) return "text-muted";
  return v > 0 ? "text-up" : v < 0 ? "text-down" : "text-foreground";
}

function Move({ value, check, label }: { value: number | null; check: FigureCheck | null; label: string }) {
  return (
    <span className="inline-flex flex-col items-start gap-1 whitespace-nowrap">
      <span className={`tabular font-mono ${tone(value)}`} title={check?.calculation ?? undefined}>
        {value === null ? "n/a" : formatPct(value, { signed: true, digits: 2 })}
      </span>
      {check ? <Verify verification={check.verification} receipts={check.receipts} label={`Verify ${label}: ${check.calculation ?? ""}`} /> : null}
    </span>
  );
}

export function LiveBadge({ obs }: { obs: ObservationPoint }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [now, setNow] = useState<number | null>(null);

  // Fetch now and every refresh_after_s (60 s); a failed refresh keeps the last good answer on screen.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctrl = new AbortController();
    const run = async () => {
      let next = LIVE_CACHE_SECONDS;
      try {
        const res = await fetch(`/api/live?obs=${obs}`, { signal: ctrl.signal });
        const json: unknown = await res.json().catch(() => null);
        if (!res.ok || !isLiveResponse(json)) throw new Error("bad response");
        if (cancelled) return;
        setLoad({ status: "ok", body: json });
        next = Math.max(15, json.live.refresh_after_s || LIVE_CACHE_SECONDS);
      } catch {
        if (cancelled) return;
        setLoad((prev) => (prev.status === "ok" ? { status: "error", body: prev.body } : prev.status === "error" ? prev : { status: "error", body: null }));
      }
      if (!cancelled) timer = setTimeout(run, next * 1000);
    };
    void run();
    return () => {
      cancelled = true;
      ctrl.abort();
      if (timer) clearTimeout(timer);
    };
  }, [obs]);

  // Visitor clock for the countdowns, after mount only.
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  if (load.status === "loading") {
    return (
      <div data-testid="live-badge" data-state="loading" aria-busy="true" className="rounded-md border border-border bg-surface px-3 py-2 text-sm text-muted">
        Checking whether the weekend gap is live right now…
      </div>
    );
  }

  const body = load.body;
  if (!body) {
    // /api/live unreachable: the calendar in the browser still tells the market status; Replay stays the default.
    return (
      <div data-testid="live-badge" data-state="error" className="flex flex-col gap-1">
        <MarketClock />
        <p role="alert" className="text-xs text-warn">
          Live status could not be loaded; retrying every {LIVE_CACHE_SECONDS} s. The recorded Replay below is unaffected.
        </p>
      </div>
    );
  }

  const staleNote =
    load.status === "error" ? (
      <p role="alert" className="text-xs text-warn">
        The last refresh failed; showing the overlay as of {etClock(body.as_of)}. Retrying every {LIVE_CACHE_SECONDS} s.
      </p>
    ) : null;

  if (body.live.state !== "live") {
    const b = replayBanner(body, now);
    const dot = b.tone === "closed" ? "bg-live animate-pulse" : b.tone === "open" ? "bg-warn" : "bg-muted";
    return (
      <div
        data-testid="live-badge"
        data-state="replay"
        data-reason={body.live.reason ?? ""}
        role="status"
        aria-live="off"
        className="flex flex-col gap-0.5 rounded-md border border-border bg-surface px-3 py-2 text-sm"
      >
        <p className="flex items-start gap-2 font-medium">
          <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dot}`} />
          <span data-testid="live-banner-title">{b.title}</span>
        </p>
        {b.countdown ? (
          <p data-testid="live-countdown" className="tabular pl-4 font-mono text-xs text-muted">
            {b.countdown}
          </p>
        ) : null}
        {b.detail ? <p className="pl-4 text-xs text-muted">{b.detail}</p> : null}
        {staleNote}
      </div>
    );
  }

  const obsLabel = body.live.observation?.label ?? null;
  const rows = body.rows.map((r) => liveRowView(r, body.receipts, obsLabel));
  const th = "px-2.5 py-2 text-left text-[11px] font-medium uppercase tracking-wider text-muted whitespace-nowrap";
  const td = "px-2.5 py-2.5 align-top";

  return (
    <section data-testid="live-badge" data-state="live" aria-labelledby="live-title" className="flex flex-col gap-2 rounded-lg border border-live/40 bg-live/5 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 rounded bg-live px-2 py-0.5 font-mono text-xs font-semibold uppercase tracking-wider text-background">
          <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-background" />
          Live
        </span>
        <h3 id="live-title" className="text-base font-semibold">
          The weekend gap right now
        </h3>
        <span className="tabular font-mono text-xs text-muted" title={body.as_of}>
          as of {etClock(body.as_of)} · refreshed every {body.live.refresh_after_s} s
        </span>
      </div>
      <p className="text-sm text-foreground/90">{body.live.label}</p>
      <p className="text-xs text-muted">
        m_now = latest onchain price / Friday close − 1. {obsLabel ? `m uses the price at ${obsLabel}, as in the Replay.` : "This is a mid-week holiday: no weekend observation time."}{" "}
        The table further down is the recorded Replay.
      </p>
      {staleNote}

      <div className="-mx-3 overflow-x-auto sm:mx-0 sm:rounded-md sm:border sm:border-border">
        <table className="w-full min-w-[44rem] border-collapse text-sm">
          <thead className="border-b border-border bg-surface">
            <tr>
              <th scope="col" className={`${th} sticky left-0 z-10 bg-surface`}>
                Ticker
              </th>
              <th scope="col" className={th}>
                Now vs Fri <span className="normal-case tracking-normal">(m_now)</span>
              </th>
              <th scope="col" className={th}>
                Latest price
              </th>
              <th scope="col" className={th}>
                Fri close <span className="normal-case tracking-normal">(C_fri)</span>
              </th>
              <th scope="col" className={th}>
                At {obsLabel ?? "obs."} <span className="normal-case tracking-normal">(m)</span>
              </th>
              <th scope="col" className={th}>
                Pool
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.flatMap((r) => [
              <tr
                key={r.ticker}
                data-testid="live-row"
                data-ticker={r.ticker}
                data-status={r.status}
                data-stale={r.stale ? "true" : "false"}
                className={r.notes.length ? "" : "border-b border-border/60 last:border-0"}
              >
                <th scope="row" className={`${td} sticky left-0 z-10 bg-background text-left font-mono font-semibold`}>
                  <Link href={`/t/${r.ticker}`} className="hover:text-accent">
                    {r.ticker}
                  </Link>
                </th>
                <td className={td}>
                  <Move value={r.mNow} check={r.mNowCheck} label={`m_now for ${r.ticker}`} />
                </td>
                <td className={`${td} tabular font-mono`}>
                  {formatPrice(r.last)}
                  {r.lastAge ? (
                    <div className={`whitespace-nowrap text-[11px] ${r.stale ? "text-warn" : "text-muted"}`} title={r.lastAt ?? undefined}>
                      {r.stale ? "old price · " : ""}
                      {r.lastAge}
                    </div>
                  ) : null}
                </td>
                <td className={`${td} tabular font-mono`}>
                  {formatPrice(r.cFri)}
                  {r.cFriAt ? <div className="text-[11px] text-muted">{etClock(r.cFriAt)}</div> : null}
                </td>
                <td className={td}>
                  {r.m !== null ? <Move value={r.m} check={r.mCheck} label={`m for ${r.ticker}`} /> : <span className="text-xs text-muted">{r.mNote}</span>}
                </td>
                <td className={`${td} text-xs`}>
                  <span className="break-all">{r.pool ?? "—"}</span>
                  {r.fallback ? <span className="ml-1 rounded border border-warn/40 px-1 text-[10px] text-warn">fallback pool</span> : null}
                </td>
              </tr>,
              r.notes.length ? (
                // Warnings on their own full-width line, pinned to the left edge so they stay readable on a phone.
                <tr key={`${r.ticker}-notes`} data-testid="live-row-notes" data-ticker={r.ticker} className="border-b border-border/60">
                  <td colSpan={6} className="px-2.5 pb-2.5 pt-0">
                    <ul className="sticky left-2.5 max-w-[calc(100vw-3rem)] space-y-0.5 text-[11px] text-warn sm:max-w-none">
                      {r.notes.map((n) => (
                        <li key={n}>
                          {r.ticker}: {n}
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ) : null,
            ])}
          </tbody>
        </table>
      </div>
      <Attribution kind="onchain" note="latest 5-minute OHLCV of the top-volume pool since the Friday close, fetched live" />
    </section>
  );
}
