// Shown wherever the app needs recorded weekends and there are none yet: the repository ships no market data
// (data/README.md), so a fresh clone starts here.
export function NoRecording({ className = "" }: { className?: string }) {
  return (
    <section
      role="status"
      data-testid="no-recording"
      className={`flex flex-col gap-3 rounded-lg border border-border bg-surface px-4 py-4 text-sm ${className}`}
    >
      <h2 className="text-base font-semibold">No recorded weekends yet</h2>
      <p className="max-w-3xl text-foreground/85">
        Weekend Gap is published as code only: CoinGecko&apos;s API terms do not allow redistributing its data. Record the weekends once with
        your own API key (Analyst plan or above) and every page fills in.
      </p>
      <ol className="ml-5 list-decimal space-y-1 text-foreground/85">
        <li>
          Copy <code>.env.example</code> to <code>.env</code> and set <code>COINGECKO_PRO_API_KEY</code>.
        </li>
        <li>
          Run <code>npm run snapshot</code>. It writes to <code>data/snapshot/</code>, which git ignores.
        </li>
        <li>Build and start the app again: <code>npm run build &amp;&amp; npm start</code>.</li>
      </ol>
    </section>
  );
}
