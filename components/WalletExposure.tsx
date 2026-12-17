"use client";

// Exposure panel (A11 + A11b UI): input (connect / paste / example), portfolio summary and one card per position.

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConnectOrPaste } from "@/components/ConnectOrPaste";
import { Disclaimer } from "@/components/Disclaimer";
import { ExposureCard } from "@/components/ExposureCard";
import { LossLimitControl } from "@/components/PositionSizing";
import { StatBadge } from "@/components/StatBadge";
import { Verify } from "@/components/Verify";
import { defaultLossLimit, parseLossLimit } from "@/lib/wallet/sizing";
import { portfolioVerification } from "@/lib/wallet/verify";
import { isSolanaAddress } from "@/lib/solana/address";
import type { AddressNotice } from "@/lib/solana/address-notice";
import type { WalletHoldings } from "@/lib/solana/holdings";
import { formatPct, formatUtcDate, formatUtcDateTime } from "@/lib/ui/format";
import {
  EXAMPLE_LABEL,
  HISTORICAL_LABEL,
  exposureFromHoldings,
  extremeWeekendsFor,
  formatUsd,
  formatWeekend,
  isRpcWithRecordedPrices,
  portfolioGapHistory,
  type ExposureView,
  type PortfolioGapHistory,
  type RiskContext,
} from "@/lib/wallet/exposure";

type Props = {
  risk: RiskContext;
  example: ExposureView | null;
};

type State =
  | { kind: "idle" }
  | { kind: "loading"; address: string }
  | { kind: "error"; address: string; title: string; detail: string }
  | { kind: "ready"; view: ExposureView };

type WalletApiError = { error?: string; message?: string };

function errorFor(status: number, body: WalletApiError | null): { title: string; detail: string } {
  if (status === 400) return { title: "Invalid address", detail: "Expected a Solana address: base58, 32 bytes." };
  if (status === 404 && body?.error === "not_recorded") {
    return {
      title: "This deployment runs on recorded data",
      detail:
        "Live wallet reads are switched off on this server (WALLET_RPC=off), and this address is not in the recorded snapshot. Try the example portfolio to see the panel.",
    };
  }
  if (status === 429) {
    return { title: "Too many wallet reads", detail: "This server limits wallet reads per connection. Wait a minute and try again, or open the example portfolio." };
  }
  if (status === 503 && body?.error === "server_busy") {
    return {
      title: "The server is busy",
      detail: "It is reading wallets for many visitors at once, not only you, and this address is not in the recorded data. Try again in a minute, or open the example portfolio.",
    };
  }
  if (status === 503) return { title: "Data sources unavailable", detail: "Neither CoinGecko nor the Solana RPC answered. Try again in a minute." };
  return { title: "Something went wrong", detail: `The wallet read failed (HTTP ${status}). Try again in a minute.` };
}

export function WalletExposure({ risk, example }: Props) {
  const router = useRouter();
  const params = useSearchParams();
  // Deep links: /wallet?example=1 and /wallet?address=<addr> (handy for demos and sharing).
  const exampleParam = params.get("example");
  const addressParam = params.get("address");
  const deepLinkAddress = exampleParam !== "1" && addressParam && isSolanaAddress(addressParam) ? addressParam : null;
  const [state, setState] = useState<State>(() =>
    exampleParam === "1" && example
      ? { kind: "ready", view: example }
      : deepLinkAddress
        ? { kind: "loading", address: deepLinkAddress }
        : { kind: "idle" },
  );
  const request = useRef(0);

  const showExample = useCallback(() => {
    if (!example) {
      setState({ kind: "error", address: "", title: "Example unavailable", detail: "The recorded snapshot is missing on this server." });
      return;
    }
    request.current++;
    setState({ kind: "ready", view: example });
  }, [example]);

  /** Fetches and stores the result; state changes only after the response (the caller sets "loading"). */
  const fetchAddress = useCallback(async (address: string) => {
    const id = ++request.current;
    try {
      const res = await fetch(`/api/wallet/${encodeURIComponent(address)}`, { headers: { accept: "application/json" } });
      const body = (await res.json().catch(() => null)) as (WalletHoldings & WalletApiError) | null;
      if (id !== request.current) return;
      if (!res.ok || !body || !Array.isArray(body.positions)) {
        setState({ kind: "error", address, ...errorFor(res.status, body) });
        return;
      }
      setState({ kind: "ready", view: exposureFromHoldings(body) });
    } catch {
      if (id !== request.current) return;
      setState({ kind: "error", address, title: "Network error", detail: "Could not reach the server. Check your connection and try again." });
    }
  }, []);

  const started = useRef(false);
  useEffect(() => {
    if (started.current || !deepLinkAddress) return;
    started.current = true;
    void fetchAddress(deepLinkAddress);
  }, [deepLinkAddress, fetchAddress]);

  const onExample = useCallback(() => {
    showExample();
    // On small screens the result starts below the fold: bring it into view.
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="exposure-result"]');
      if (el && el.getBoundingClientRect().top > window.innerHeight * 0.6) el.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    router.replace("/wallet?example=1", { scroll: false });
  }, [showExample, router]);

  const onAddress = useCallback(
    (address: string) => {
      started.current = true;
      setState({ kind: "loading", address });
      void fetchAddress(address);
      router.replace(`/wallet?address=${address}`, { scroll: false });
    },
    [fetchAddress, router],
  );

  return (
    <div className="flex flex-col gap-6">
      <ConnectOrPaste
        onAddress={onAddress}
        onExample={onExample}
        busy={state.kind === "loading"}
        initialAddress={addressParam && isSolanaAddress(addressParam) ? addressParam : ""}
      />

      <div aria-live="polite" className="flex flex-col gap-6">
        {state.kind === "loading" ? <LoadingPanel address={state.address} /> : null}
        {state.kind === "error" ? (
          <div role="alert" data-testid="wallet-error" className="rounded-lg border border-danger/40 bg-danger/5 p-4">
            <p className="font-semibold text-danger">{state.title}</p>
            <p className="mt-1 text-sm text-foreground/80">{state.detail}</p>
            {example ? (
              <button type="button" onClick={onExample} className="mt-3 text-sm text-accent underline underline-offset-2">
                Show the example portfolio instead
              </button>
            ) : null}
          </div>
        ) : null}
        {state.kind === "ready" ? <ExposureResult key={`${state.view.source}:${state.view.address ?? ""}`} view={state.view} risk={risk} /> : null}
      </div>

      <Disclaimer variant="block" />
    </div>
  );
}

function LoadingPanel({ address }: { address: string }) {
  return (
    <div data-testid="wallet-loading" className="flex flex-col gap-3" aria-busy="true">
      <p className="text-sm text-muted">
        Reading {address.slice(0, 4)}…{address.slice(-4)}: CoinGecko wallet balances, Solana token accounts and mint flags…
      </p>
      {[0, 1].map((i) => (
        <div key={i} className="h-40 animate-pulse rounded-lg border border-border bg-surface" />
      ))}
    </div>
  );
}

function ExposureResult({ view, risk }: { view: ExposureView; risk: RiskContext }) {
  const isExample = view.source === "example";
  const [limitInput, setLimitInput] = useState(() => String(defaultLossLimit(view.totalValueUsd)));
  const maxLoss = parseLossLimit(limitInput);
  const portfolio = useMemo(() => portfolioGapHistory(view.positions, risk.tickers), [view, risk]);
  const portfolioWithout = useMemo(() => {
    if (!portfolio) return null;
    const skip = extremeWeekendsFor(portfolio.tickers, risk.tickers);
    return skip.size === 0 ? null : portfolioGapHistory(view.positions, risk.tickers, { skipWeekends: skip });
  }, [portfolio, view, risk]);

  return (
    <section data-testid="exposure-result" data-source={view.source} className="flex scroll-mt-20 flex-col gap-5">
      {isExample ? (
        <div
          data-testid="example-label"
          role="note"
          className="rounded-lg border-2 border-warn bg-warn/10 px-4 py-3 text-center font-semibold uppercase tracking-wide text-warn"
        >
          {EXAMPLE_LABEL}
          <span className="mt-1 block text-xs font-normal normal-case tracking-normal text-warn/90">
            Made-up amounts of the 7 xStocks. Prices and Token-2022 mint flags are real, recorded on{" "}
            {risk.snapshotDate ? formatUtcDate(risk.snapshotDate) : "the snapshot date"}.
          </span>
        </div>
      ) : (
        <WalletHeader view={view} />
      )}

      {view.addressNotice ? <AddressNoticeBanner notice={view.addressNotice} /> : null}

      <PortfolioSummary view={view} portfolio={portfolio} without={portfolioWithout} risk={risk} />

      {view.positions.some((p) => p.valueUsd !== null) ? <LossLimitControl value={limitInput} onChange={setLimitInput} valid={maxLoss !== null} /> : null}

      {view.positions.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface p-4 text-sm text-muted" data-testid="no-positions">
          {view.addressNotice
            ? "No balances could be read for this address."
            : "No tokenized stocks of the universe (TSLAx, SPYx, NVDAx, AAPLx, GOOGLx, MSTRx, CRCLx) in this wallet."}
          {view.unknown.length > 0 ? ` Unknown (no source answered): ${view.unknown.join(", ")}.` : ""}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {view.positions.map((p) => (
            <ExposureCard
              key={p.mint}
              position={p}
              risk={risk.tickers[p.ticker]}
              balances={view.balances}
              mints={view.mints}
              maxLossUsd={maxLoss}
              inventory={view.addressNotice?.inventory ?? false}
            />
          ))}
        </div>
      )}

      {view.unknown.length > 0 && view.positions.length > 0 ? (
        <p className="text-xs text-warn">Balance unknown (no source answered): {view.unknown.join(", ")}.</p>
      ) : null}

      <p className="text-[11px] text-muted">
        Valuation: {view.valuation}. Gap statistics: every recorded weekend
        {risk.range ? ` from ${formatWeekend(risk.range.from)} to ${formatWeekend(risk.range.to)}` : ""}, {risk.observation.label} observation
        rules, fallback pool on; snapshot of {risk.snapshotDate ? formatUtcDate(risk.snapshotDate) : "—"}.
      </p>

    </section>
  );
}

function AddressNoticeBanner({ notice }: { notice: AddressNotice }) {
  return (
    <div
      role="note"
      data-testid="address-notice"
      data-kind={notice.kind}
      className="rounded-lg border-2 border-warn bg-warn/10 px-4 py-3 text-sm text-warn"
    >
      <p className="font-semibold uppercase tracking-wide">{notice.title}</p>
      <p className="mt-1 text-foreground/90">{notice.text}</p>
      {notice.suggestedOwner ? (
        <p className="mt-1 text-foreground/90">
          Did you mean the wallet that owns it?{" "}
          <a href={`/wallet?address=${notice.suggestedOwner}`} className="font-mono text-accent underline underline-offset-2">
            {notice.suggestedOwner.slice(0, 6)}…{notice.suggestedOwner.slice(-6)}
          </a>
        </p>
      ) : null}
    </div>
  );
}

function WalletHeader({ view }: { view: ExposureView }) {
  const addr = view.address ?? "";
  const rpcOnly = isRpcWithRecordedPrices(view);
  const amounts = rpcOnly ? view.rpc : view.balances;
  const recorded = amounts.origin === "snapshot";
  const notRead = !amounts.fetchedAt;
  return (
    <div className="flex flex-col gap-2" data-testid="wallet-header" data-amounts={rpcOnly ? "rpc" : "coingecko"}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-surface px-3 py-2 text-sm">
        <span className="font-mono text-xs text-muted" title={addr}>
          {addr.slice(0, 6)}…{addr.slice(-6)}
        </span>
        <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ${recorded || notRead ? "bg-foreground/10" : "bg-live text-background"}`}>
          {notRead ? "not read" : recorded ? "recorded" : amounts.origin === "mixed" ? "live + recorded" : "live"}
          {rpcOnly && !notRead ? " amounts · recorded prices" : ""}
        </span>
        <span className="text-xs text-muted">
          {rpcOnly ? "Token accounts" : "Balances"} {amounts.fetchedAt ? formatUtcDateTime(amounts.fetchedAt) : "—"} · mint flags{" "}
          {view.mints.fetchedAt ? formatUtcDateTime(view.mints.fetchedAt) : "—"}
          {rpcOnly && view.prices.fetchedAt ? ` · prices recorded ${formatUtcDateTime(view.prices.fetchedAt)}` : ""}
        </span>
      </div>
      {rpcOnly ? (
        <p role="note" data-testid="recorded-prices-note" className="rounded-md border border-warn/40 bg-warn/5 px-3 py-2 text-xs text-warn">
          No live CoinGecko prices on this server: amounts read live from Solana (getTokenAccountsByOwner, read-only), valued at
          the GeckoTerminal prices recorded on {view.prices.fetchedAt ? formatUtcDate(view.prices.fetchedAt) : "the snapshot date"}, not
          today&apos;s prices.
        </p>
      ) : null}
    </div>
  );
}

function PortfolioSummary({
  view,
  portfolio,
  without,
  risk,
}: {
  view: ExposureView;
  portfolio: PortfolioGapHistory | null;
  without: PortfolioGapHistory | null;
  risk: RiskContext;
}) {
  const pct = (usd: number) => (portfolio && portfolio.valueUsd > 0 ? formatPct(usd / portfolio.valueUsd, { signed: true }) : "");
  return (
    <div className="grid gap-3 rounded-lg border border-border bg-surface p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" data-testid="portfolio-summary">
      <div>
        <p className="text-xs uppercase tracking-wider text-muted">
          {view.addressNotice?.inventory ? "Inventory in tokenized stocks (not a person's holdings)" : "Value in tokenized stocks"}
        </p>
        <p className="font-mono text-3xl font-semibold tabular" data-testid="total-value">
          {formatUsd(view.totalValueUsd)}
        </p>
        <p className="text-xs text-muted">
          {view.positions.length} position{view.positions.length === 1 ? "" : "s"}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs uppercase tracking-wider text-muted">
            Monday gap on this portfolio <span className="normal-case tracking-normal">({HISTORICAL_LABEL})</span>
          </p>
          {portfolio ? <StatBadge n={portfolio.n} /> : null}
        </div>
        {portfolio ? (
          <>
            <p className="text-sm text-foreground/90" data-testid="portfolio-p5-sentence">
              {portfolio.p5Usd < 0 ? "1 in 20 recorded weekends cost this portfolio " : "1 in 20 recorded weekends changed this portfolio by "}
              <strong className="font-mono text-xl text-down tabular" data-testid="portfolio-p5">
                {formatUsd(portfolio.p5Usd < 0 ? Math.abs(portfolio.p5Usd) : portfolio.p5Usd, { signed: portfolio.p5Usd >= 0 })}
              </strong>
              {portfolio.p5Usd < 0 ? " or more" : " or less"}{" "}
              <span className="font-mono text-xs text-muted">({pct(portfolio.p5Usd)})</span>{" "}
              <Verify verification={portfolioVerification(portfolio, risk.tickers, view.positions)} />
            </p>
            <p className="text-xs text-muted">
              Worst weekend: <span className="font-mono text-down">{formatUsd(portfolio.worst.usd, { signed: true })}</span> (
              {formatWeekend(portfolio.worst.weekendId)}) · median{" "}
              <span className="font-mono">{formatUsd(portfolio.p50Usd, { signed: true })}</span>
              {without ? (
                <>
                  {" "}
                  · without extreme events: P5 <span className="font-mono">{formatUsd(without.p5Usd, { signed: true })}</span>, worst{" "}
                  <span className="font-mono">{formatUsd(without.worst.usd, { signed: true })}</span> (n = {without.n})
                </>
              ) : null}
            </p>
            <p className="text-[11px] text-muted">
              Σ value × g on the {portfolio.n} weekends where all {portfolio.tickers.length} held tickers have a usable measurement
              {portfolio.excludedTickers.length > 0 ? ` (left out: ${portfolio.excludedTickers.join(", ")})` : ""}. Snapshot of{" "}
              {risk.snapshotDate ? formatUtcDate(risk.snapshotDate) : "—"}.
            </p>
          </>
        ) : (
          <p className="text-sm text-muted">No valued position with recorded weekends.</p>
        )}
      </div>
    </div>
  );
}
