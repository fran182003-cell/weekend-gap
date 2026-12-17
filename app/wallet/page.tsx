// Wallet exposure page (A11 + A11b): what Monday's open could do to your tokenized stocks, in dollars, and what the
// issuer can do to them. Read-only: connect a wallet (public key only) or paste an address; or try the example.
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { Attribution } from "@/components/Attribution";
import { NoRecording } from "@/components/NoRecording";
import { WalletExposure } from "@/components/WalletExposure";
import { WalletProvider } from "@/components/WalletProvider";
import { getDataSource } from "@/lib/data/source";
import { formatUtcDate } from "@/lib/ui/format";
import { cachedWalletPageData } from "@/lib/wallet/page-data";

export const metadata: Metadata = {
  title: "Wallet exposure · Weekend Gap",
  description:
    "Your tokenized stocks on Solana: value, historical Monday-gap risk in dollars and the Token-2022 controls of each mint. Read-only.",
};

export default async function WalletPage() {
  const data = await cachedWalletPageData();
  return (
    <main className="flex flex-col gap-6 py-8">
      <header className="flex flex-col gap-2">
        <p className="font-mono text-xs uppercase tracking-widest text-accent">Wallet exposure</p>
        <h1 className="text-2xl font-semibold leading-tight sm:text-3xl">How much could Monday&apos;s open move your tokenized stocks?</h1>
        <p className="max-w-3xl text-sm text-muted sm:text-base">
          Wall Street is closed on weekends, xStocks on Solana are not. For each position we show its value, the historical
          Friday-close-to-Monday-open gap in dollars, and what the issuer can do to the token (pause, freeze, move tokens).
          Read-only: nothing to sign.
        </p>
      </header>

      {!data.ok ? (
        <NoRecording />
      ) : null}

      <WalletProvider>
        <Suspense fallback={<div className="h-24 animate-pulse rounded-lg border border-border bg-surface" />}>
          <WalletExposure risk={data.risk} example={data.example} />
        </Suspense>
      </WalletProvider>

      <footer className="flex flex-col gap-1 border-t border-border pt-4">
        <Attribution kind="api" note="wallet balances and token prices" />
        <Attribution kind="onchain" note="5-min candles behind the gap statistics" />
        <Attribution kind="solana-rpc" note="Token-2022 mint flags and token accounts" />
        <Suspense fallback={<p className="text-[11px] text-muted">Mode: …</p>}>
          <ModeLine snapshotDate={data.risk.snapshotDate} />
        </Suspense>
      </footer>
    </main>
  );
}

// The data mode is read per request, never at build time: a build that saw a key must not label a snapshot server "live".
async function ModeLine({ snapshotDate }: { snapshotDate: string | null | undefined }) {
  await connection();
  const status = getDataSource().status();
  return (
    <p className="text-[11px] text-muted" data-testid="wallet-mode">
      Mode: {status.effective === "live" ? "live CoinGecko API" : "recorded snapshot"}
      {snapshotDate ? ` · snapshot of ${formatUtcDate(snapshotDate)}` : ""} · Solana RPC:{" "}
      {status.solana.rpc === "none" ? "recorded responses only" : status.solana.rpc}
    </p>
  );
}
