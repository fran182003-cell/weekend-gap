// <Verify> data for the highlighted figures of the exposure panel (A11, V1): position value, V·P5(g), V·min(g),
// V·P50(g) and the portfolio P5. Pure and isomorphic; same `Verification` shape as the internal API.
import type { ApiReceipt, Verification, VerifySample, VerifySourceSummary } from "../api/types";
import type { Receipt } from "../cg/receipt";
import { formatPct } from "../ui/format";
import {
  HISTORICAL_LABEL,
  checkLabel,
  formatMultiplier,
  formatUsd,
  formatWeekend,
  type ExposurePosition,
  type GapRiskStats,
  type PortfolioGapHistory,
  type PositionGapRisk,
  type TickerRisk,
} from "./exposure";
import type { ExitSide } from "./exit";
import type { PositionSizing, SizingBasis, SizingLine } from "./sizing";

/** Stable id for a receipt that has none (wallet responses are not snapshot entries). */
export function receiptId(r: Receipt): string {
  return `${r.source}:${r.endpoint}:${r.sha256.slice(0, 16)}`;
}

export function withIds(receipts: readonly Receipt[]): ApiReceipt[] {
  const seen = new Set<string>();
  const out: ApiReceipt[] = [];
  for (const r of receipts) {
    const id = receiptId(r);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ ...r, id });
  }
  return out;
}

function sample(stats: GapRiskStats): VerifySample {
  return {
    n: stats.n,
    excluded: stats.nExcluded,
    excluded_by_reason: stats.excludedByReason,
    fallback_pool: stats.nFallbackPool,
    set_aside: stats.setAside,
    small_sample: stats.smallSample,
  };
}

function price(v: number): string {
  return `$${v.toLocaleString("en-US", { maximumFractionDigits: 6 })}`;
}

/** Signed, to the cent: the verification shows the exact product. */
function usdExact(v: number): string {
  return formatUsd(v, { signed: true, cents: true });
}

export function valueVerification(p: ExposurePosition): Verification {
  const receipts = withIds(p.valueReceipts);
  const amountDetail =
    p.amountSource === "example"
      ? "Example amount (made up, not a real wallet)"
      : p.amountSource === "coingecko"
        ? "balance_raw / 10^decimals from CoinGecko wallet balances"
        : "sum of the owner's token accounts (Solana RPC), raw / 10^decimals";
  return {
    id: `wallet.${p.ticker}.value`,
    label: `${p.ticker} position value (USD)`,
    value: p.valueUsd,
    unit: "usd",
    formula: "value = amount_raw / 10^decimals × price (USD); never uiAmount × price",
    calculation: p.valueUsd === null || p.priceUsd === null ? null : `value = ${p.amount} × ${price(p.priceUsd)} = ${formatUsd(p.valueUsd, { cents: true })}`,
    inputs: [
      { name: "amount", value: p.amount, detail: amountDetail },
      {
        name: "price",
        value: p.priceUsd,
        detail: p.priceSource ?? "no price",
        receipt_ids: receipts.filter((r) => r.source === "coingecko").map((r) => r.id),
      },
    ],
    sample: null,
    receipt_ids: receipts.map((r) => r.id),
    sources: [],
    notes: [
      ...(p.multiplier !== null && p.multiplier !== 1
        ? [`Scaled UI Amount multiplier ×${formatMultiplier(p.multiplier)}: wallets display more units, the value uses the raw amount.`]
        : []),
      ...(checkLabel(p).explain ? [`RPC check: ${checkLabel(p).explain}`] : []),
    ],
  };
}

type RiskFigure = "p5" | "min" | "p50";

const FIGURE: Record<RiskFigure, { label: string; stat: string }> = {
  p5: { label: "bad Monday (P5 of g)", stat: "P5(g)" },
  min: { label: "worst recorded Monday (min of g)", stat: "min(g)" },
  p50: { label: "typical Monday (median of g)", stat: "P50(g)" },
};

export function riskVerification(
  p: ExposurePosition,
  risk: PositionGapRisk,
  ticker: TickerRisk,
  figure: RiskFigure,
  variant: "all" | "withoutExtreme" = "all",
): Verification {
  const s = risk.stats;
  const g = figure === "p5" ? s.p5 : figure === "min" ? s.min.value : s.p50;
  const usd = figure === "p5" ? risk.p5Usd : figure === "min" ? risk.minUsd : risk.p50Usd;
  const v = p.valueUsd ?? 0;
  const statDetail =
    figure === "min"
      ? `lowest g over ${s.n} usable weekends: weekend of ${formatWeekend(s.min.weekendId)}`
      : `${figure === "p5" ? "5th" : "50th"} percentile (linear interpolation, type 7) of g over ${s.n} usable weekends`;
  const sources: VerifySourceSummary[] = ticker.source ? [ticker.source] : [];
  return {
    id: `wallet.${p.ticker}.${variant}.${figure}`,
    label: `${p.ticker}: ${FIGURE[figure].label} in USD${variant === "withoutExtreme" ? ", without extreme events" : ""}`,
    value: usd,
    unit: "usd",
    formula: `V × ${FIGURE[figure].stat}, with g = O_mon / C_fri − 1 (onchain price, Friday close → Monday open)`,
    calculation: `${formatUsd(v, { cents: true })} × ${formatPct(g, { digits: 2, signed: true })} = ${usdExact(usd)}`,
    inputs: [
      { name: "V", value: Number(v.toFixed(2)), detail: "position value (USD)" },
      { name: FIGURE[figure].stat, value: Number(g.toFixed(6)), detail: statDetail },
    ],
    sample: sample(s),
    receipt_ids: [],
    sources,
    notes: [
      `${HISTORICAL_LABEL[0].toUpperCase()}${HISTORICAL_LABEL.slice(1)}.`,
      ...(variant === "withoutExtreme" ? ticker.setAside.map((e) => `Set aside: ${formatWeekend(e.weekendId)} (${e.label})`) : []),
      `Every weekend of ${p.ticker}, with its candles and receipts: /t/${p.ticker}`,
    ],
  };
}

export function portfolioVerification(
  h: PortfolioGapHistory,
  risk: Readonly<Record<string, TickerRisk>>,
  positions: readonly ExposurePosition[],
  variant: "all" | "withoutExtreme" = "all",
): Verification {
  const values = new Map<string, number>();
  for (const p of positions) if (h.tickers.includes(p.ticker) && p.valueUsd !== null) values.set(p.ticker, (values.get(p.ticker) ?? 0) + p.valueUsd);
  return {
    id: `wallet.portfolio.${variant}.p5`,
    label: `Portfolio: bad Monday (P5 of the weekend totals) in USD${variant === "withoutExtreme" ? ", without extreme events" : ""}`,
    value: h.p5Usd,
    unit: "usd",
    formula: "for each weekend where every held ticker is usable: Σ V_i × g_i; then P5 over those weekends (type 7)",
    calculation: `P5 of ${h.n} weekend totals = ${usdExact(h.p5Usd)} (worst ${usdExact(h.worst.usd)} on ${formatWeekend(h.worst.weekendId)}, median ${usdExact(h.p50Usd)})`,
    inputs: [...values].map(([t, v]) => ({
      name: `V(${t})`,
      value: Number(v.toFixed(2)),
      detail: `${risk[t]?.series.length ?? 0} usable weekends for ${t}`,
    })),
    sample: null,
    receipt_ids: [],
    sources: h.tickers.flatMap((t) => (risk[t]?.source ? [risk[t].source!] : [])),
    notes: [
      `n = ${h.n} weekends where every held ticker has a usable measurement; no ticker is filled in or interpolated.`,
      ...(h.excludedTickers.length > 0 ? [`Left out (no price or no history): ${h.excludedTickers.join(", ")}.`] : []),
      `${HISTORICAL_LABEL[0].toUpperCase()}${HISTORICAL_LABEL.slice(1)}.`,
    ],
  };
}

const SIZING_BASIS: Record<SizingBasis, { label: string; stat: string }> = {
  p5: { label: "bad Monday (P5 of g)", stat: "P5(g)" },
  worst: { label: "worst recorded Monday (min of g)", stat: "min(g)" },
};

/** Units that fit a loss limit at one basis: N = X / (price × |g|), and after the round-trip cost of its size tier. */
export function sizingVerification(p: ExposurePosition, sizing: PositionSizing, l: SizingLine, ticker: TickerRisk, stats: GapRiskStats): Verification {
  const statDetail =
    l.basis === "worst"
      ? `lowest g over ${stats.n} usable weekends: weekend of ${formatWeekend(stats.min.weekendId)}`
      : `5th percentile (linear interpolation, type 7) of g over ${stats.n} usable weekends`;
  const gText = formatPct(l.g, { digits: 2, signed: true });
  const units = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 4 });
  const c = l.withCost;
  const costPart = c
    ? `; after costs (${c.tierLabel} trades, c_e = ${formatPct(c.entryCost, { digits: 3 })} weekend n = ${c.entryN}, c_x = ${formatPct(c.exitCost, { digits: 3 })} Monday open n = ${c.exitN}): N_c = X / (price × (c_e + c_x(1 + g) − g)) = ${formatUsd(sizing.maxLossUsd, { cents: true })} / (${price(sizing.price)} × ${formatPct(c.lossPerDollar, { digits: 3 })}) = ${units(c.maxUnits)} units (≈ ${formatUsd(c.maxValueUsd, { cents: true })}, of which ${formatUsd(c.costUsd, { cents: true })} is the round-trip cost)`
    : l.costMissingTier
      ? `; cost not included: no measured weekend and Monday-open cost for ${l.costMissingTier} trades`
      : "; cost not included: no recorded trades for this ticker";
  const calculation =
    l.maxUnits === null
      ? `${SIZING_BASIS[l.basis].stat} = ${gText} ≥ 0: no recorded loss at this level, so no cap from it`
      : `N = ${formatUsd(sizing.maxLossUsd, { cents: true })} / (${price(sizing.price)} × ${formatPct(-l.g, { digits: 2 })}) = ${units(l.maxUnits)} units (≈ ${formatUsd(l.maxValueUsd ?? 0, { cents: true })})${costPart}`;
  return {
    id: `wallet.${p.ticker}.sizing.${l.basis}`,
    label: `${p.ticker}: units that fit a ${formatUsd(sizing.maxLossUsd)} loss limit, ${SIZING_BASIS[l.basis].label}`,
    value: c ? c.maxUnits : l.maxUnits,
    unit: "count",
    formula: `N = X / (price × |${SIZING_BASIS[l.basis].stat}|) before costs; N_c = X / (price × (c_e + c_x(1 + g) − g)) after the round-trip cost of the size tier N_c falls in (c_e: weekend window, c_x: Monday-open window, each max(0, median spread / 2)); g = O_mon / C_fri − 1; the held units are compared with N_c when it exists`,
    calculation,
    inputs: [
      { name: "X", value: sizing.maxLossUsd, detail: "loss limit you typed (USD, one weekend)" },
      { name: "price", value: sizing.price, detail: p.priceSource ?? "position price" },
      { name: SIZING_BASIS[l.basis].stat, value: Number(l.g.toFixed(6)), detail: statDetail },
      ...(c
        ? [
            { name: "c_e", value: Number(c.entryCost.toFixed(6)), detail: `median one-way cost of ${c.tierLabel} trades, Sunday 18:00-20:00 ET, n = ${c.entryN} weekends` },
            { name: "c_x", value: Number(c.exitCost.toFixed(6)), detail: `median one-way cost of ${c.tierLabel} trades, Monday 09:30-10:00 ET, n = ${c.exitN} weekends` },
          ]
        : []),
      { name: "held", value: sizing.held, detail: "units held (amount_raw / 10^decimals)" },
    ],
    sample: sample(stats),
    receipt_ids: [],
    sources: ticker.source ? [ticker.source] : [],
    notes: [
      `${HISTORICAL_LABEL[0].toUpperCase()}${HISTORICAL_LABEL.slice(1)}. Monday can open further away than any recorded weekend.`,
      "Arithmetic on recorded weekends, not a recommendation to buy, sell or hold. The round-trip cost is the measured median spread of trades of that size; slippage beyond it and the price of any real order are not included.",
      ...(p.priceRecordedAt ? [`Price recorded on ${p.priceRecordedAt.slice(0, 10)} (snapshot), not today's price.`] : []),
    ],
  };
}

/** Cost of leaving now: V × max(0, median spread / 2) of the weekend window, for trades of the position's size. */
export function exitCostVerification(p: ExposurePosition, side: ExitSide, ticker: TickerRisk): Verification {
  const v = p.valueUsd ?? 0;
  const server = side.source?.verification ?? null;
  const resolved = side.status === "ok" && side.cost !== null && side.costUsd !== null;
  return {
    id: `wallet.${p.ticker}.exit.cost`,
    label: `${p.ticker}: observed weekend cost of trading ${formatUsd(v)} (${side.bucketLabel ?? "no size bucket"} trades)`,
    value: side.costUsd,
    unit: "usd",
    formula: "V × max(0, median spread / 2), spread = measured round-trip effective spread of trades of this size in the Sunday 18:00-20:00 ET window",
    calculation: resolved
      ? `${formatUsd(v, { cents: true })} × ${formatPct(side.cost!, { digits: 3 })} = ${formatUsd(side.costUsd!, { cents: true })}`
      : side.status === "below_resolution"
        ? `median spread ${formatPct(side.medianSpread ?? 0, { digits: 3, signed: true })} ≤ 0: the cost is below what the trades can resolve (≈ $0)`
        : "not enough weekend trades at this size: no figure",
    inputs: [
      { name: "V", value: Number(v.toFixed(2)), detail: `position value (USD), size bucket ${side.bucketLabel ?? "none"}` },
      { name: "median spread", value: side.medianSpread, detail: `over ${side.n} weekends with enough trades of this size` },
      { name: "weekends with too few trades of this size", value: side.insufficient },
      ...(server ? server.inputs.filter((i) => i.name === "weekends with a negative spread (cost 0)" || i.name === "trades behind the figure") : []),
    ],
    sample: server?.sample ?? null,
    receipt_ids: [],
    sources: server?.sources ?? (ticker.source ? [ticker.source] : []),
    notes: [
      "Half the observed spread of the trades of this size at the weekend, as the median of the recorded weekends. It is what the market charged, not a quote for any order, and it excludes the Monday-open cost.",
      ...(server ? server.notes : []),
      `${HISTORICAL_LABEL[0].toUpperCase()}${HISTORICAL_LABEL.slice(1)}; not a recommendation to buy, sell or hold.`,
    ],
  };
}
