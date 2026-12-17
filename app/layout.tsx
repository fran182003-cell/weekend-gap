import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { Suspense } from "react";
import { Disclaimer } from "@/components/Disclaimer";
import { SiteNav, SiteNavFallback } from "@/components/SiteNav";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Weekend Gap · Tokenized stocks on Solana",
  description:
    "Wall Street closes on Friday, tokenized stocks keep trading on Solana. Weekend Gap measures the Monday gap with real CoinGecko onchain data and turns it into a trade ticket.",
};

export const viewport: Viewport = {
  themeColor: "#0b0e14",
  colorScheme: "dark",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      {/* Bottom padding leaves room for the fixed legal band. */}
      <body className="flex min-h-full flex-col pb-16">
        <header className="sticky top-0 z-30 border-b border-border bg-background/90 backdrop-blur">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
            <div className="flex items-baseline gap-3">
              <Link href="/" className="font-mono text-sm font-semibold uppercase tracking-widest">
                Weekend <span className="text-accent">Gap</span>
              </Link>
              <span className="hidden text-xs text-muted md:inline">
                Tokenized stocks on Solana: what happens between Friday&apos;s close and
                Monday&apos;s open
              </span>
            </div>
            <Suspense fallback={<SiteNavFallback />}>
              <SiteNav />
            </Suspense>
          </div>
        </header>
        <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 sm:px-6">{children}</div>
        <footer className="mx-auto w-full max-w-6xl px-4 pb-4 pt-8 text-xs text-muted sm:px-6">
          <p>
            Market data:{" "}
            <a
              href="https://www.coingecko.com/en/api/?utm_source=weekend-gap&utm_medium=referral"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent/90 underline decoration-dotted underline-offset-2 hover:text-foreground"
            >
              Powered by CoinGecko API
            </a>{" "}
            (onchain candles, trades and pools from GeckoTerminal). Token-2022 mint data read from
            Solana RPC. Open source under the MIT license.{" "}
            <Link
              href="/methodology"
              data-testid="footer-methodology"
              className="text-foreground/80 underline decoration-dotted underline-offset-2 hover:text-foreground"
            >
              Methodology: how every number is measured
            </Link>
            .
          </p>
        </footer>
        <Disclaimer />
      </body>
    </html>
  );
}
