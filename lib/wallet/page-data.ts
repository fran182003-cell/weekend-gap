// Server data of the wallet page (A11): per-ticker Monday-gap statistics from the snapshot and the example portfolio
// (A11b). Cached like the internal API (`use cache`, 60 s); both only read the recorded snapshot.
import "server-only";

import { cacheLife } from "next/cache";

import { costStats } from "../api/cost";
import { gapDataFor } from "../api/gap-data";
import { API_CACHE_SECONDS } from "../api/types";
import { getDataSource } from "../data/source";
import type { Snapshot } from "../data/snapshot";
import { DEFAULT_OBSERVATION_POINT, OBSERVATION_POINTS, type ObservationPoint } from "../gap/calendar";
import { summarizeVariants, type GapStats } from "../gap/stats";
import { WALLET_UNIVERSE } from "../solana/universe";
import { buildExamplePortfolio } from "./example";
import type { ExitCostStats, ExposureView, GapRiskStats, RiskContext, TickerRisk } from "./exposure";

export interface WalletPageData {
  ok: boolean;
  risk: RiskContext;
  example: ExposureView | null;
  /** Data mode of the deployment (for the banner). */
  mode: { requested: string; effective: "live" | "snapshot"; hasKey: boolean; solanaRpc: "custom" | "public" | "none" };
}

function riskStats(s: GapStats, setAside = 0): GapRiskStats | null {
  if (!s.g) return null;
  return {
    n: s.n,
    nExcluded: s.nExcluded,
    excludedByReason: { ...s.excludedByReason },
    nFallbackPool: s.nFallbackPool,
    setAside,
    smallSample: s.smallSample,
    p5: s.g.p5,
    p50: s.g.p50,
    min: { value: s.g.min.value, weekendId: s.g.min.weekendId },
  };
}

/** Weekend-window cost by size bucket (B4), from the recorded `trades/range` windows; null without them. */
function exitCostFor(data: Awaited<ReturnType<typeof gapDataFor>>, ticker: string): ExitCostStats | null {
  const usable = data.observations(ticker, "sun19", "default").filter((o) => o.status === "usable");
  const cs = costStats(data, ticker, usable, null, ["weekend"]);
  if (!cs || cs.weekends_recorded === 0) return null;
  const w = cs.windows.weekend;
  return {
    windowLabel: w.label,
    weekendsUsable: cs.weekends_usable,
    weekendsRecorded: cs.weekends_recorded,
    buckets: w.buckets.map((b) => ({
      id: b.bucket,
      label: b.label,
      n: b.n,
      insufficient: b.insufficient,
      negative: b.negative,
      median_spread: b.median_spread,
      median_cost: b.median_cost,
      trades: b.trades,
      verification: cs.verify[`weekend.${b.bucket}`] ?? null,
    })),
    mondayOpen: {
      windowLabel: cs.windows.monday_open.label,
      buckets: cs.windows.monday_open.buckets.map((b) => ({ id: b.bucket, label: b.label, n: b.n, median_cost: b.median_cost })),
    },
  };
}

/** Per-ticker statistics of `g` (default criterion: fallback pool on), with and without extreme events. */
export async function buildRiskContext(snapshot: Snapshot, obs: ObservationPoint = DEFAULT_OBSERVATION_POINT): Promise<RiskContext> {
  const data = await gapDataFor(snapshot);
  const tickers: Record<string, TickerRisk> = {};
  let from: string | null = null;
  let to: string | null = null;
  for (const token of WALLET_UNIVERSE) {
    const observations = data.observations(token.ticker, obs, "default");
    const variants = summarizeVariants(observations, { ticker: token.ticker });
    const series: [string, number][] = [];
    for (const o of observations) {
      if (from === null || o.weekendId < from) from = o.weekendId;
      if (to === null || o.weekendId > to) to = o.weekendId;
      const g = o.metrics.g;
      if (o.status === "usable" && g !== null && Number.isFinite(g)) series.push([o.weekendId, g]);
    }
    tickers[token.ticker] = {
      ticker: token.ticker,
      underlying: token.underlying,
      name: token.name,
      all: riskStats(variants.all),
      withoutExtreme: variants.setAside.length > 0 ? riskStats(variants.withoutExtreme, variants.setAside.length) : null,
      setAside: variants.setAside.map((e) => ({ weekendId: e.weekendId, label: e.label, g: e.g })),
      series,
      exitCost: exitCostFor(data, token.ticker),
      source: {
        ...data.windowSources(observations.filter((o) => o.status === "usable")),
        snapshot_date: snapshot.date,
        manifest: data.manifestPath(),
        detail: `/api/ticker/${token.ticker}?obs=${obs}`,
      },
    };
  }
  return {
    snapshotDate: snapshot.date,
    observation: { id: obs, label: OBSERVATION_POINTS[obs].label },
    range: from && to ? { from, to } : null,
    tickers,
  };
}

export async function cachedWalletPageData(): Promise<WalletPageData> {
  "use cache";
  cacheLife({ stale: API_CACHE_SECONDS, revalidate: API_CACHE_SECONDS, expire: 5 * API_CACHE_SECONDS });
  const ds = getDataSource();
  const status = ds.status();
  const mode: WalletPageData["mode"] = {
    requested: status.requested,
    effective: status.effective,
    hasKey: status.hasKey,
    solanaRpc: status.solana.rpc,
  };
  const snapshot = ds.snapshot();
  if (!snapshot) {
    return {
      ok: false,
      risk: { snapshotDate: null, observation: { id: DEFAULT_OBSERVATION_POINT, label: OBSERVATION_POINTS[DEFAULT_OBSERVATION_POINT].label }, range: null, tickers: {} },
      example: null,
      mode,
    };
  }
  const [risk, example] = await Promise.all([buildRiskContext(snapshot), buildExamplePortfolio(snapshot)]);
  return { ok: true, risk, example, mode };
}
