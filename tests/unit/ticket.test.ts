/**
 * Weekend ticket (B2): pure builder, settlement, canonical JSON and the cost wording. Numbers checked by hand.
 *
 * Costs (one-way): 0.2 % in, 0.3 % out for the $0–1k tier of every weekend unless stated.
 *   buy:  net = (1 + r)(1 − 0.003) / (1 + 0.002) − 1;  r = +10 % → 1.1 × 0.997 / 1.002 − 1 = +9.4510978 %
 *   sell: net = (1 − 0.002) − (1 + r)(1 + 0.003); r = +10 % → 0.998 − 1.1 × 1.003 = −10.53 %  (the same units bought back)
 */
import { describe, expect, it } from "vitest";

import { SIZE_BUCKETS, type CostSummary } from "@/lib/gap/cost";
import {
  M_BANDS,
  buildTicket,
  canonicalJson,
  parseTicketSize,
  settleTicket,
  sideGross,
  ticketDigest,
  ticketExport,
  tierNetStats,
  type TicketLeg,
  type TicketWeekend,
  type TypicalCosts,
} from "@/lib/ticket/ticket";
import { riskVerification } from "@/lib/ticket/verify";
import { BELOW_RESOLUTION, NOT_ENOUGH_TRADES, costLabel, formatSignedUsd, originLabel } from "@/lib/ui/cost";

const leg = (cost: number | null, source: TicketLeg["source"] = "this_weekend", trades: number | null = 40): TicketLeg => ({ cost, source: cost === null ? null : source, weekends: null, trades });
const none = leg(null);
const four = (first: TicketLeg): TicketLeg[] => [first, none, none, none];

function week(id: string, m: number | null, r: number | null, over: Partial<TicketWeekend> = {}): TicketWeekend {
  return {
    id,
    usable: true,
    extreme: false,
    cFri: 100,
    pObs: m === null ? null : 100 * (1 + m),
    oMon: m === null || r === null ? null : 100 * (1 + m) * (1 + r),
    m,
    r,
    entry: four(leg(0.002)),
    exit: four(leg(0.003)),
    maxTradeUsd: 3000,
    ...over,
  };
}

const summary = (n: number, median_cost: number | null): CostSummary => ({
  bucket: "0-1k",
  n,
  insufficient: 0,
  negative: 0,
  median_spread: median_cost === null ? null : median_cost * 2,
  p25_spread: null,
  p50_spread: null,
  p75_spread: null,
  median_cost,
  trades: 100,
} as unknown as CostSummary);

const typical = (c: number | null, n = 20): TypicalCosts => ({
  weekend: SIZE_BUCKETS.map((_, i) => (i === 0 ? summary(n, c) : summary(0, null))),
  monday_open: SIZE_BUCKETS.map((_, i) => (i === 0 ? summary(n, c === null ? null : c * 1.5) : summary(0, null))),
});

const WEEKENDS: TicketWeekend[] = [
  week("2026-01-02", -0.002, -0.05), // |m| < 0.5 %, a loss
  week("2026-01-09", -0.004, 0.02), // < 0.5 %
  week("2026-01-16", -0.01, 0.1), // 0.5–1.5 %
  week("2026-01-23", -0.012, -0.02),
  week("2026-01-30", -0.05, 0.3), // ≥ 3 %
  week("2026-02-06", 0.02, 0.01), // premium: not in the buy history
  week("2026-02-13", -0.01, 0.04, { usable: false }),
  week("2026-02-20", -0.01, 0.1), // the ticket's own weekend
];

const base = { ticker: "TSLAx", side: "buy_weekend" as const, sizeUsd: 500, weekends: WEEKENDS, weekendId: "2026-02-20", typical: typical(0.0025), observation: "sun19", snapshotDate: "2026-12-03" };

describe("sideGross and parseTicketSize", () => {
  it("buy gains r, sell gains P_obs / O_mon − 1", () => {
    expect(sideGross(0.1, "buy_weekend")).toBeCloseTo(0.1, 12);
    expect(sideGross(0.1, "sell_weekend")).toBeCloseTo(-0.1, 12); // the same units bought back 10 % higher: −10 % of size
    expect(sideGross(null, "buy_weekend")).toBeNull();
    expect(sideGross(-1, "sell_weekend")).toBeNull();
  });
  it("parses sizes and refuses nonsense", () => {
    expect(parseTicketSize("$2,500")).toBe(2500);
    expect(parseTicketSize("0")).toBeNull();
    expect(parseTicketSize("-5")).toBeNull();
    expect(parseTicketSize("abc")).toBeNull();
    expect(parseTicketSize("1e9")).toBeNull();
    expect(parseTicketSize("")).toBeNull();
  });
});

describe("buildTicket", () => {
  const t = buildTicket(base);

  it("uses this weekend's own cost for entry and the typical one for exit (Monday is unknown at placement)", () => {
    expect(t.bucket).toBe("0-1k");
    expect(t.cost.entry).toMatchObject({ status: "ok", cost: 0.002, source: "this_weekend", n_trades: 40, typical_cost: 0.0025, typical_n: 20 });
    expect(t.cost.exit).toMatchObject({ status: "ok", cost: 0.0025 * 1.5, source: "ticker_median", n_weekends: 20 });
    expect(t.cost.round_trip).toBeCloseTo(0.002 + 0.00375, 12);
  });

  it("executable move applies the entry cost to m (buying pays more)", () => {
    // (1 − 0.01)(1 + 0.002) − 1 = −0.80 %... = −0.00798
    expect(t.weekend!.executable_move).toBeCloseTo(0.99 * 1.002 - 1, 12);
    expect(t.weekend!.m_side_fits).toBe(true);
  });

  it("excludes its own weekend and unusable ones from the history, and keeps only discounts for a buy", () => {
    expect(t.history.rows.map((x) => x.weekend_id)).toEqual(["2026-01-02", "2026-01-09", "2026-01-16", "2026-01-23", "2026-01-30"]);
    expect(t.history.excludes_weekend_id).toBe("2026-02-20");
  });

  it("groups by |m| band with n, the current band highlighted, and net with the weekend's own costs", () => {
    const by = Object.fromEntries(t.history.bands.map((b) => [b.id, b]));
    expect(by["lt0.5"]).toMatchObject({ n: 2, n_positive: 1, n_net: 2, current: false, small_sample: true });
    expect(by["0.5-1.5"]).toMatchObject({ n: 2, n_positive: 1, current: true }); // own |m| = 1 %
    expect(by["1.5-3"].n).toBe(0);
    expect(by["1.5-3"].median_gross).toBeNull();
    expect(by["ge3"]).toMatchObject({ n: 1, n_positive: 1 });
    // 0.5–1.5 %: results +10 % and −2 %; median = 4 %. net of +10 % = 1.1·0.997/1.002 − 1.
    expect(by["0.5-1.5"].median_gross).toBeCloseTo(0.04, 12);
    const net10 = (1.1 * 0.997) / 1.002 - 1;
    const netM2 = (0.98 * 0.997) / 1.002 - 1;
    expect(by["0.5-1.5"].median_net).toBeCloseTo((net10 + netM2) / 2, 12);
    expect(by["0.5-1.5"].worst_gross).toEqual({ weekend_id: "2026-01-23", value: -0.02 });
    expect(M_BANDS).toHaveLength(4);
  });

  it("risk in dollars: P5 and the worst weekend with its date, after and before costs", () => {
    // Other usable weekends (6): r = −5 %, +2 %, +10 %, −2 %, +30 %, +1 %. Sorted: −5, −2, 1, 2, 10, 30 → P5: h = 0.25 → −5 + 0.25·3 = −4.25 %.
    expect(t.risk.n).toBe(6);
    expect(t.risk.p5_gross).toBeCloseTo(-0.0425, 12);
    expect(t.risk.p5_gross_usd).toBeCloseTo(-21.25, 9);
    expect(t.risk.worst).toMatchObject({ weekend_id: "2026-01-02", gross: -0.05 });
    expect(t.risk.worst!.gross_usd).toBeCloseTo(-25, 9);
    const netWorst = (0.95 * 0.997) / 1.002 - 1;
    expect(t.risk.worst!.net).toBeCloseTo(netWorst, 12);
    expect(t.risk.worst!.net_usd).toBeCloseTo(500 * netWorst, 9);
    expect(t.risk.n_losing).toBe(2);
    expect(t.risk.small_sample).toBe(true);
  });

  it("a size tier without trades has no cost and no net result, and nothing is borrowed from another tier", () => {
    const big = buildTicket({ ...base, sizeUsd: 30_000 });
    expect(big.bucket).toBe("25k+");
    expect(big.cost.entry).toMatchObject({ status: "not_enough_trades", cost: null, source: null });
    expect(big.cost.round_trip).toBeNull();
    expect(big.weekend!.executable_move).toBeNull();
    expect(big.risk.p5_net).toBeNull();
    expect(big.risk.p5_net_usd).toBeNull();
    expect(big.risk.p5_gross_usd).toBeCloseTo(30_000 * -0.0425, 6); // still shown before costs
    expect(big.history.bands.every((b) => b.median_net === null && b.n_net === 0)).toBe(true);
    expect(big.cost.size_vs_largest_trade).toBeCloseTo(10, 12); // 30,000 / 3,000
  });

  it("falls back to the ticker median only when it rests on at least 3 weekends", () => {
    const noOwn = WEEKENDS.map((w) => (w.id === "2026-02-20" ? { ...w, entry: [none, none, none, none] } : w));
    expect(buildTicket({ ...base, weekends: noOwn }).cost.entry).toMatchObject({ cost: 0.0025, source: "ticker_median", n_weekends: 20 });
    expect(buildTicket({ ...base, weekends: noOwn, typical: typical(0.0025, 2) }).cost.entry).toMatchObject({ status: "not_enough_trades", cost: null });
  });

  it("a cost of 0 is 'below resolution', never a precise zero", () => {
    const zero = WEEKENDS.map((w) => (w.id === "2026-02-20" ? { ...w, entry: four(leg(0)) } : w));
    expect(buildTicket({ ...base, weekends: zero }).cost.entry).toMatchObject({ status: "below_resolution", cost: 0 });
    expect(costLabel(0)).toBe(BELOW_RESOLUTION);
    expect(costLabel(null)).toBe(NOT_ENOUGH_TRADES);
    expect(costLabel(0.0018)).toBe("0.180%");
  });

  it("sell side: premiums only, result is −r (the same units bought back)", () => {
    const s = buildTicket({ ...base, side: "sell_weekend", weekendId: "2026-02-06" });
    expect(s.history.sign).toBe("m>0");
    expect(s.history.rows).toEqual([]); // the only premium weekend is the ticket's own
    expect(s.risk.n).toBe(6);
    const worstSell = -0.3; // r = +30 % is the worst for a seller
    expect(s.risk.worst).toMatchObject({ weekend_id: "2026-01-30" });
    expect(s.risk.worst!.gross).toBeCloseTo(worstSell, 12);
  });

  it("without a weekend: no weekend block, typical costs only", () => {
    const n = buildTicket({ ...base, weekendId: null });
    expect(n.weekend).toBeNull();
    expect(n.cost.entry).toMatchObject({ cost: 0.0025, source: "ticker_median" });
    expect(n.history.rows).toHaveLength(6 - 1 + 1); // all five discounts + own weekend now counts as "other"
  });

  it("is deterministic and holds no Monday data of its own weekend", () => {
    expect(canonicalJson(buildTicket(base))).toBe(canonicalJson(buildTicket({ ...base, weekends: [...WEEKENDS].reverse() })));
    const text = canonicalJson(t);
    expect(text).not.toContain("o_mon");
    expect(t.weekend).not.toHaveProperty("o_mon");
  });
});

describe("settleTicket (Reveal Monday)", () => {
  it("settles a buy before and after costs, in USD", () => {
    const t = buildTicket({ ...base, sizeUsd: 800 });
    const s = settleTicket(t, WEEKENDS, typical(0.0025))!;
    // Own weekend: r = +10 %; entry 0.2 % (this weekend), exit 0.3 % (this weekend's Monday window).
    expect(s).toMatchObject({ status: "settled", entry_cost: 0.002 });
    expect(s.exit).toMatchObject({ cost: 0.003, source: "this_weekend" });
    expect(s.gross).toBeCloseTo(0.1, 12);
    expect(s.gross_usd).toBeCloseTo(80, 9);
    const net = (1.1 * 0.997) / 1.002 - 1;
    expect(s.net).toBeCloseTo(net, 12); // +9.4511 %
    expect(s.net_usd).toBeCloseTo(800 * net, 9);
  });

  it("settles a sell: a Monday above the weekend price loses", () => {
    const t = buildTicket({ ...base, side: "sell_weekend", sizeUsd: 800 });
    const s = settleTicket(t, WEEKENDS, typical(0.0025))!;
    expect(s.gross).toBeCloseTo(-0.1, 12);
    expect(s.net).toBeCloseTo(0.998 - 1.1 * 1.003, 12); // −10.53 % of size: the same units bought back
    expect(s.net_usd!).toBeCloseTo(-800 * 0.1053, 9);
  });

  it("sell $500 (by hand): the units are bought back, so a +25 % move loses $125, not $100", () => {
    // Invented prices: P_obs 200, O_mon 250 → r = +25 %. Units sold = 500 / 200 = 2.5; bought back for 2.5 × 250 = $625.
    const w = week("2026-11-21", 200 / 160 - 1, 250 / 200 - 1, { cFri: 160, pObs: 200, oMon: 250, entry: four(leg(0)), exit: four(leg(0)) });
    const t = buildTicket({ ...base, ticker: "NVDAx", side: "sell_weekend", sizeUsd: 500, weekends: [w], weekendId: "2026-11-21", typical: typical(0) });
    const s = settleTicket(t, [w], typical(0))!;
    expect(s.gross_usd!).toBeCloseTo(-125, 9);
    expect(s.net_usd!).toBeCloseTo(-125, 9); // costs of 0: the net equals the gross
    expect(s.net_usd!).not.toBeCloseTo(-100, 0); // the 1/(1 + r) − 1 convention (buying back the same dollars)
  });

  it("without an exit cost for the size, gross is shown and net is null", () => {
    const t = buildTicket({ ...base, sizeUsd: 3000 }); // $1k–5k tier: no cost anywhere
    const s = settleTicket(t, WEEKENDS, typical(0.0025))!;
    expect(s.status).toBe("not_enough_trades");
    expect(s.gross_usd).toBeCloseTo(300, 9);
    expect(s.net).toBeNull();
    expect(s.net_usd).toBeNull();
  });

  it("is null without a weekend or size tier", () => {
    expect(settleTicket(buildTicket({ ...base, weekendId: null }), WEEKENDS, null)).toBeNull();
  });
});

describe("canonical JSON, digest and export", () => {
  it("sorts keys, drops undefined and turns non-finite numbers into null", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: undefined, c: Number.NaN }] })).toBe('{"a":[2,{"c":null}],"b":1}');
  });

  it("hashes the canonical ticket (64 hex) and exports ticket, hash, settlement and receipts", async () => {
    const t = buildTicket(base);
    const d = await ticketDigest(t);
    expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(await ticketDigest(buildTicket({ ...base, sizeUsd: 501 }))).not.toBe(d);
    const file = await ticketExport(t, settleTicket(t, WEEKENDS, typical(0.0025)), [{ id: "r1", endpoint: "/x", params: { a: 1 }, fetched_at: "2026-12-03T10:00:00Z", sha256: "ab".repeat(32) }]);
    expect(file.ticket_sha256).toBe(d);
    expect(file.receipts).toHaveLength(1);
    expect(file.settlement?.status).toBe("settled");
    expect(file.attribution.join(" ")).toContain("CoinGecko");
  });
});

describe("tier statistics and verification data", () => {
  it("counts weekends with and without a cost per tier", () => {
    const stats = tierNetStats(WEEKENDS);
    const small = stats.find((s) => s.bucket === "0-1k")!;
    expect(small.n).toBe(7);
    expect(small.n_net).toBe(7);
    const large = stats.find((s) => s.bucket === "5k-25k")!;
    expect(large).toMatchObject({ n: 7, n_net: 0, p5_net: null, p50_net: null });
    expect(large.p5_gross).not.toBeNull();
  });

  it("risk verification lists the figure with its calculation and USD", () => {
    const t = buildTicket(base);
    const v = riskVerification(t, "p5_gross", [])!;
    expect(v.calculation).toBe("P5 over 6 weekends = −4.25%; × $500 = −$21.25");
    expect(riskVerification(buildTicket({ ...base, sizeUsd: 30_000 }), "p5_net", [])).toBeNull();
  });

  it("formats signed dollars and origins", () => {
    expect(formatSignedUsd(-1234.5)).toBe("−$1,235");
    expect(formatSignedUsd(-21.25)).toBe("−$21.25");
    expect(formatSignedUsd(80, { signed: true })).toBe("+$80.00");
    expect(originLabel("this_weekend", null, 40)).toBe("this weekend's trades, n = 40");
    expect(originLabel("ticker_median", 12, null)).toBe("ticker median over n = 12 weekends");
    expect(originLabel(null, null, null)).toBeNull();
  });
});
