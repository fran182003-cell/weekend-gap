// 404 page: same dark layout as the rest of the app (header, footer, legal band come from the root layout).
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found · Weekend Gap" };

export default function NotFound() {
  return (
    <main className="flex flex-col items-start gap-4 py-16 sm:py-24" data-testid="not-found">
      <p className="font-mono text-xs uppercase tracking-widest text-accent">404 · Weekend Gap</p>
      <h1 className="max-w-2xl text-2xl font-semibold leading-tight sm:text-4xl">This page does not exist.</h1>
      <p className="max-w-xl text-sm text-muted sm:text-base">
        The link may be mistyped, or the ticker or weekend was never recorded. The Desk shows every recorded weekend of the tokenized stocks on Solana, with Monday hidden until you reveal it.
      </p>
      <div className="flex flex-wrap gap-3">
        <Link href="/" className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-background hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
          Back to the Desk
        </Link>
        <Link href="/methodology" className="rounded-md border border-border px-4 py-2 text-sm text-muted hover:text-foreground">
          How it is measured
        </Link>
      </div>
    </main>
  );
}
