// Verification data for the highlighted figures (V1): formula, the calculation with its inputs, the sample and the
// receipts behind each number. Pure and isomorphic.
import type { ExtremeEventMark, GapStats, GapStatsVariants, Distribution, Proportion } from "../gap/stats";
import type { WeekendObservation } from "../gap/metrics";
import type { PointKind } from "../gap/points";
import type { Verification, VerifyInput, VerifySample, VerifySourceSummary } from "./types";

/** "+20.00 %" style, two decimals, real minus sign. */
export function pct(fraction: number, digits = 2): string {
  if (!Number.isFinite(fraction)) return "n/a";
  const v = fraction * 100;
  const abs = Math.abs(v).toFixed(digits);
  const sign = Number(abs) === 0 ? "" : v < 0 ? "−" : "+";
  return `${sign}${abs} %`;
}

/** Unsigned percentage ("51.7 %"). */
function share(fraction: number, digits = 1): string {
  return `${(fraction * 100).toFixed(digits)} %`;
}

/** Prices as shown in calculations: 2 decimals from $1, 6 below. Inputs keep full precision. */
export function price(value: number): string {
  return Math.abs(value) >= 1 ? value.toFixed(2) : value.toFixed(6);
}

const POINT_NAME: Record<PointKind, string> = { c_fri: "C_fri", p_obs: "P_obs", o_mon: "O_mon" };

const POINT_DETAIL: Record<PointKind, string> = {
  c_fri: "Friday close (onchain): close of the last traded 5-min candle at or before the one starting at t_close − 5 min",
  p_obs: "weekend price: close of the last traded 5-min candle at or before the observation time",
  o_mon: "Monday open (onchain): close of the last traded 5-min candle at or before the one starting at t_open",
};

const METRIC_DEF = {
  m: { label: "Weekend move m", formula: "m = P_obs / C_fri − 1", num: "p_obs", den: "c_fri" },
  g: { label: "Monday gap g", formula: "g = O_mon / C_fri − 1", num: "o_mon", den: "c_fri" },
  r: { label: "Weekend-to-Monday result r", formula: "r = O_mon / P_obs − 1", num: "o_mon", den: "p_obs" },
} as const satisfies Record<string, { label: string; formula: string; num: PointKind; den: PointKind }>;

/** m, g or r of one weekend: the two prices with their candle times and the receipts of the candle pages. */
export function metricVerification(
  obs: WeekendObservation,
  metric: "m" | "g" | "r",
  receiptIds: string[],
  idPrefix: string,
): Verification | null {
  const value = obs.metrics[metric];
  const pts = obs.points;
  if (value === null || pts === null) return null;
  const def = METRIC_DEF[metric];
  const num = pts[def.num];
  const den = pts[def.den];
  if (num.price === null || den.price === null) return null;
  const input = (k: PointKind): VerifyInput => ({
    name: POINT_NAME[k],
    value: pts[k].price,
    detail: `${POINT_DETAIL[k]} (reference candle ${pts[k].refStartIso}; last trade ${pts[k].ageMin ?? "?"} min before)`,
    at: pts[k].lastTradeStart !== null ? new Date(pts[k].lastTradeStart * 1000).toISOString() : null,
    receipt_ids: receiptIds,
  });
  const notes = [`Pool ${obs.pool} (volume rank ${obs.poolRank ?? "?"} in the weekend window).`];
  if (obs.fallbackPool) notes.push(`Fallback pool: the top-volume pool ${obs.topPool} had no recent trade at one of the three points.`);
  return {
    id: `${idPrefix}.${metric}`,
    label: `${def.label} (${obs.ticker ?? "?"}, weekend of ${obs.weekendId})`,
    value,
    unit: "fraction",
    formula: def.formula,
    calculation: `${metric} = ${price(num.price)} / ${price(den.price)} − 1 = ${pct(value)}`,
    inputs: [input(def.num), input(def.den)],
    sample: null,
    receipt_ids: receiptIds,
    sources: [],
    notes,
  };
}

export function sampleOf(stats: GapStats, setAside = 0): VerifySample {
  return {
    n: stats.n,
    excluded: stats.nExcluded,
    excluded_by_reason: { ...stats.excludedByReason },
    fallback_pool: stats.nFallbackPool,
    set_aside: setAside,
    small_sample: stats.smallSample,
  };
}

interface StatContext {
  idPrefix: string;
  /** e.g. "all tickers, Sunday 19:00 ET, default criterion, all weekends". */
  scope: string;
  sources: VerifySourceSummary[];
  setAside: number;
  extraNotes: string[];
}

function proportionVerification(ctx: StatContext, stats: GapStats, key: "mondayAboveWeekend" | "mondayAboveFriday", p: Proportion | null): Verification {
  const rule = key === "mondayAboveWeekend" ? "r = O_mon / P_obs − 1 > 0" : "g = O_mon / C_fri − 1 > 0";
  const label = key === "mondayAboveWeekend" ? "Monday opened above the weekend price" : "Monday opened above the Friday close";
  return {
    id: `${ctx.idPrefix}.${key}`,
    label: `${label} (${ctx.scope})`,
    value: p?.p ?? null,
    unit: "fraction",
    formula: `k / n, where k = usable weekends with ${rule} (strict: 0 does not count); 95 % Wilson score interval`,
    calculation: p ? `${p.k} / ${p.n} = ${share(p.p)} (95 % CI ${share(p.lo)}–${share(p.hi)})` : null,
    inputs: p
      ? [
          { name: "k", value: p.k },
          { name: "n", value: p.n },
          { name: "CI low", value: p.lo },
          { name: "CI high", value: p.hi },
        ]
      : [],
    sample: sampleOf(stats, ctx.setAside),
    receipt_ids: [],
    sources: ctx.sources,
    notes: ctx.extraNotes,
  };
}

const DIST_LABEL = { m: "weekend move m", g: "Monday gap g", r: "weekend-to-Monday result r" } as const;

function distributionVerifications(ctx: StatContext, stats: GapStats, metric: "m" | "g" | "r", d: Distribution | null): Verification[] {
  const out: Verification[] = [];
  const name = DIST_LABEL[metric];
  for (const [q, key] of [
    [5, "p5"],
    [50, "p50"],
    [95, "p95"],
  ] as const) {
    out.push({
      id: `${ctx.idPrefix}.${metric}.${key}`,
      label: `P${q} of the ${name} (${ctx.scope})`,
      value: d ? d[key] : null,
      unit: "fraction",
      formula: `P${q} of ${METRIC_DEF[metric].formula} over the n usable weekends (type-7 percentile: linear interpolation between order statistics)`,
      calculation: d ? `P${q} of ${d.n} values of ${metric} = ${pct(d[key])}` : null,
      inputs: d ? [{ name: "n", value: d.n }] : [],
      sample: sampleOf(stats, ctx.setAside),
      receipt_ids: [],
      sources: ctx.sources,
      notes: ctx.extraNotes,
    });
  }
  out.push({
    id: `${ctx.idPrefix}.${metric}.min`,
    label: `Worst ${name} (${ctx.scope})`,
    value: d ? d.min.value : null,
    unit: "fraction",
    formula: `min of ${METRIC_DEF[metric].formula} over the n usable weekends (ties: the oldest weekend)`,
    calculation: d ? `min = ${pct(d.min.value)} (${d.min.ticker ? `${d.min.ticker}, ` : ""}weekend of ${d.min.weekendId})` : null,
    inputs: d
      ? [
          { name: "weekend", value: d.min.weekendId },
          { name: "ticker", value: d.min.ticker },
          { name: "n", value: d.n },
        ]
      : [],
    sample: sampleOf(stats, ctx.setAside),
    receipt_ids: [],
    sources: ctx.sources,
    notes: d?.min.ticker ? [...ctx.extraNotes, `Per-weekend receipts: /api/ticker/${d.min.ticker}?weekend=${d.min.weekendId}`] : ctx.extraNotes,
  });
  return out;
}

function maeVerification(ctx: StatContext, stats: GapStats): Verification {
  const mae = stats.mae;
  return {
    id: `${ctx.idPrefix}.mae.skill`,
    label: `Does the weekend price anticipate Monday? (${ctx.scope})`,
    value: mae?.skill ?? null,
    unit: "fraction",
    formula: "skill = 1 − mean|g − m| / mean|g| (> 0: the weekend price is closer to the Monday open than the Friday close is)",
    calculation:
      mae && mae.skill !== null
        ? `1 − ${(mae.maeWeekendMove * 100).toFixed(2)} % / ${(mae.maeZero * 100).toFixed(2)} % = ${pct(mae.skill)}`
        : null,
    inputs: mae
      ? [
          { name: "mean|g − m|", value: mae.maeWeekendMove },
          { name: "mean|g|", value: mae.maeZero },
          { name: "n", value: mae.n },
        ]
      : [],
    sample: sampleOf(stats, ctx.setAside),
    receipt_ids: [],
    sources: ctx.sources,
    notes: ctx.extraNotes,
  };
}

/** Every highlighted figure of one statistics block, keyed by its id. */
export function statsVerifications(stats: GapStats, ctx: StatContext): Verification[] {
  return [
    proportionVerification(ctx, stats, "mondayAboveWeekend", stats.mondayAboveWeekend),
    proportionVerification(ctx, stats, "mondayAboveFriday", stats.mondayAboveFriday),
    ...distributionVerifications(ctx, stats, "g", stats.g),
    ...distributionVerifications(ctx, stats, "r", stats.r),
    ...distributionVerifications(ctx, stats, "m", stats.m),
    maeVerification(ctx, stats),
  ];
}

/** Verifications of both variants (all / without extreme events) of one criterion. */
export function variantVerifications<S extends GapStats>(
  variants: GapStatsVariants<S>,
  options: { criterion: "default" | "strict"; scope: string; sources: VerifySourceSummary[]; notes?: string[] },
): Record<string, Verification> {
  const out: Record<string, Verification> = {};
  const criterionLabel = options.criterion === "default" ? "default criterion (fallback pool on)" : "strict criterion (top-volume pool only)";
  const marks = (list: ExtremeEventMark[]) => list.map((e) => `${e.ticker} ${e.weekendId}`).join(", ");
  const common = options.notes ?? [];
  for (const v of ["all", "withoutExtreme"] as const) {
    const notes =
      v === "withoutExtreme" && variants.setAside.length > 0
        ? [...common, `Set aside as extreme events (still in the weekend table): ${marks(variants.setAside)}.`]
        : common;
    const list = statsVerifications(variants[v], {
      idPrefix: `${options.criterion}.${v}`,
      scope: `${options.scope}, ${criterionLabel}, ${v === "all" ? "all weekends" : "without extreme events"}`,
      sources: options.sources,
      setAside: v === "withoutExtreme" ? variants.setAside.length : 0,
      extraNotes: notes,
    });
    for (const item of list) out[item.id] = item;
  }
  return out;
}
