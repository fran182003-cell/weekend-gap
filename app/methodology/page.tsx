// Methodology (B9, correction 1): how a weekend is measured, which weekends are left out and why, the fallback pool
// against the strict criterion, the extreme event and the statistics with and without it, how costs are measured,
// the limitations, and how to check the snapshot.
//
// The prose is fixed; every count and statistic comes from `cachedMethodology()` (lib/api/methodology.ts), computed
// from the recorded snapshot with the same engine as the API. Long version with the code references:
// docs/METHODOLOGY.md.
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Suspense } from "react";

import { Attribution } from "@/components/Attribution";
import { Disclaimer } from "@/components/Disclaimer";
import { NoRecording } from "@/components/NoRecording";
import { cachedMethodology } from "@/lib/api/cached";
import {
  EXAMPLE_TICKER,
  EXAMPLE_WEEKEND,
  type CriterionRow,
  type MethodologyModel,
  type VariantFigures,
  type WeekendLowRow,
  type WeekendLows,
} from "@/lib/api/methodology";
import { MAX_TRADE_PAGES, TRADES_PER_PAGE } from "@/lib/data/trades";
import { WINDOW_LEAD_SEC, WINDOW_TAIL_SEC } from "@/lib/data/windows";
import { MIDPOINT_LOOKBACK_SEC, MIN_TRADES_PER_SIDE, SIZE_BUCKETS, type CostSummary } from "@/lib/gap/cost";
import { ANOMALOUS_PRICE_RATIO, EXCLUSION_LABELS, type ExclusionReason } from "@/lib/gap/metrics";
import { STALENESS_LIMITS_MIN } from "@/lib/gap/points";
import { SMALL_SAMPLE_N, type Extreme, type Proportion } from "@/lib/gap/stats";
import { CASE_8K_ACCEPTED_ET, CASE_8K_INDEX_URL } from "@/lib/ui/nvda-case";
import { formatPct, formatUsd, formatUsdCompact, shortHash } from "@/lib/ui/format";

export const metadata: Metadata = {
  title: "Methodology · Weekend Gap",
  description:
    "How Weekend Gap measures the Monday gap of tokenized stocks on Solana: the three prices, the pool rules, the exclusions with their counts, the extreme event, the observed costs and the limitations.",
};

const SECTIONS = [
  { id: "metrics", title: "m, g and r" },
  { id: "pools", title: "Which pool is measured" },
  { id: "exclusions", title: "Exclusions" },
  { id: "extreme-events", title: "Extreme events" },
  { id: "statistics", title: "Statistics" },
  { id: "costs", title: "Costs" },
  { id: "limitations", title: "Limitations" },
  { id: "sources", title: "Sources and checking" },
] as const;

// ---------------------------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------------------------

const NA = "—";
const pct2 = (x: number | null | undefined) => (x === null || x === undefined ? NA : formatPct(x, { digits: 2, signed: true }));
const pct1 = (x: number) => formatPct(x, { digits: 1 });
const price = (x: number | null) => (x === null ? NA : x.toFixed(2));
const extreme = (e: Extreme | null, withTicker = false) =>
  e === null ? NA : `${pct2(e.value)} (${withTicker && e.ticker ? `${e.ticker}, ` : ""}${e.weekendId})`;
const proportion = (p: Proportion | null) =>
  p === null ? NA : `${p.k} / ${p.n} = ${pct1(p.p)} (95 % CI ${pct1(p.lo)}–${pct1(p.hi)})`;
const skill = (x: number | null) => (x === null ? NA : x.toFixed(3));
const int = (x: number) => x.toLocaleString("en-US");

function Code({ children }: { children: ReactNode }) {
  return <code className="break-all rounded bg-foreground/5 px-1 font-mono text-[0.85em] text-foreground">{children}</code>;
}

function A({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline decoration-dotted underline-offset-2 hover:text-foreground">
      {children}
    </a>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} data-testid={`methodology-${id}`} className="scroll-mt-20 flex flex-col gap-3">
      <h2 id={`${id}-title`} className="text-xl font-semibold">
        <a href={`#${id}`} className="hover:text-accent">
          {title}
        </a>
      </h2>
      {children}
    </section>
  );
}

function Table({ head, rows, caption }: { head: ReactNode[]; rows: ReactNode[][]; caption?: string }) {
  return (
    <div className="relative overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-max border-collapse text-left text-xs sm:text-sm">
        {caption ? <caption className="sr-only">{caption}</caption> : null}
        <thead className="bg-surface text-muted">
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col" className="border-b border-border px-3 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-border/60 last:border-0">
              {r.map((c, j) => (
                <td key={j} className={`px-3 py-1.5 ${j === 0 ? "font-medium" : "tabular font-mono"}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function P({ children }: { children: ReactNode }) {
  return <p className="max-w-3xl text-sm leading-relaxed text-foreground/90">{children}</p>;
}

// ---------------------------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------------------------

export default function MethodologyPage() {
  return (
    <main className="flex flex-col gap-8 py-6 sm:py-10" data-testid="methodology">
      <header className="flex flex-col gap-3">
        <p className="font-mono text-xs uppercase tracking-widest text-accent">Methodology</p>
        <h1 className="max-w-4xl text-2xl font-semibold leading-tight sm:text-3xl">
          How every number on Weekend Gap is measured, what is left out, and how to check it yourself.
        </h1>
        <p className="max-w-3xl text-sm text-muted">
          Prices are 5-minute onchain candles from GeckoTerminal, read through the{" "}
          <A href="https://www.coingecko.com/en/api/?utm_source=weekend-gap&utm_medium=referral">CoinGecko API</A> and
          recorded with a hash. Every count and statistic below is computed when the page is built, from the recorded
          snapshot, with the same code that serves the Desk and the ticker pages. Nothing is typed by hand.
        </p>
        <nav aria-label="On this page" className="flex flex-wrap gap-2 text-xs">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} className="rounded border border-border px-2 py-1 text-muted hover:border-accent/60 hover:text-foreground">
              {s.title}
            </a>
          ))}
        </nav>
      </header>
      <Suspense fallback={<MethodologySkeleton />}>
        <MethodologyContent />
      </Suspense>
      <Disclaimer variant="block" />
    </main>
  );
}

function MethodologySkeleton() {
  return (
    <div aria-busy="true" aria-label="Computing the figures from the snapshot" className="flex flex-col gap-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-32 animate-pulse rounded-lg border border-border bg-surface" />
      ))}
    </div>
  );
}

async function MethodologyContent() {
  let model: MethodologyModel | null;
  try {
    model = await cachedMethodology();
  } catch (e) {
    return (
      <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">
        The figures could not be computed from the snapshot: {e instanceof Error ? e.message : String(e)}
      </p>
    );
  }
  if (!model) {
    return (
      <div className="flex flex-col gap-3">
        <NoRecording />
        <p className="text-sm text-muted">
          This page computes every count from your recording. The rules themselves are in <Code>docs/METHODOLOGY.md</Code>.
        </p>
      </div>
    );
  }
  const m = model;
  const s = m.snapshot;
  return (
    <div className="flex flex-col gap-10">
      <p className="text-xs text-muted" data-testid="methodology-snapshot">
        Snapshot <Code>{s.name}</Code> (recorded {s.date}): {s.weekends} market weekends from {s.firstWeekend ?? NA} to{" "}
        {s.lastWeekend ?? NA}, {s.tickers.length} tokens ({s.tickers.join(", ")}), {int(s.entries)} recorded responses. Default
        observation time Sunday 19:00 ET unless a table says otherwise.
      </p>
      <Metrics m={m} />
      <Pools m={m} />
      <Exclusions m={m} />
      <ExtremeEvents m={m} />
      <Statistics m={m} />
      <Costs m={m} />
      <Limitations m={m} />
      <Sources m={m} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------------------------------

function Metrics({ m }: { m: MethodologyModel }) {
  const e = m.example;
  return (
    <Section id="metrics" title="m, g and r: the three numbers of a weekend">
      <P>
        Each weekend has three prices, all closes of 5-minute onchain candles of one pool. None of them is the official NYSE
        price of the stock.
      </P>
      <Table
        caption="The three prices of a weekend"
        head={["Point", "Reference candle", "Meaning"]}
        rows={[
          ["C_fri", "starts at the NYSE close − 5 min (16:00 ET, 13:00 ET on early closes)", "Friday close, onchain"],
          ["P_obs", "contains the observation time: Sunday 19:00 ET (default), Sunday 12:00 or Saturday 12:00 ET", "Weekend price"],
          ["O_mon", "starts at the next NYSE open, 09:30 ET (the 09:30–09:35 candle)", "Monday open, onchain"],
        ]}
      />
      <pre className="overflow-x-auto rounded-lg border border-accent/30 bg-accent/5 px-4 py-3 font-mono text-sm text-foreground">
        {`m = P_obs / C_fri − 1    weekend move
g = O_mon / C_fri − 1    Monday gap
r = O_mon / P_obs − 1    buy at the weekend price, sell at the Monday open (before costs)`}
      </pre>
      <P>
        The price of a point is the close of the last candle with volume that starts at or before its reference candle; nothing
        is interpolated. A point is <strong>stale</strong> when that last trade is more than {STALENESS_LIMITS_MIN.c_fri} min old
        for C_fri and O_mon, or more than {STALENESS_LIMITS_MIN.p_obs} min for P_obs. A metric exists only when both of its
        prices are fresh. NYSE holidays, early closes and both DST changes come from the NYSE calendar for 2025–2027; a date
        outside it raises an error instead of guessing.
      </P>
      {e ? (
        <div className="rounded-lg border border-border bg-surface px-4 py-3 text-sm" data-testid="methodology-example">
          <p className="mb-1 font-mono text-[11px] uppercase tracking-widest text-muted">
            Worked example · {e.ticker}, weekend {e.weekendId} · pool {shortHash(e.pool ?? "", 8, 4)}
          </p>
          <p className="font-mono tabular">
            C_fri = {price(e.cFri)} · P_obs = {price(e.pObs)} · O_mon = {price(e.oMon)}
          </p>
          <p className="font-mono tabular">
            m = {pct2(e.m)} · g = {price(e.oMon)} / {price(e.cFri)} − 1 = {pct2(e.g)} · r = {pct2(e.r)}
          </p>
          <p className="mt-1 text-xs text-muted">
            Open the <Link href={`/t/${e.ticker}?weekend=${e.weekendId}`} className="text-accent underline decoration-dotted underline-offset-2">{e.ticker} page for this weekend</Link>{" "}
            and press <em>verify</em> next to g to see the same calculation with the receipt of the candle file.
          </p>
        </div>
      ) : (
        <P>
          The worked example ({EXAMPLE_TICKER}, weekend {EXAMPLE_WEEKEND}) is not in this snapshot.
        </P>
      )}
    </Section>
  );
}

function criterionCells(r: CriterionRow): ReactNode[] {
  return [
    r.ticker,
    r.listed,
    `${r.defaultUsable} (${r.defaultFallback})`,
    r.defaultExcluded,
    r.strictUsable,
    r.strictExcluded,
    `${pct2(r.p5Default)} / ${pct2(r.p5Strict)}`,
    `${pct2(r.worstDefault?.value)} / ${pct2(r.worstStrict?.value)}`,
  ];
}

function Pools({ m }: { m: MethodologyModel }) {
  const sun = m.criteria.find((c) => c.obs === "sun19") ?? m.criteria[0];
  const spy = sun?.rows.find((r) => r.ticker === "SPYx");
  const differing = sun ? sun.rows.filter((r) => r.differ > 0).map((r) => `${r.ticker} ${r.differ}`) : [];
  return (
    <Section id="pools" title="Which pool is measured: fallback pool against the strict criterion">
      <P>
        A token can trade in several pools. A weekend is always measured on <strong>one</strong> pool; prices from different
        pools are never mixed. Candidate pools have a stablecoin quote and a reserve of at least{" "}
        {formatUsdCompact(m.snapshot.minReserveUsd)} on the recording date ({m.snapshot.candidatePools} pools for the{" "}
        {m.snapshot.tickers.length} tokens). They are ranked by their USD volume between the Friday close and the Monday open.
      </P>
      <ul className="ml-5 max-w-3xl list-disc space-y-1 text-sm text-foreground/90">
        <li>
          <strong>Default (fallback pool)</strong>: measure the first pool in that ranking whose three points are fresh. If none
          is, measure the top pool and exclude the weekend.
        </li>
        <li>
          <strong>Strict</strong>: always measure the top-volume pool.
        </li>
      </ul>
      <P>
        The default rule reads only trade timestamps, never a price or a result, so it cannot choose a pool for its number. It
        can turn an exclusion into a measurement on a thinner pool; it never swaps one measurement for another. Both results are
        served: every weekend where they differ carries its strict result, and the statistics carry both versions.
      </P>
      {sun ? (
        <>
          <Table
            caption={`Default and strict criterion per ticker, ${sun.label}`}
            head={["Ticker", "Weekends listed", "Default usable (fallback)", "Default excluded", "Strict usable", "Strict excluded", "P5 of g, default / strict", "Worst g, default / strict"]}
            rows={[...sun.rows.map(criterionCells), criterionCells(sun.all)]}
          />
          <P>
            The two criteria differ on {sun.all.differ} weekends ({differing.join(", ") || "none"}), which are the{" "}
            {sun.all.defaultFallback} weekends measured on a fallback pool: strict excludes them.
            {spy && spy.worstDefault && spy.worstStrict && spy.worstDefault.value !== spy.worstStrict.value
              ? ` Where it shows: SPYx's worst Monday gap is ${extreme(spy.worstDefault)} under the default and ${extreme(spy.worstStrict)} under strict.`
              : ""}
          </P>
          <Table
            caption="Usable weekends by observation time and criterion"
            head={["Observation", "Default n", "Strict n", "Weekends that differ"]}
            rows={m.criteria.map((c) => [c.label, c.all.defaultUsable, c.all.strictUsable, c.all.differ])}
          />
        </>
      ) : null}
      <P>
        Limitation: a fallback pool is thinner, so its price is noisier. Each fallback weekend is labelled in the ticker&apos;s
        history table, and the strict numbers are always available next to the default ones.
      </P>
    </Section>
  );
}

function reasonsLabel(reasons: ExclusionReason[]): ReactNode {
  return (
    <span className="font-mono text-xs">
      {reasons.map((r, i) => (
        <span key={r}>
          {i > 0 ? " + " : ""}
          {r}
        </span>
      ))}
    </span>
  );
}

function Exclusions({ m }: { m: MethodologyModel }) {
  const x = m.exclusions;
  const zero = (Object.keys(EXCLUSION_LABELS) as ExclusionReason[]).filter((r) => !x.byReason[r]);
  const other = m.criteria.filter((c) => c.obs !== "sun19");
  return (
    <Section id="exclusions" title="Exclusion rules and their counts">
      <P>
        A weekend enters the statistics only when its three points are fresh on the measured pool and it passes the
        anomalous-price check. Excluded weekends stay in each ticker&apos;s history table with their reason. The rules were
        fixed from data availability and data errors before any statistic was computed; none of them looks at whether a
        result is large or small.
      </P>
      <Table
        caption="Exclusion rules"
        head={["Reason", "Rule"]}
        rows={(Object.keys(EXCLUSION_LABELS) as ExclusionReason[]).map((r) => [<Code key={r}>{r}</Code>, EXCLUSION_LABELS[r]])}
      />
      <P>
        <strong>
          Default criterion, Sunday 19:00 ET, {x.listed} ticker-weekends: {x.usable} usable, {x.excluded} excluded, {x.pending}{" "}
          pending.
        </strong>{" "}
        By combination of reasons (each weekend counted once):
      </P>
      <Table
        caption="Excluded weekends by combination of reasons"
        head={["Reasons", "Weekends"]}
        rows={[
          ...x.combos.map((c) => [reasonsLabel(c.reasons), c.count]),
          ...(zero.length ? [[reasonsLabel(zero), 0]] : []),
          [<strong key="t">Total</strong>, <strong key="n">{x.combos.reduce((a, c) => a + c.count, 0)}</strong>],
        ]}
      />
      <P>
        By reason (a weekend with two reasons counts in both):{" "}
        {(Object.keys(EXCLUSION_LABELS) as ExclusionReason[])
          .filter((r) => x.byReason[r])
          .map((r) => `${r} ${x.byReason[r]}`)
          .join(", ")}
        .
        {x.noTrades.length
          ? ` The no_trades weekends: ${x.noTrades.map((w) => `${w.ticker} ${w.weekendId}`).join(", ")} (pools existed but did not trade in the window).`
          : ""}
      </P>
      {other.length ? (
        <P>
          With an earlier observation time P_obs falls in a quieter hour and more weekends are excluded:{" "}
          {other.map((c) => `${c.all.defaultExcluded} with ${c.label} (stale_p_obs ${c.excludedByReason.stale_p_obs ?? 0})`).join(" and ")}.
          The snapshot stores the pools the Sunday 19:00 ET observation needs, so at those times a lower-volume pool that was not
          stored might have priced a weekend; those weekends carry a coverage note ({other.map((c) => `${c.coverageNotes} with ${c.label}`).join(", ")}),
          and their exclusion counts may be slightly high.
        </P>
      ) : null}
      <P>
        <strong>Anomalous price.</strong> A weekend is excluded when, among its fresh prices, the highest is more than{" "}
        {ANOMALOUS_PRICE_RATIO}× the lowest. In this snapshot it excludes {x.byReason.anomalous_price ?? 0} weekends; the largest
        ratio of a usable weekend is{" "}
        {x.maxUsableRatio ? `${x.maxUsableRatio.value.toFixed(3)} (${x.maxUsableRatio.ticker} ${x.maxUsableRatio.weekendId}, a real move)` : NA},
        so the bound leaves a wide margin. Errors smaller than ×{ANOMALOUS_PRICE_RATIO} are not caught by it.
      </P>
      <P>
        Why the rule exists: in its launch weekend a thin pool can print a price several times away from the other points of the same
        weekend. That is bad data, not a market move, and one such weekend would dominate every statistic.
      </P>
    </Section>
  );
}

function variantRows(label: string, a: VariantFigures, w: VariantFigures, withTicker: boolean): ReactNode[][] {
  return [
    [`${label} n`, a.n, w.n],
    [`${label} best g`, extreme(a.bestG, withTicker), extreme(w.bestG, withTicker)],
    [`${label} P95 of g`, pct2(a.p95G), pct2(w.p95G)],
    [`${label} mean of g`, pct2(a.meanG), pct2(w.meanG)],
    [`${label}: Monday open above Friday close`, proportion(a.aboveFriday), proportion(w.aboveFriday)],
    [`${label}: MAE skill of m`, skill(a.maeSkill), skill(w.maeSkill)],
  ];
}

function ExtremeEvents({ m }: { m: MethodologyModel }) {
  const x = m.extreme;
  const e = m.example;
  return (
    <Section id="extreme-events" title="Extreme events: flagged, never excluded">
      <P>
        Some weekends have a very large Monday gap explained by a verified corporate fact. They are real data, so they stay in
        the statistics. They are flagged, and every statistic is shown twice: with every usable weekend, and without the
        flagged ones, each with its own n. A weekend is flagged because a verified corporate fact explains it, never because
        its number is large; the list is curated by hand, with one neutral sentence and its sources.
      </P>
      {x === null ? (
        <P>No extreme event is flagged in this snapshot.</P>
      ) : (
        <>
          <ul className="flex flex-col gap-2" data-testid="methodology-events">
            {x.events.map((ev) => (
              <li key={`${ev.ticker}-${ev.weekendId}`} className="rounded-lg border border-warn/30 bg-warn/5 px-4 py-3 text-sm">
                <p className="font-mono text-[11px] uppercase tracking-widest text-warn">
                  Extreme event · {ev.ticker}, weekend {ev.weekendId} · g = {pct2(ev.g)}
                </p>
                <p className="mt-1">{ev.label}</p>
                <p className="mt-1 text-xs text-muted">
                  Sources (checked {ev.verifiedAt}):{" "}
                  {ev.sources.map((src, i) => (
                    <span key={src.url}>
                      {i > 0 ? " · " : ""}
                      <A href={src.url}>{src.title}</A>
                    </span>
                  ))}
                </p>
              </li>
            ))}
          </ul>
          {e && e.ticker === x.ticker ? (
            <P>
              What the snapshot shows for {e.ticker} on {e.weekendId}: on Sunday at 19:00 ET the token was {pct2(e.m)} above the
              Friday close and the Monday open came at {pct2(e.g)} (r = {pct2(e.r)}): the weekend price did not anticipate the gap.
              {e.otherPools.count > 0 && e.otherPools.min !== null && e.otherPools.max !== null
                ? ` The other ${e.otherPools.count} stored pools give g between ${pct2(e.otherPools.min)} and ${pct2(e.otherPools.max)}.`
                : ""}
              {e.priceRatio !== null ? ` Its price ratio is ${e.priceRatio.toFixed(3)}, below the ×${ANOMALOUS_PRICE_RATIO} bound, so it is usable.` : ""}{" "}
              The 8-K was accepted on SEC EDGAR at {CASE_8K_ACCEPTED_ET} ET on Monday (<A href={CASE_8K_INDEX_URL}>filing index</A>);
              the <Link href="/#nvda-case" className="text-accent underline decoration-dotted underline-offset-2">case on the Desk</Link>{" "}
              walks through the 5-minute candles around it.
            </P>
          ) : null}
          <Table
            caption="Statistics with and without extreme events"
            head={["Statistic (default, Sunday 19:00 ET)", "All", "Without extreme events"]}
            rows={[...variantRows(x.ticker, x.tickerAll, x.tickerWithout, false), ...variantRows("All tickers", x.aggregateAll, x.aggregateWithout, true)]}
          />
          <P>
            Percentiles barely move because one weekend sits beyond the 95th percentile either way; the mean and the best case
            move a lot. That is why both versions are shown side by side.
          </P>
        </>
      )}
      {m.weekendLows ? <WeekendLowsCase lows={m.weekendLows} /> : null}
    </Section>
  );
}

const hhmm = (isoTime: string) => `${isoTime.slice(11, 16)} UTC`;
const dollars = (x: number) => (x < 100 ? `$${x.toFixed(2)}` : `$${Math.round(x).toLocaleString("en-US")}`);

/** B9 #12: a second case, from candles only. Every figure is computed in lib/api/methodology.ts; the prose has no numbers of its own. */
function WeekendLowsCase({ lows }: { lows: WeekendLows }) {
  const rows = lows.rows;
  const thinnest = rows.reduce((a, b) => (b.lowCandleVolumeUsd < a.lowCandleVolumeUsd ? b : a), rows[0]);
  const deepest = rows.reduce((a, b) => (b.lowVsFriday < a.lowVsFriday ? b : a), rows[0]);
  const inside = (r: WeekendLowRow) => r.g !== null && r.gP5 !== null && r.gP95 !== null && r.g >= r.gP5 && r.g <= r.gP95;
  const insideList = rows.filter(inside);
  const outsideList = rows.filter((r) => r.g !== null && !inside(r));
  const next = thinnest.after ?? undefined;
  const lowTimes = [...new Set(rows.map((r) => hhmm(r.lowAtIso)))].join(" and ");
  return (
    <div className="flex flex-col gap-3" data-testid="methodology-weekend-lows">
      <h3 className="text-base font-semibold">A weekend low can be a thin pool, not the market</h3>
      <P>
        A second case, different from the NVDAx one: on Saturday {lows.day} the four tokens below printed their lowest 5-minute
        price of the weekend at {lowTimes}, within minutes of each other. The table is computed from the recorded 5-minute candles
        of each token&apos;s measured pool (default criterion): the lowest <Code>low</Code> among the candles with trades, from the
        Friday close to the end of Saturday (UTC), the volume of that candle, and the Monday gap <Code>g</Code> of the same weekend.
      </P>
      <Table
        caption={`Lowest 5-minute price of Saturday ${lows.day} and the Monday gap of the same weekend`}
        head={["Ticker", "Pool", "Friday close", "Saturday low", "vs Friday close", "Volume of the low's candle", "Saturday candles with trades", "Monday open", "g", "g within P5–P95?"]}
        rows={rows.map((r) => [
          r.ticker,
          shortHash(r.pool, 8, 4),
          price(r.cFri),
          `${price(r.low)} at ${hhmm(r.lowAtIso)}`,
          pct2(r.lowVsFriday),
          dollars(r.lowCandleVolumeUsd),
          `${r.saturdayTradedCandles} of 288`,
          price(r.oMon),
          pct2(r.g),
          r.g === null ? NA : inside(r) ? `yes (${pct2(r.gP5)} to ${pct2(r.gP95)})` : `no (${pct2(r.gP5)} to ${pct2(r.gP95)})`,
        ])}
      />
      <P>
        {deepest.ticker === thinnest.ticker
          ? `The deepest low and the thinnest one are both ${thinnest.ticker}'s (${pct2(deepest.lowVsFriday)}): `
          : `The deepest low is ${deepest.ticker}'s (${pct2(deepest.lowVsFriday)}); the thinnest is ${thinnest.ticker}'s: `}
        the candle that holds its low traded {dollars(thinnest.lowCandleVolumeUsd)}, and only {thinnest.saturdayTradedCandles} of the 288
        Saturday candles of that pool had any trade. A price printed by {dollars(thinnest.lowCandleVolumeUsd)} of trading says little
        about what the token was worth; a low on {dollars(Math.max(...rows.map((r) => r.lowCandleVolumeUsd)))} of volume is harder to dismiss.
        The statistics above never use these lows: <Code>g</Code> is Friday close to Monday open.
      </P>
      <P>
        On Monday, {insideList.map((r) => r.ticker).join(", ")} opened with a <Code>g</Code> inside the usual range of the ticker
        (between its own P5 and P95): {insideList.map((r) => `${r.ticker} ${pct2(r.g)}`).join(", ")}. For these, the Saturday low left no Monday gap.
        {outsideList.length > 0
          ? ` ${outsideList.map((r) => `${r.ticker} did open outside its usual range (g = ${pct2(r.g)})`).join("; ")}: that is a Monday gap like any other weekend, counted in the statistics, and a different measurement from its Saturday low (${pct2(outsideList[0].lowVsFriday)}); this case does not explain it.`
          : ""}
      </P>
      {thinnest.around.length > 0 ? (
        <details className="max-w-3xl text-sm">
          <summary className="cursor-pointer text-muted">{thinnest.ticker} 5-minute candles around its low</summary>
          <div className="mt-2">
            <Table
              caption={`${thinnest.ticker} candles around the Saturday low`}
              head={["Candle (UTC)", "Open", "High", "Low", "Close", "Volume"]}
              rows={thinnest.around.map((c) => [hhmm(c.startIso), price(c.open), price(c.high), price(c.low), price(c.close), dollars(c.volumeUsd)])}
            />
          </div>
        </details>
      ) : null}
      <p className="max-w-3xl rounded border border-border bg-surface px-3 py-2 text-xs leading-relaxed text-muted" data-testid="weekend-lows-unexplained">
        <strong className="text-foreground/80">Not explained.</strong>{" "}
        {next
          ? `The ${thinnest.ticker} price came back: the candle starting at ${hhmm(next.startIso)} opens at ${price(next.open)} and closes at ${price(next.close)} (${pct2(next.close / next.open - 1)}) on ${dollars(next.volumeUsd)} of volume. `
          : ""}
        What took it back is not shown here. The snapshot stores no trade of that Saturday (trades are kept only as address-free
        aggregates of the Sunday-evening and Monday-open windows, because the trade list names the wallets), and the live read of
        the trade list made while this case was investigated did not identify the swap either. No cause is claimed for any of the
        four lows. Counts of trades or of traders behind each low are not given for the same reason: they cannot be recomputed from
        what is recorded.
      </p>
    </div>
  );
}

function Statistics({ m }: { m: MethodologyModel }) {
  const a = m.aggregate;
  return (
    <Section id="statistics" title="Statistics">
      <ul className="ml-5 max-w-3xl list-disc space-y-1 text-sm text-foreground/90">
        <li>Only usable weekends enter the numbers. Every statistic reports its n, the weekends excluded by reason and how many were measured on a fallback pool.</li>
        <li>Proportions (&quot;Monday open above the Friday close&quot;: g &gt; 0; &quot;above the weekend price&quot;: r &gt; 0, strictly greater) carry a 95 % Wilson score interval.</li>
        <li>Percentiles P5, P50 and P95 by linear interpolation between order statistics (Hyndman–Fan type 7, the default of R and NumPy).</li>
        <li>Worst and best case with the weekend (and ticker) where they happened.</li>
        <li>
          Does the weekend price tell you anything about Monday? <Code>skill = 1 − mean|g − m| / mean|g|</Code>: above 0, the weekend price was closer to the
          Monday open than the Friday close was.
        </li>
        <li>A &quot;small sample&quot; badge when n &lt; {SMALL_SAMPLE_N}.</li>
        <li>Aggregates pool several tickers and are labelled as not independent: the same news moves every stock on the same weekend, so their intervals are optimistic.</li>
      </ul>
      <Table
        caption="All seven tickers pooled, default criterion, Sunday 19:00 ET"
        head={[`All tickers, default, Sunday 19:00 ET (n = ${a.n})`, "Value"]}
        rows={[
          ["Monday open above the Friday close", proportion(a.aboveFriday)],
          ["Monday open above the Sunday 19:00 price", proportion(a.aboveWeekend)],
          ["g: P5 / P50 / P95", `${pct2(a.gP5)} / ${pct2(a.gP50)} / ${pct2(a.gP95)}`],
          ["Worst g", extreme(a.worstG, true)],
          ["MAE skill of m as a forecast of g", `${skill(a.maeSkill)} (${skill(a.maeSkillWithout)} without extreme events)`],
        ]}
      />
      <P>
        Reading: the weekend price moves part of the way toward the Monday open, far from the whole gap, and the tails in both
        directions are several percent. These figures describe past weekends; they do not predict any future one.
      </P>
    </Section>
  );
}

function costCell(c: CostSummary | undefined, of?: number): string {
  if (!c || c.n === 0 || c.median_spread === null) return "not enough trades";
  const base = `${pct2(c.median_spread)} (n ${c.n}${of !== undefined ? ` of ${of}` : ""}${c.negative ? `; ${c.negative} negative` : ""})`;
  return base;
}

function Costs({ m }: { m: MethodologyModel }) {
  const c = m.cost;
  const [b0, b1, b2] = SIZE_BUCKETS;
  return (
    <Section id="costs" title="How the trading cost is measured">
      <P>
        r is a result before costs. The cost is measured from the real trades of the same pool in two windows of every usable
        weekend: Sunday 18:00–20:00 ET (the observation time ± 1 h) and Monday 09:30–10:00 ET, with the{" "}
        <A href="https://docs.coingecko.com/reference/pool-trades-contract-address-range">trades/range endpoint</A>. The price of a
        trade is the ratio of the amounts swapped, so the pool fee and the price impact are inside it. An AMM publishes no bid and
        ask, so the midpoint comes from the trades themselves:
      </P>
      <pre className="overflow-x-auto rounded-lg border border-accent/30 bg-accent/5 px-4 py-3 font-mono text-xs text-foreground sm:text-sm">
        {`m_i = (VWAP of buys + VWAP of sells in the ${MIDPOINT_LOOKBACK_SEC} s before trade i) / 2
e_i = 2 · d_i · (price_i − m_i) / m_i        d_i = +1 buy, −1 sell
spread = (Ē_buy + Ē_sell) / 2                volume-weighted per side and size bucket
cost   = max(0, spread / 2)                  one way`}
      </pre>
      <P>
        A size bucket reports a spread only with at least {MIN_TRADES_PER_SIDE} buys and {MIN_TRADES_PER_SIDE} sells; otherwise
        it says &quot;not enough trades&quot; and shows no number, never an extrapolation from a smaller size. Across weekends a
        ticker&apos;s typical cost is the median spread with its n. A negative spread is kept as measured and counts as a cost of 0.
      </P>
      {c.available ? (
        <>
          <P>
            The snapshot holds {int(c.windows)} trade windows with {int(c.trades)} trades, of which {int(c.anomalous)} are flagged
            anomalous by GeckoTerminal and left out. At most {MAX_TRADE_PAGES} pages of {TRADES_PER_PAGE} trades are read per window; {c.incomplete} windows hit
            that cap and are marked incomplete
            {c.caseMondayIncomplete ? ` (the ${EXAMPLE_TICKER} Monday window of ${EXAMPLE_WEEKEND} is one of them)` : ""}. The pool
            fee is reported as null for {c.poolsWithoutFee} of the {c.pools} measured pools, so it is not added: it is already inside
            every trade price. No trade body is stored, only per-size aggregates and a receipt per page, because the responses list
            the signer of every swap.
          </P>
          <Table
            caption="Median round-trip spread per ticker"
            head={["Ticker", `Sunday window, ${b0.label}`, `Monday 09:30–10:00, ${b0.label}`, `Sunday window, ${b1.label}`, `Sunday window, ${b2.label}`]}
            rows={c.rows.map((r) => [r.ticker, costCell(r.sunday[b0.id], r.usable), costCell(r.monday[b0.id]), costCell(r.sunday[b1.id]), costCell(r.sunday[b2.id])])}
          />
          <P>
            n counts the weekends with enough trades in the bucket, out of the usable weekends of the ticker. A median at or below
            0 means the trades cannot resolve a spread below the price noise of two minutes: the app shows &quot;≈ 0&quot;, not a
            precise zero. Large sizes mostly have no measurement: at the size that matters for a real position, the weekend market
            has rarely offered enough trades to measure a cost.
          </P>
        </>
      ) : (
        <P>This snapshot has no trades file, so no cost figure can be shown.</P>
      )}
    </Section>
  );
}

function Limitations({ m }: { m: MethodologyModel }) {
  const sv = m.survivorship;
  const years = m.exclusions.byYear;
  return (
    <Section id="limitations" title="Limitations">
      <ul className="ml-5 max-w-3xl list-disc space-y-1.5 text-sm text-foreground/90">
        <li>
          <strong>Not predictions.</strong> Every figure describes recorded weekends. Monday can gap further than any recorded
          weekend.
        </li>
        <li>
          <strong>Small samples.</strong> One ticker has at most {m.snapshot.weekends} weekends, and cost buckets often far fewer;
          figures with n &lt; {SMALL_SAMPLE_N} carry a &quot;small sample&quot; badge. A single weekend can move a mean or a best case
          a lot (see the extreme event above).
        </li>
        <li>
          <strong>Onchain reference, not the official close.</strong> C_fri and O_mon are token prices on Solana DEXs, not NYSE
          closing and opening prices; O_mon is the close of the 09:30–09:35 ET candle, and the price can keep moving after it.
        </li>
        <li>
          <strong>r is before costs</strong>; the observed cost is an estimate from past trades of a similar size, noisy, and
          absent for large sizes.
        </li>
        <li>
          <strong>Fallback pools are thinner</strong>, so their prices are noisier; strict numbers are always available.
        </li>
        <li>
          <strong>5-minute resolution.</strong> Inside a candle the order of trades is unknown.
        </li>
        <li>
          <strong>Aggregates are not independent</strong>: the same news moves every stock on the same weekend.
        </li>
        <li>
          <strong>One snapshot in time.</strong> Reserves, pool lists and token multipliers are as of {m.snapshot.date}.
        </li>
      </ul>
      <h3 className="text-base font-semibold">Survivorship bias of the pools</h3>
      <P>
        A pool is a candidate if its reserve is at least {formatUsdCompact(m.snapshot.minReserveUsd)} <strong>on the recording date</strong>.
        A pool that was large in 2025 and has drained since is not scanned, so older weekends are measured only on pools that are
        still large today. Candidate pools by creation year: {sv.candidatesByYear.map((y) => `${y.year}: ${y.count}`).join(", ")}.
      </P>
      {sv.belowReserve2025.length ? (
        <>
          <P>
            Stablecoin pools of the same tokens created before 2026 that are below the threshold on the recording date (not scanned;
            what they would have changed is not measured):
          </P>
          <Table
            caption="Pools created before 2026 below the reserve threshold today"
            head={["Ticker", "Pool", "Created", "Reserve on the recording date"]}
            rows={sv.belowReserve2025.map((p) => [p.ticker, shortHash(p.pool, 8, 4), p.createdAt?.slice(0, 10) ?? NA, formatUsd(p.reserveUsd)])}
          />
        </>
      ) : (
        <P>No stablecoin pool of these tokens created before 2026 is below the threshold in the recorded pool lists.</P>
      )}
      {years.length ? (
        <>
          <P>The pattern in the data points the same way: older weekends are excluded more often for lack of trades.</P>
          <Table
            caption="Weekends by year, default criterion, Sunday 19:00 ET"
            head={["Year", "Ticker-weekends", "Excluded for no recent trade", "Usable n", "Median |g|", "P5 of g", "P95 of g"]}
            rows={years.map((y) => [
              y.year,
              y.listed,
              `${y.excludedNoTrade} (${y.listed ? pct1(y.excludedNoTrade / y.listed) : NA})`,
              y.n,
              y.medianAbsG === null ? NA : formatPct(y.medianAbsG, { digits: 2 }),
              pct2(y.p5G),
              pct2(y.p95G),
            ])}
          />
          <P>
            The filter removes weekends; it does not choose them by result, because the pool rule looks only at reserve and trade
            timestamps. Thinner coverage in early weekends fits pools that are no longer scanned, and also fits fewer xStocks trades in
            the first months; this data cannot separate the two, and the direction of any bias in g is not known.
          </P>
        </>
      ) : null}
      <SurvivorshipBounds m={m} />
    </Section>
  );
}

/** How large the survivorship bias can be, from the recorded data only (v3 #11). */
function SurvivorshipBounds({ m }: { m: MethodologyModel }) {
  const sv = m.survivorship;
  const all = sv.rescueAll;
  const drops = sv.dropOne.filter((d) => d.largest !== null);
  const top = drops.reduce<(typeof drops)[number] | null>(
    (best, d) => (best === null || Math.abs(d.largest!.p5Without! - d.largest!.p5!) > Math.abs(best.largest!.p5Without! - best.largest!.p5!) ? d : best),
    null,
  );
  const widest = sv.rescue.reduce<(typeof sv.rescue)[number] | null>(
    (best, r) => (r.p5Low !== null && r.p5High !== null && (best === null || r.p5High - r.p5Low > best.p5High! - best.p5Low!) ? r : best),
    null,
  );
  const pp = (x: number) => `${(Math.abs(x) * 100).toFixed(2)} pp`;
  return (
    <div data-testid="survivorship-bounds" className="flex flex-col gap-3">
      <h3 className="text-base font-semibold">How large it can be (bounds from the recorded data)</h3>
      <P>
        The candles of the pools that are not scanned were never recorded, so their effect is bounded, not measured. A pool that is not
        scanned can only add a weekend that is excluded today and falls on or after the day it was created. Over every ticker that is at
        most <strong>{all.rescuable} of the {all.excluded} excluded ticker-weekends</strong> (usable n {all.n} → at most{" "}
        {all.n + all.rescuable}, +{pct1(all.n ? all.rescuable / all.n : 0)}). If those weekends had a g inside each ticker&apos;s recorded
        range, the pooled P5 of g would lie between <strong>{pct2(all.p5Low)}</strong> (all of them at the ticker&apos;s worst recorded g)
        and <strong>{pct2(all.p5High)}</strong> (all at its best); it is {pct2(all.p5)} now.
        {widest && widest.rescuable > 0
          ? ` The widest band of one ticker is ${widest.ticker}: ${pct2(widest.p5Low)} to ${pct2(widest.p5High)} with ${widest.rescuable} added weekend${widest.rescuable === 1 ? "" : "s"} on n = ${widest.n}, because a few weekends at its worst g reach the 5th percentile.`
          : ""}
      </P>
      <Table
        caption="Most weekends the pools not scanned could add, and P5 of g if they fell inside the recorded range (default criterion, Sunday 19:00 ET)"
        head={["Ticker", "Pools not scanned (first created)", "Usable n", "Excluded", "Could add at most", "P5 of g now", "P5 if added at worst / best g", "Drop one scanned pool: largest P5 move (n left)"]}
        rows={[...sv.rescue, all].map((r) => {
          const d = r.ticker === "All" ? null : (sv.dropOne.find((x) => x.ticker === r.ticker) ?? null);
          const l = d?.largest ?? null;
          return [
            r.ticker,
            `${r.notScanned}${r.firstCreatedAt ? ` (${r.firstCreatedAt.slice(0, 10)})` : ""}`,
            r.n,
            r.excluded,
            r.rescuable,
            pct2(r.p5),
            r.rescuable > 0 ? `${pct2(r.p5Low)} / ${pct2(r.p5High)}` : "unchanged",
            r.ticker === "All" ? `${NA} (per ticker)` : l && l.p5 !== null && l.p5Without !== null ? `${pct2(l.p5Without)}, ${pp(l.p5Without - l.p5)} (${l.n} → ${l.nWithout})` : `none leaves n ≥ ${SMALL_SAMPLE_N}`,
          ];
        })}
      />
      <P>
        The other way a pool that is not scanned could matter is by having been the top-volume pool on a weekend that is now measured on
        another pool. Its scale in this data: re-measuring each ticker without one of its scanned pools, as if it had drained, moves P5 of g
        by at most{" "}
        {top?.largest && top.largest.p5 !== null && top.largest.p5Without !== null ? (
          <strong>
            {pp(top.largest.p5Without - top.largest.p5)} ({top.ticker}, n {top.largest.n} → {top.largest.nWithout})
          </strong>
        ) : (
          NA
        )}{" "}
        among the drops that leave at least {SMALL_SAMPLE_N} weekends.
      </P>
      <Table
        caption="The same engine with a higher reserve threshold (pools under it dropped, as if they had drained); every pool above these thresholds is stored"
        head={["Reserve threshold", "Usable n", "P5 of g (all tickers)", "Worst g", "Tickers left without data"]}
        rows={sv.thresholds.map((t) => [
          `${formatUsdCompact(t.minReserveUsd)}${t.minReserveUsd === m.snapshot.minReserveUsd ? " (in use)" : ""}`,
          t.n,
          pct2(t.p5),
          pct2(t.worst),
          t.tickersWithoutData.length ? t.tickersWithoutData.join(", ") : "none",
        ])}
      />
      <P>
        Not bounded: a g outside the recorded range on a rescued weekend (the record was set on weekends that were measured), and the
        exact g those pools would have given. Both need their 5-minute candles for 2025, which this snapshot does not hold.
      </P>
    </div>
  );
}

function Sources({ m }: { m: MethodologyModel }) {
  const s = m.snapshot;
  return (
    <Section id="sources" title="Sources and how to check the snapshot">
      <ul className="ml-5 max-w-3xl list-disc space-y-1 text-sm text-foreground/90">
        <li>
          Tokens: <Code>/rwas/list</Code> → <Code>/rwas/{"{id}"}?tokens=true</Code> (Solana mint) →{" "}
          <Code>/onchain/networks/solana/tokens/{"{mint}"}/pools</Code>.
        </li>
        <li>
          Prices: <A href="https://docs.coingecko.com/reference/pool-ohlcv-contract-address">pool OHLCV</A>,{" "}
          <Code>ohlcv/minute?aggregate=5&amp;include_empty_intervals=true</Code>, from {WINDOW_LEAD_SEC / 60} min before the Friday close to {WINDOW_TAIL_SEC / 60} min
          after the Monday open.
        </li>
        <li>
          Costs: <A href="https://docs.coingecko.com/reference/pool-trades-contract-address-range">pool trades by time range</A>.
        </li>
        <li>Token-2022 mint data (wallet page): Solana RPC, read-only <Code>get*</Code> calls.</li>
        <li>Corporate facts of the extreme event: SEC EDGAR filings and the company&apos;s press release (linked above).</li>
      </ul>
      <div className="rounded-lg border border-border bg-surface px-4 py-3 text-sm" data-testid="methodology-check">
        <p className="mb-2 font-semibold">Check it yourself</p>
        <ol className="ml-5 list-decimal space-y-1.5 text-foreground/90">
          <li>
            Every CoinGecko and RPC response is stored as received, with its sha256, in{" "}
            <Code>{s.manifestPath ?? "data/snapshot/<date>/manifest.json"}</Code> ({int(s.entries)} entries).
            {s.manifestSha256 ? (
              <>
                {" "}
                sha256 of that manifest: <Code>{s.manifestSha256}</Code>
              </>
            ) : null}
          </li>
          <li>
            <Code>npm run verify-snapshot</Code> recomputes every hash and re-measures every weekend in{" "}
            <Code>{s.windowsFile ?? "windows.json"}</Code> from the stored candles.
          </li>
          <li>
            <Code>DATA_MODE=snapshot npm run build &amp;&amp; npm start</Code>, then <Code>/api/board</Code> and{" "}
            <Code>/api/ticker/NVDAx</Code> return the same counts as this page; no API key is needed.
          </li>
          <li>
            In the app, every highlighted figure has a <em>verify</em> button with its formula, inputs, sample and the receipts of
            the responses behind it.
          </li>
        </ol>
      </div>
      <Attribution kind="onchain" note={`5-minute candles, trades and pools · snapshot ${s.date}`} />
      <Attribution kind="api" note="token lists and RWA data" />
    </Section>
  );
}
