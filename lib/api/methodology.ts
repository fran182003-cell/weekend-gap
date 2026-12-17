// Figures of the /methodology page (B9, correction 1). Server only.
//
// Every count and statistic on the page is computed here from the recorded snapshot with the same engine as the API
// (`GapData.observations`, `summarizeVariants` / `aggregateVariants`, `costStats`, the universe parser). Nothing is
// typed by hand: if the snapshot changes, the page changes with it. Facts that this snapshot cannot reproduce (for
// example a ticker that is not in the universe) are returned as `null` or
// left to the page, which says where they come from.
import "server-only";

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Snapshot } from "../data/snapshot";
import { parseTokenPools, universeRequests } from "../data/universe";
import { OBSERVATION_POINTS, type ObservationPoint } from "../gap/calendar";
import { EXTREME_EVENTS } from "../gap/events";
import { type ExclusionReason, type WeekendObservation } from "../gap/metrics";
import { aggregateVariants, quantile, summarize, summarizeVariants, type Extreme, type GapStats, type Proportion } from "../gap/stats";
import { SIZE_BUCKETS, type CostSummary, type SizeBucketId } from "../gap/cost";
import { unstoredFresherPools } from "./build";
import { costStats } from "./cost";
import { gapDataFor, type GapData } from "./gap-data";
import { largestDropShift, quantileBand, rescuableWeekends, type DropOneRow } from "../gap/survivorship";
import { SMALL_SAMPLE_N } from "../ui/format";

/** Fixed display order of the exclusion reasons (the order of `EXCLUSION_LABELS`). */
export const REASON_ORDER: readonly ExclusionReason[] = [
  "stale_c_fri",
  "stale_p_obs",
  "stale_o_mon",
  "no_trades",
  "no_coverage",
  "invalid_price",
  "anomalous_price",
];

export interface CriterionRow {
  ticker: string;
  listed: number;
  defaultUsable: number;
  defaultFallback: number;
  defaultExcluded: number;
  strictUsable: number;
  strictExcluded: number;
  p5Default: number | null;
  p5Strict: number | null;
  worstDefault: Extreme | null;
  worstStrict: Extreme | null;
  /** Weekends whose measurement differs between the two criteria. */
  differ: number;
}

export interface CriterionTable {
  obs: ObservationPoint;
  label: string;
  rows: CriterionRow[];
  all: CriterionRow;
  /** Excluded weekends (default criterion) that carry a coverage note (non-default observation times only). */
  coverageNotes: number;
  /** Excluded weekends by reason (default criterion; a weekend with two reasons counts in both). */
  excludedByReason: Partial<Record<ExclusionReason, number>>;
}

export interface VariantFigures {
  n: number;
  bestG: Extreme | null;
  p95G: number | null;
  meanG: number | null;
  aboveFriday: Proportion | null;
  maeSkill: number | null;
}

export interface YearFigures {
  year: string;
  listed: number;
  excluded: number;
  /** Excluded for lack of a recent trade or of any trade (stale_* or no_trades). */
  excludedNoTrade: number;
  n: number;
  medianAbsG: number | null;
  p5G: number | null;
  p95G: number | null;
}

export interface CostRow {
  ticker: string;
  usable: number;
  recorded: number;
  sunday: Record<SizeBucketId, CostSummary>;
  monday: Record<SizeBucketId, CostSummary>;
}

export interface MethodologyModel {
  snapshot: {
    date: string;
    name: string;
    manifestPath: string | null;
    /** sha256 of manifest.json as stored (null when it cannot be read). */
    manifestSha256: string | null;
    entries: number;
    weekends: number;
    firstWeekend: string | null;
    lastWeekend: string | null;
    tickers: string[];
    candidatePools: number;
    minReserveUsd: number;
    windowsFile: string | null;
    tradesFile: string | null;
  };
  /** The worked example: NVDAx, weekend 2026-11-21, Sunday 19:00 ET, default criterion. */
  example: {
    ticker: string;
    weekendId: string;
    pool: string | null;
    cFri: number | null;
    pObs: number | null;
    oMon: number | null;
    m: number | null;
    g: number | null;
    r: number | null;
    /** g on the other stored pools of that weekend (quality control). */
    otherPools: { count: number; min: number | null; max: number | null };
    /** Highest / lowest of the three prices (the anomalous-price check). */
    priceRatio: number | null;
    status: string;
  } | null;
  criteria: CriterionTable[];
  exclusions: {
    listed: number;
    usable: number;
    excluded: number;
    pending: number;
    combos: { reasons: ExclusionReason[]; count: number }[];
    byReason: Partial<Record<ExclusionReason, number>>;
    noTrades: { ticker: string; weekendId: string }[];
    /** Largest highest/lowest price ratio among usable weekends (how far the ×2 bound is from real moves). */
    maxUsableRatio: { value: number; ticker: string; weekendId: string } | null;
    byYear: YearFigures[];
  };
  extreme: {
    events: { ticker: string; weekendId: string; label: string; g: number; sources: { title: string; url: string }[]; verifiedAt: string }[];
    ticker: string;
    tickerAll: VariantFigures;
    tickerWithout: VariantFigures;
    aggregateAll: VariantFigures;
    aggregateWithout: VariantFigures;
  } | null;
  aggregate: {
    n: number;
    aboveFriday: Proportion | null;
    aboveWeekend: Proportion | null;
    gP5: number | null;
    gP50: number | null;
    gP95: number | null;
    worstG: Extreme | null;
    maeSkill: number | null;
    maeSkillWithout: number | null;
  };
  cost: {
    available: boolean;
    windows: number;
    trades: number;
    anomalous: number;
    incomplete: number;
    /** Whether the NVDAx Monday window of the case weekend is one of the incomplete ones. */
    caseMondayIncomplete: boolean | null;
    pools: number;
    poolsWithoutFee: number;
    rows: CostRow[];
  };
  /** The weekend lows of Saturday 2026-12-05; null when the snapshot does not hold that weekend (an older snapshot). */
  weekendLows: WeekendLows | null;
  survivorship: {
    /** Stablecoin pools of the universe mints created before 2026 that are below the reserve threshold today. */
    belowReserve2025: { ticker: string; pool: string; reserveUsd: number; createdAt: string | null }[];
    /** Candidate pools by creation year. */
    candidatesByYear: { year: string; count: number }[];
    /** Rescue cap and P5 band per ticker (v3 #11): at most how many weekends the pools not scanned could add. */
    rescue: RescueRow[];
    /** The same over every ticker (pooled g, as the aggregate). */
    rescueAll: RescueRow;
    /** Per ticker, the scanned pool whose removal moves P5 the most while n ≥ SMALL_SAMPLE_N; null when none qualifies. */
    dropOne: { ticker: string; pools: number; largest: DropOneRow | null }[];
    /** Usable weekends and pooled P5 if the reserve threshold were higher (pools under it dropped, as if drained). */
    thresholds: { minReserveUsd: number; n: number; p5: number | null; worst: number | null; tickersWithoutData: string[] }[];
  };
}

export interface RescueRow {
  ticker: string;
  /** Stablecoin pools of the mint (base = the stock token) below the reserve threshold on the recording date. */
  notScanned: number;
  /** Creation date of the earliest of them. */
  firstCreatedAt: string | null;
  n: number;
  excluded: number;
  /** Excluded weekends on or after `firstCreatedAt`: the most weekends those pools could add. */
  rescuable: number;
  p5: number | null;
  /** P5 of g with the rescuable weekends added at the ticker's lowest / highest recorded g. */
  p5Low: number | null;
  p5High: number | null;
}

/** One 5-minute candle of the pool a low was measured on. */
export interface LowCandle {
  startIso: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
}

/** B9 #12: the lowest 5-minute price of a Saturday on the measured pool of a ticker, next to what happened on Monday. */
export interface WeekendLowRow {
  ticker: string;
  /** Measured pool (default criterion, Sunday 19:00 ET). */
  pool: string;
  cFri: number;
  /** Lowest `low` of the candles with trades, from the Friday close to the end of Saturday (UTC). */
  low: number;
  /** Start of that candle. */
  lowAtIso: string;
  /** `low / cFri − 1`. */
  lowVsFriday: number;
  /** USD traded in the 5-minute candle that holds the low. */
  lowCandleVolumeUsd: number;
  /** USD traded in the whole closed window (Friday close → Monday open) on this pool, and the share of it in the low candle. */
  weekendVolumeUsd: number;
  /** 5-minute candles of that Saturday with at least one trade, out of 288. */
  saturdayTradedCandles: number;
  oMon: number | null;
  /** Monday gap `g = O_mon / C_fri − 1` of the same weekend (null when the weekend is excluded). */
  g: number | null;
  /** P5 and P95 of `g` over every usable weekend of the ticker (default criterion, Sunday 19:00 ET), to place this `g`. */
  gP5: number | null;
  gP95: number | null;
  status: string;
  /** The candle that starts right after the low candle (one candle fact; empty intervals included), if any. */
  after: LowCandle | null;
  /** The candles around the low: two before, the low, three after. */
  around: LowCandle[];
}

export interface WeekendLows {
  weekendId: string;
  /** Saturday (UTC) the lows are taken from. */
  day: string;
  rows: WeekendLowRow[];
}

export const LOW_CASE_WEEKEND = "2026-12-05";
export const LOW_CASE_TICKERS = ["AAPLx", "GOOGLx", "CRCLx", "NVDAx"] as const;

export const EXAMPLE_TICKER = "NVDAx";
export const EXAMPLE_WEEKEND = "2026-11-21";

function variantFigures(s: GapStats): VariantFigures {
  return {
    n: s.n,
    bestG: s.g?.max ?? null,
    p95G: s.g?.p95 ?? null,
    meanG: s.g?.mean ?? null,
    aboveFriday: s.mondayAboveFriday,
    maeSkill: s.mae?.skill ?? null,
  };
}

function criterionRow(ticker: string, def: readonly WeekendObservation[], strict: readonly WeekendObservation[]): CriterionRow {
  const d = summarize(def);
  const s = summarize(strict);
  const strictBy = new Map(strict.map((o) => [`${o.ticker}|${o.weekendId}`, o]));
  let differ = 0;
  for (const o of def) {
    const x = strictBy.get(`${o.ticker}|${o.weekendId}`);
    if (!x) continue;
    const key = (w: WeekendObservation) => JSON.stringify([w.status, w.exclusions, w.pool, w.metrics]);
    if (key(o) !== key(x)) differ++;
  }
  return {
    ticker,
    listed: def.length,
    defaultUsable: d.n,
    defaultFallback: d.nFallbackPool,
    defaultExcluded: d.nExcluded,
    strictUsable: s.n,
    strictExcluded: s.nExcluded,
    p5Default: d.g?.p5 ?? null,
    p5Strict: s.g?.p5 ?? null,
    worstDefault: d.g?.min ?? null,
    worstStrict: s.g?.min ?? null,
    differ,
  };
}

function priceRatio(o: WeekendObservation): number | null {
  if (!o.points) return null;
  const prices = (["c_fri", "p_obs", "o_mon"] as const)
    .map((k) => o.points![k])
    .filter((p) => p.status === "ok" && p.price !== null && Number.isFinite(p.price) && p.price > 0)
    .map((p) => p.price as number);
  return prices.length < 2 ? null : Math.max(...prices) / Math.min(...prices);
}

function withTicker(ticker: string, list: readonly WeekendObservation[]): WeekendObservation[] {
  return list.map((o) => (o.ticker === ticker ? o : { ...o, ticker }));
}

function manifestSha(snapshot: Snapshot): string | null {
  const path = join(snapshot.dir, "manifest.json");
  if (!existsSync(path)) return null;
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return null;
  }
}

function byYear(observations: readonly WeekendObservation[]): YearFigures[] {
  const years = [...new Set(observations.map((o) => o.weekendId.slice(0, 4)))].sort();
  return years.map((year) => {
    const list = observations.filter((o) => o.weekendId.startsWith(year));
    const s = summarize(list);
    const usableG = list.filter((o) => o.status === "usable" && o.metrics.g !== null).map((o) => o.metrics.g as number);
    const noTrade = list.filter(
      (o) => o.status === "excluded" && o.exclusions.some((x) => x === "no_trades" || x.startsWith("stale_")),
    ).length;
    return {
      year,
      listed: list.length,
      excluded: s.nExcluded,
      excludedNoTrade: noTrade,
      n: s.n,
      medianAbsG: quantile(usableG.map(Math.abs), 0.5),
      p5G: s.g?.p5 ?? null,
      p95G: s.g?.p95 ?? null,
    };
  });
}

/** Thresholds of the sensitivity table: the one in use and two higher ones (pools above them are all stored). */
export const SURVIVORSHIP_THRESHOLDS_USD = [100_000, 250_000] as const;

function usableG(list: readonly WeekendObservation[]): number[] {
  return list.filter((o) => o.status === "usable" && o.metrics.g !== null && Number.isFinite(o.metrics.g)).map((o) => o.metrics.g as number);
}

function survivorship(data: GapData, sun19Default: Record<string, WeekendObservation[]>): MethodologyModel["survivorship"] {
  const below: MethodologyModel["survivorship"]["belowReserve2025"] = [];
  const years = new Map<string, number>();
  const min = data.universe.minReserveUsd;
  const rescue: RescueRow[] = [];
  const dropOne: MethodologyModel["survivorship"]["dropOne"] = [];
  const measureWithout = (ticker: string, keep: (pool: string) => boolean) =>
    data.weekendsFor(ticker).map((w) => data.observationKeeping(ticker, w, keep));
  for (const e of data.tickers()) {
    for (const p of e.pools) {
      const y = p.createdAt ? p.createdAt.slice(0, 4) : "unknown";
      years.set(y, (years.get(y) ?? 0) + 1);
    }
    const seen = new Set<string>();
    const notScanned: string[] = [];
    for (const page of [1, 2] as const) {
      const body = data.snapshot.lookup("coingecko", universeRequests.tokenPools(e.mint, page).endpoint, universeRequests.tokenPools(e.mint, page).params)?.data;
      if (!body) continue;
      for (const p of parseTokenPools(body, e.mint)) {
        if (seen.has(p.pool)) continue;
        seen.add(p.pool);
        if (!p.stableQuote || !p.baseIsMint || p.reserveUsd >= min) continue;
        notScanned.push(p.createdAt ?? "");
        if (!p.createdAt || p.createdAt.slice(0, 4) >= "2026") continue;
        below.push({ ticker: e.ticker, pool: p.pool, reserveUsd: p.reserveUsd, createdAt: p.createdAt });
      }
    }
    const list = sun19Default[e.ticker] ?? [];
    const g = usableG(list);
    const excludedIds = list.filter((o) => o.status === "excluded").map((o) => o.weekendId);
    const firstCreatedAt = notScanned.filter(Boolean).sort()[0] ?? null;
    const rescuable = rescuableWeekends(excludedIds, firstCreatedAt);
    const band = quantileBand([{ values: g, added: rescuable }]);
    rescue.push({
      ticker: e.ticker,
      notScanned: notScanned.length,
      firstCreatedAt,
      n: g.length,
      excluded: excludedIds.length,
      rescuable,
      p5: band?.value ?? null,
      p5Low: band?.low ?? null,
      p5High: band?.high ?? null,
    });
    const p5 = quantile(g, 0.05);
    const rows: DropOneRow[] = e.pools.map((p) => {
      const gw = usableG(measureWithout(e.ticker, (pool) => pool !== p.pool));
      return { ticker: e.ticker, pool: p.pool, createdAt: p.createdAt, n: g.length, nWithout: gw.length, p5, p5Without: quantile(gw, 0.05) };
    });
    dropOne.push({ ticker: e.ticker, pools: e.pools.length, largest: largestDropShift(rows, SMALL_SAMPLE_N) });
  }
  below.sort((a, b) => a.ticker.localeCompare(b.ticker) || a.pool.localeCompare(b.pool));
  const allBand = quantileBand(rescue.map((r) => ({ values: usableG(sun19Default[r.ticker] ?? []), added: r.rescuable })));
  const rescueAll: RescueRow = {
    ticker: "All",
    notScanned: rescue.reduce((a, r) => a + r.notScanned, 0),
    firstCreatedAt: rescue.map((r) => r.firstCreatedAt ?? "").filter(Boolean).sort()[0] ?? null,
    n: rescue.reduce((a, r) => a + r.n, 0),
    excluded: rescue.reduce((a, r) => a + r.excluded, 0),
    rescuable: rescue.reduce((a, r) => a + r.rescuable, 0),
    p5: allBand?.value ?? null,
    p5Low: allBand?.low ?? null,
    p5High: allBand?.high ?? null,
  };
  const thresholds = [min, ...SURVIVORSHIP_THRESHOLDS_USD.filter((t) => t > min)].map((t) => {
    const per = data.tickers().map((e) => {
      const keep = new Set(e.pools.filter((p) => p.reserveUsd >= t).map((p) => p.pool));
      return { ticker: e.ticker, g: t === min ? usableG(sun19Default[e.ticker] ?? []) : usableG(measureWithout(e.ticker, (pool) => keep.has(pool))) };
    });
    const all = per.flatMap((x) => x.g);
    return {
      minReserveUsd: t,
      n: all.length,
      p5: quantile(all, 0.05),
      worst: all.length ? Math.min(...all) : null,
      tickersWithoutData: per.filter((x) => x.g.length === 0).map((x) => x.ticker),
    };
  });
  return {
    belowReserve2025: below,
    candidatesByYear: [...years.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([year, count]) => ({ year, count })),
    rescue,
    rescueAll,
    dropOne,
    thresholds,
  };
}

function costSection(data: GapData, sun19Default: Record<string, WeekendObservation[]>): MethodologyModel["cost"] {
  const empty = { available: false, windows: 0, trades: 0, anomalous: 0, incomplete: 0, caseMondayIncomplete: null, pools: 0, poolsWithoutFee: 0, rows: [] };
  if (!data.trades) return empty;
  let windows = 0;
  let trades = 0;
  let anomalous = 0;
  let incomplete = 0;
  for (const entry of Object.values(data.trades.entries)) {
    for (const rec of Object.values(entry.windows)) {
      if (!rec) continue;
      windows++;
      trades += rec.trades;
      anomalous += rec.anomalous;
      if (!rec.complete) incomplete++;
    }
  }
  const caseRec = data.costEntry(EXAMPLE_TICKER, EXAMPLE_WEEKEND)?.windows.monday_open;
  const pools = Object.values(data.trades.pools);
  const rows: CostRow[] = [];
  for (const e of data.tickers()) {
    const usable = (sun19Default[e.ticker] ?? []).filter((o) => o.status === "usable");
    const cs = costStats(data, e.ticker, usable, null, []);
    if (!cs) continue;
    const pick = (kind: "weekend" | "monday_open"): Record<SizeBucketId, CostSummary> => {
      const out = {} as Record<SizeBucketId, CostSummary>;
      SIZE_BUCKETS.forEach((b, i) => {
        out[b.id] = cs.windows[kind].buckets[i];
      });
      return out;
    };
    rows.push({ ticker: e.ticker, usable: cs.weekends_usable, recorded: cs.weekends_recorded, sunday: pick("weekend"), monday: pick("monday_open") });
  }
  return {
    available: true,
    windows,
    trades,
    anomalous,
    incomplete,
    caseMondayIncomplete: caseRec ? !caseRec.complete : null,
    pools: pools.length,
    poolsWithoutFee: pools.filter((p) => p.pool_fee_percentage === null).length,
    rows,
  };
}

/**
 * B9 #12. For each ticker of the case: the lowest `low` among the candles with trades of the measured pool between the
 * Friday close and the end of Saturday (UTC), the candle that holds it, its USD volume, and the Monday gap of the same
 * weekend. Only candle facts: the snapshot has no trade list of that Saturday (trades are stored as aggregates of two
 * other windows), so counts of trades or of traders are not derived.
 */
function weekendLows(data: GapData): WeekendLows | null {
  if (!data.weekendsFor(LOW_CASE_TICKERS[0]).includes(LOW_CASE_WEEKEND)) return null;
  const rows: WeekendLowRow[] = [];
  for (const ticker of LOW_CASE_TICKERS) {
    const obs = data.observation(ticker, LOW_CASE_WEEKEND, "sun19", "default");
    const pool = obs.pool;
    const cFri = obs.points?.c_fri.price ?? null;
    if (!pool || cFri === null) return null;
    const gStats = summarize(data.observations(ticker, "sun19", "default"));
    const facts = data.lowFacts(ticker, LOW_CASE_WEEKEND, pool);
    if (!facts) return null;
    rows.push({
      ticker,
      pool,
      cFri,
      low: facts.low,
      lowAtIso: facts.lowAtIso,
      lowVsFriday: facts.low / cFri - 1,
      lowCandleVolumeUsd: facts.lowCandleVolumeUsd,
      weekendVolumeUsd: facts.weekendVolumeUsd,
      saturdayTradedCandles: facts.saturdayTradedCandles,
      oMon: obs.points?.o_mon.price ?? null,
      g: obs.metrics.g,
      gP5: gStats.g?.p5 ?? null,
      gP95: gStats.g?.p95 ?? null,
      status: obs.status,
      after: facts.after,
      around: facts.around,
    });
  }
  return { weekendId: LOW_CASE_WEEKEND, day: LOW_CASE_WEEKEND, rows };
}

/** Everything the methodology page shows, computed from one snapshot. */
export async function buildMethodology(snapshot: Snapshot): Promise<MethodologyModel> {
  const data = await gapDataFor(snapshot);
  const tickers = data.tickers();
  const weekends = data.allWeekends();

  const obsList: ObservationPoint[] = ["sun19", "sun12", "sat12"];
  const byObs = new Map<ObservationPoint, { def: Record<string, WeekendObservation[]>; strict: Record<string, WeekendObservation[]> }>();
  for (const obs of obsList) {
    const def: Record<string, WeekendObservation[]> = {};
    const strict: Record<string, WeekendObservation[]> = {};
    for (const e of tickers) {
      def[e.ticker] = withTicker(e.ticker, data.observations(e.ticker, obs, "default"));
      strict[e.ticker] = withTicker(e.ticker, data.observations(e.ticker, obs, "strict"));
    }
    byObs.set(obs, { def, strict });
  }

  const criteria: CriterionTable[] = obsList.map((obs) => {
    const { def, strict } = byObs.get(obs)!;
    const rows = tickers.map((e) => criterionRow(e.ticker, def[e.ticker], strict[e.ticker]));
    const allDef = Object.values(def).flat();
    const allStrict = Object.values(strict).flat();
    return {
      obs,
      label: OBSERVATION_POINTS[obs].label,
      rows,
      all: criterionRow("All", allDef, allStrict),
      coverageNotes: allDef.filter((o) => unstoredFresherPools(data, o) > 0).length,
      excludedByReason: summarize(allDef).excludedByReason,
    };
  });

  // Default criterion, Sunday 19:00 ET: the reference numbers.
  const sun = byObs.get("sun19")!;
  const allSun = Object.values(sun.def).flat();
  const sunStats = summarize(allSun);
  const combos = new Map<string, { reasons: ExclusionReason[]; count: number }>();
  for (const o of allSun) {
    if (o.status !== "excluded") continue;
    const reasons = REASON_ORDER.filter((r) => o.exclusions.includes(r));
    const key = reasons.join("+");
    combos.set(key, { reasons, count: (combos.get(key)?.count ?? 0) + 1 });
  }
  let maxUsableRatio: MethodologyModel["exclusions"]["maxUsableRatio"] = null;
  for (const o of allSun) {
    if (o.status !== "usable") continue;
    const ratio = priceRatio(o);
    if (ratio !== null && (maxUsableRatio === null || ratio > maxUsableRatio.value)) {
      maxUsableRatio = { value: ratio, ticker: o.ticker ?? "", weekendId: o.weekendId };
    }
  }

  // Worked example and extreme events.
  const exampleObs = sun.def[EXAMPLE_TICKER]?.find((o) => o.weekendId === EXAMPLE_WEEKEND) ?? null;
  const example: MethodologyModel["example"] = exampleObs
    ? (() => {
        const others = exampleObs.candidates.filter((c) => !c.chosen && c.g !== null).map((c) => c.g as number);
        return {
          ticker: EXAMPLE_TICKER,
          weekendId: EXAMPLE_WEEKEND,
          pool: exampleObs.pool,
          cFri: exampleObs.points?.c_fri.price ?? null,
          pObs: exampleObs.points?.p_obs.price ?? null,
          oMon: exampleObs.points?.o_mon.price ?? null,
          m: exampleObs.metrics.m,
          g: exampleObs.metrics.g,
          r: exampleObs.metrics.r,
          otherPools: { count: others.length, min: others.length ? Math.min(...others) : null, max: others.length ? Math.max(...others) : null },
          priceRatio: priceRatio(exampleObs),
          status: exampleObs.status,
        };
      })()
    : null;

  const aggVariants = aggregateVariants(sun.def);
  const eventTicker = EXTREME_EVENTS[0]?.ticker ?? null;
  const tickerVariants = eventTicker && sun.def[eventTicker] ? summarizeVariants(sun.def[eventTicker], { ticker: eventTicker }) : null;
  const extreme: MethodologyModel["extreme"] =
    eventTicker && tickerVariants
      ? {
          events: aggVariants.setAside.map((e) => ({
            ticker: e.ticker,
            weekendId: e.weekendId,
            label: e.label,
            g: e.g,
            sources: e.sources.map((s) => ({ title: s.title, url: s.url })),
            verifiedAt: e.verifiedAt,
          })),
          ticker: eventTicker,
          tickerAll: variantFigures(tickerVariants.all),
          tickerWithout: variantFigures(tickerVariants.withoutExtreme),
          aggregateAll: variantFigures(aggVariants.all),
          aggregateWithout: variantFigures(aggVariants.withoutExtreme),
        }
      : null;

  const a = aggVariants.all;
  return {
    snapshot: {
      date: snapshot.date,
      name: data.snapshotName(),
      manifestPath: data.manifestPath(),
      manifestSha256: manifestSha(snapshot),
      entries: snapshot.entries.length,
      weekends: weekends.length,
      firstWeekend: weekends[0] ?? null,
      lastWeekend: weekends[weekends.length - 1] ?? null,
      tickers: tickers.map((e) => e.ticker),
      candidatePools: tickers.reduce((acc, e) => acc + e.pools.length, 0),
      minReserveUsd: data.universe.minReserveUsd,
      windowsFile: data.repoPath("windows.json"),
      tradesFile: data.trades ? data.repoPath("trades.json") : null,
    },
    example,
    criteria,
    exclusions: {
      listed: allSun.length,
      usable: sunStats.n,
      excluded: sunStats.nExcluded,
      pending: sunStats.nPending,
      combos: [...combos.values()].sort((x, y) => y.count - x.count || x.reasons.length - y.reasons.length),
      byReason: sunStats.excludedByReason,
      noTrades: allSun.filter((o) => o.exclusions.includes("no_trades")).map((o) => ({ ticker: o.ticker ?? "", weekendId: o.weekendId })),
      maxUsableRatio,
      byYear: byYear(allSun),
    },
    extreme,
    aggregate: {
      n: a.n,
      aboveFriday: a.mondayAboveFriday,
      aboveWeekend: a.mondayAboveWeekend,
      gP5: a.g?.p5 ?? null,
      gP50: a.g?.p50 ?? null,
      gP95: a.g?.p95 ?? null,
      worstG: a.g?.min ?? null,
      maeSkill: a.mae?.skill ?? null,
      maeSkillWithout: aggVariants.withoutExtreme.mae?.skill ?? null,
    },
    cost: costSection(data, sun.def),
    weekendLows: weekendLows(data),
    survivorship: survivorship(data, sun.def),
  };
}
