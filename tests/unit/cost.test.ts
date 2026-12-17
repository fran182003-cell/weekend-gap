/**
 * Observed cost (B1): spread per size bucket, the "insufficient trades" rule, anomalous trades, the summary across
 * weekends and the net result, all worked by hand; the address-free reduction of a trades body; the trades.json
 * window record and its consistency check (what verify-snapshot runs).
 */
import { describe, expect, it } from "vitest";
import { syntheticAddress } from "./base58";

import { costTrades } from "@/lib/data/trades-aggregate";
import {
  MAX_TRADE_PAGES,
  checkCostWindow,
  costWindowRange,
  costWindowRecord,
  poolFeeOf,
  tradesRequest,
  utcMinute,
  type TradePageReceipt,
} from "@/lib/data/trades";
import { weekendFor } from "@/lib/gap/calendar";
import {
  MIN_TRADES_PER_SIDE,
  bucketCost,
  bucketFor,
  matchTrades,
  executableMove,
  netResult,
  summarizeCosts,
  windowCost,
  type BucketCost,
  type CostTrade,
  type MatchedTrade,
} from "@/lib/gap/cost";
import { MINTS } from "./solana-helpers";

const BASE = MINTS.TSLAx;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
// Not an address: the reduction must drop whatever is in these fields.
const SIGNER = ["SIGNER", "PLACEHOLDER", "NOT", "AN", "ADDRESS"].join("_");
const TX = ["TX", "PLACEHOLDER"].join("_");

const t = (side: "buy" | "sell", price: number, base: number, extra: Partial<CostTrade> = {}): CostTrade => ({
  at: 1_795_400_000,
  side,
  price,
  base,
  usd: price * base,
  anomalous: false,
  ...extra,
});

describe("size buckets", () => {
  it("assigns [min, max) by USD volume", () => {
    expect(bucketFor(0.5)).toBe("0-1k");
    expect(bucketFor(999.99)).toBe("0-1k");
    expect(bucketFor(1000)).toBe("1k-5k");
    expect(bucketFor(4999)).toBe("1k-5k");
    expect(bucketFor(5000)).toBe("5k-25k");
    expect(bucketFor(25_000)).toBe("25k+");
    expect(bucketFor(2e6)).toBe("25k+");
    expect(bucketFor(0)).toBeNull();
    expect(bucketFor(-1)).toBeNull();
    expect(bucketFor(Number.NaN)).toBeNull();
  });
});

describe("matchTrades (local midpoint before each trade)", () => {
  it("midpoint from the buys and sells of the lookback, never from the same second, by hand", () => {
    const trades = [
      t("buy", 101, 1, { at: 0 }),
      t("sell", 99, 1, { at: 1 }),
      t("buy", 101.5, 1, { at: 10 }),
      t("sell", 50, 1, { at: 10 }), // same second as the buy above: not "before" it
      t("sell", 99.5, 1, { at: 20 }),
    ];
    const m = matchTrades(trades, 120);
    // t = 0: nothing before. t = 1: only a buy before → no midpoint.
    expect(m[0].mid).toBeNull();
    expect(m[1].mid).toBeNull();
    // t = 10 buy: buys {101}, sells {99} → m = 100; e = 2 × (101.5 − 100) / 100 = 0.03.
    const buy10 = m.find((x) => x.at === 10 && x.side === "buy")!;
    expect(buy10.mid).toBeCloseTo(100, 12);
    expect(buy10.e).toBeCloseTo(0.03, 12);
    // t = 20 sell: buys {101, 101.5} → 101.25; sells {99, 50} → 74.5; m = 87.875; e = −2 × (99.5 − 87.875) / 87.875.
    const sell20 = m.find((x) => x.at === 20)!;
    expect(sell20.mid).toBeCloseTo(87.875, 12);
    expect(sell20.e).toBeCloseTo((-2 * (99.5 - 87.875)) / 87.875, 12);
    // A 15 s lookback at t = 20 only sees t = 10 (one buy at 101.5 and one sell at 50): m = 75.75.
    expect(matchTrades(trades, 15).find((x) => x.at === 20)!.mid).toBeCloseTo(75.75, 12);
    // A 5 s lookback sees nothing.
    expect(matchTrades(trades, 5).find((x) => x.at === 20)!.mid).toBeNull();
  });

  it("weights the midpoint of each side by amount (VWAP)", () => {
    // Buys 1 @ 100 and 3 @ 104 → VWAP 103; sell 1 @ 97 → m = 100; a sell at 99 then has e = −2 × (99 − 100) / 100 = 0.02.
    const m = matchTrades([t("buy", 100, 1, { at: 0 }), t("buy", 104, 3, { at: 1 }), t("sell", 97, 1, { at: 2 }), t("sell", 99, 1, { at: 3 })]);
    expect(m[3].mid).toBeCloseTo(100, 12);
    expect(m[3].e).toBeCloseTo(0.02, 12);
  });
});

const mt = (side: "buy" | "sell", e: number | null, usd: number): MatchedTrade => ({ ...t(side, 100, usd / 100), usd, mid: e === null ? null : 100, e });

describe("bucketCost", () => {
  it("spread = mean of the two sides' volume-weighted effective spreads; cost = half of it, by hand", () => {
    // Buys: e 0.01 on $1,000 and 0.004 on $3,000 → (10 + 12) / 4,000 = 0.0055 (plus 3 × 0.0055 on $2,000: unchanged).
    // Sells: 5 × 0.0015 → 0.0015. spread = (0.0055 + 0.0015) / 2 = 0.0035; cost = 0.00175.
    const trades = [mt("buy", 0.01, 1000), mt("buy", 0.004, 3000), ...Array.from({ length: 3 }, () => mt("buy", 0.0055, 2000)), ...Array.from({ length: 5 }, () => mt("sell", 0.0015, 2000))];
    const b = bucketCost("1k-5k", trades);
    expect(b).toMatchObject({ n_buys: 5, n_sells: 5, matched_buys: 5, matched_sells: 5, status: "ok", negative_spread: false });
    expect(b.e_buy).toBeCloseTo(0.0055, 12);
    expect(b.e_sell).toBeCloseTo(0.0015, 12);
    expect(b.spread).toBeCloseTo(0.0035, 12);
    expect(b.cost).toBeCloseTo(0.00175, 12);
    expect(b.buy_volume_usd).toBeCloseTo(10_000, 9);
    expect(b.vwap_buy).toBeCloseTo(100, 12);
  });

  it(`needs ${MIN_TRADES_PER_SIDE} buys and ${MIN_TRADES_PER_SIDE} sells with a midpoint; otherwise "insufficient trades"`, () => {
    const trades = [...Array.from({ length: 6 }, () => mt("buy", 0.002, 2000)), ...Array.from({ length: 4 }, () => mt("sell", 0.002, 2000)), mt("sell", null, 2000)];
    const b = bucketCost("1k-5k", trades);
    expect(b).toMatchObject({ n_sells: 5, matched_sells: 4, status: "insufficient_trades", spread: null, cost: null });
    // The per-side figures are still shown.
    expect(b.e_sell).toBeCloseTo(0.002, 12);
    expect(bucketCost("all", [])).toMatchObject({ vwap_buy: null, e_buy: null, status: "insufficient_trades" });
  });

  it("a negative spread is reported as measured, and the cost counts as 0", () => {
    const b = bucketCost("all", [...Array.from({ length: 5 }, () => mt("buy", -0.004, 500)), ...Array.from({ length: 5 }, () => mt("sell", 0.001, 500))]);
    expect(b.spread).toBeCloseTo(-0.0015, 12);
    expect(b.negative_spread).toBe(true);
    expect(b.cost).toBe(0);
  });
});

describe("windowCost", () => {
  /** Alternating buys and sells every 10 s around a midpoint `mid(at)`, each `half` away from it. */
  const alternating = (n: number, mid: (at: number) => number, half: number, base: number) =>
    Array.from({ length: n }, (_, i) => {
      const at = i * 10;
      const side = i % 2 === 0 ? "buy" : "sell";
      return t(side, mid(at) * (side === "buy" ? 1 + half : 1 - half), base, { at });
    });

  it("a flat market with buys 0.1 % above and sells 0.1 % below the mid: spread 0.2 %, cost 0.1 %", () => {
    // 12 trades of 20 × ~$100 (~$2,000: the $1k–5k bucket). The first buy and the first sell have no midpoint yet.
    const w = windowCost([...alternating(12, () => 100, 0.001, 20), t("sell", 10, 20, { at: 115, anomalous: true })]);
    expect(w).toMatchObject({ trades: 13, anomalous: 1, used: 12 });
    expect(w.max_trade_usd).toBeCloseTo(100.1 * 20, 9);
    const b = w.buckets["1k-5k"];
    expect(b).toMatchObject({ n_buys: 6, n_sells: 6, matched_buys: 5, matched_sells: 5, status: "ok" });
    expect(b.spread).toBeCloseTo(0.002, 12);
    expect(b.cost).toBeCloseTo(0.001, 12);
    expect(w.buckets["0-1k"]).toMatchObject({ n_buys: 0, status: "insufficient_trades" });
    expect(w.all.spread).toBeCloseTo(0.002, 12);
  });

  it("a steady drift biases each side in opposite directions; their mean stays close to the true spread", () => {
    // Mid rises 0.01 $/s (≈ 0.6 % per minute of drift is far above what a 0.2 % spread can hide).
    const w = windowCost(alternating(40, (at) => 100 + 0.01 * at, 0.001, 20));
    const b = w.buckets["1k-5k"];
    expect(Math.abs(b.e_buy! - 0.002)).toBeGreaterThan(5e-4);
    expect(Math.abs(b.e_sell! - 0.002)).toBeGreaterThan(5e-4);
    // Residual bias ≈ 1e-4 against a per-side error > 5e-4.
    expect(Math.abs(b.spread! - 0.002)).toBeLessThan(2e-4);
  });

  it("splits by size bucket and leaves out anomalous and unreadable trades", () => {
    const small = alternating(12, () => 100, 0.002, 1); // ~$100: $0–1k, spread 0.4 %
    const big = alternating(12, () => 100, 0.001, 100).map((x) => ({ ...x, at: x.at + 1 })); // ~$10,000: $5k–25k
    const w = windowCost([...small, ...big, t("buy", -1, 1, { at: 3 }), t("buy", 100, 0, { at: 4 })]);
    expect(w.used).toBe(24);
    expect(w.buckets["0-1k"].status).toBe("ok");
    expect(w.buckets["5k-25k"].status).toBe("ok");
    expect(w.buckets["1k-5k"]).toMatchObject({ n_buys: 0, n_sells: 0, status: "insufficient_trades" });
    // Mixed sizes share the midpoint of every trade before them, so a bucket's spread is measured against all flow.
    expect(w.all.n_buys + w.all.n_sells).toBe(24);
  });
});

describe("summarizeCosts", () => {
  it("median and quartiles of the spread over weekends with enough trades (type 7), by hand", () => {
    const ok = (spread: number): BucketCost => ({ ...bucketCost("1k-5k", []), n_buys: 5, n_sells: 6, spread, cost: Math.max(0, spread / 2), status: "ok" });
    const s = summarizeCosts("1k-5k", [ok(0.01), ok(0.03), ok(-0.01), ok(0.02), bucketCost("1k-5k", []), null]);
    // Sorted: −0.01, 0.01, 0.02, 0.03. Median = 0.015; P25: h = 0.75 → −0.01 + 0.75 × 0.02 = 0.005; P75: h = 2.25 → 0.0225.
    expect(s.n).toBe(4);
    expect(s.insufficient).toBe(1);
    expect(s.negative).toBe(1);
    expect(s.median_spread).toBeCloseTo(0.015, 12);
    expect(s.p25_spread).toBeCloseTo(0.005, 12);
    expect(s.p75_spread).toBeCloseTo(0.0225, 12);
    expect(s.median_cost).toBeCloseTo(0.0075, 12);
    expect(s.trades).toBe(44);
  });

  it("no weekend with enough trades: no figures", () => {
    expect(summarizeCosts("25k+", [bucketCost("25k+", [])])).toMatchObject({ n: 0, insufficient: 1, median_spread: null, median_cost: null });
  });
});

describe("netResult and executableMove", () => {
  it("buying the weekend and selling the Monday open, by hand", () => {
    // r = +10 %, entry cost 1 %, exit cost 2 %: 1.10 × 0.98 / 1.01 − 1 = 1.078 / 1.01 − 1 = +6.7327 %.
    expect(netResult(0.1, "buy_weekend", 0.01, 0.02)).toBeCloseTo(1.078 / 1.01 - 1, 12);
    // Selling the weekend and buying the same units back at the open (standard USD P&L): 0.99 − 1.10 × 1.02 = 0.99 − 1.122 = −13.2 % of size.
    expect(netResult(0.1, "sell_weekend", 0.01, 0.02)).toBeCloseTo(-0.132, 12);
    // No cost: the gross result (and its mirror for the sell side).
    expect(netResult(0.1, "buy_weekend", 0, 0)).toBeCloseTo(0.1, 12);
    expect(netResult(0.1, "sell_weekend", 0, 0)).toBeCloseTo(-0.1, 12);
  });

  it("unknown inputs give null, never a made-up number", () => {
    expect(netResult(null, "buy_weekend", 0.01, 0.01)).toBeNull();
    expect(netResult(0.1, "buy_weekend", null, 0.01)).toBeNull();
    expect(netResult(0.1, "buy_weekend", 0.01, null)).toBeNull();
    expect(netResult(-1, "buy_weekend", 0.01, 0.01)).toBeNull();
    expect(netResult(0.1, "buy_weekend", -0.01, 0.01)).toBeNull();
  });

  it("executable weekend move: (1 + m)(1 ± c) − 1", () => {
    // m = −3 %, cost 0.5 %: buying pays 0.97 × 1.005 − 1 = −2.515 %; selling gets 0.97 × 0.995 − 1 = −3.485 %.
    expect(executableMove(-0.03, "buy_weekend", 0.005)).toBeCloseTo(-0.02515, 12);
    expect(executableMove(-0.03, "sell_weekend", 0.005)).toBeCloseTo(-0.03485, 12);
    expect(executableMove(-0.03, "buy_weekend", null)).toBeNull();
  });
});

describe("costTrades (address-free reduction of a trades/range body)", () => {
  const trade = (a: Record<string, unknown>) => ({
    id: TX,
    type: "trade",
    attributes: { block_number: 1, tx_hash: TX, tx_from_address: SIGNER, block_timestamp: "2026-11-23T00:00:00Z", is_anomalous: false, ...a },
  });

  it("side from the token flow, price and amount of the stock token, no signer or transaction", () => {
    const body = {
      data: [
        // USDC → TSLAx: buy. kind says "sell" on purpose: the flow decides.
        trade({ kind: "sell", from_token_address: USDC, to_token_address: BASE, from_token_amount: "2000", to_token_amount: "5", price_from_in_usd: "1", price_to_in_usd: "400", volume_in_usd: "2000" }),
        // TSLAx → USDC: sell.
        trade({ kind: "sell", from_token_address: BASE, to_token_address: USDC, from_token_amount: "1", to_token_amount: "398", price_from_in_usd: "398", price_to_in_usd: "1", volume_in_usd: "398", is_anomalous: true }),
        // Another token, and a trade without a price: not readable.
        trade({ kind: "buy", from_token_address: USDC, to_token_address: MINTS.SPYx, to_token_amount: "1", price_to_in_usd: "700", volume_in_usd: "700" }),
        trade({ kind: "buy", from_token_address: USDC, to_token_address: BASE, to_token_amount: "1", volume_in_usd: "400" }),
      ],
    };
    const out = costTrades(body, BASE);
    expect(out.unparsed).toBe(2);
    expect(out.trades).toEqual([
      { at: Date.parse("2026-11-23T00:00:00Z") / 1000, side: "buy", price: 400, base: 5, usd: 2000, anomalous: false },
      { at: Date.parse("2026-11-23T00:00:00Z") / 1000, side: "sell", price: 398, base: 1, usd: 398, anomalous: true },
    ]);
    const text = JSON.stringify(out);
    expect(text).not.toContain(SIGNER);
    expect(text).not.toContain(TX);
  });

  it("rejects an error payload", () => {
    expect(() => costTrades({ status: { error_code: 429 } }, BASE)).toThrow(TypeError);
  });
});

describe("trade windows and trades.json records", () => {
  it("weekend window = Sunday 19:00 ET ± 1 h; Monday window = the first 30 min after the open (EST and EDT)", () => {
    const nov = weekendFor("2026-11-21"); // EST: Sunday 19:00 ET = Monday 00:00Z; open 14:30Z
    expect(costWindowRange(nov, "weekend")).toEqual({ from: new Date("2026-11-22T23:00:00Z"), to: new Date("2026-11-23T01:00:00Z") });
    expect(costWindowRange(nov, "monday_open")).toEqual({ from: new Date("2026-11-23T14:30:00Z"), to: new Date("2026-11-23T15:00:00Z") });
    const jul = weekendFor("2025-07-12"); // EDT: Sunday 19:00 ET = 23:00Z; open 13:30Z
    expect(costWindowRange(jul, "weekend")).toEqual({ from: new Date("2025-07-13T22:00:00Z"), to: new Date("2025-07-14T00:00:00Z") });
    expect(costWindowRange(jul, "monday_open").from).toEqual(new Date("2025-07-14T13:30:00Z"));
  });

  it("requests minute-precision UTC ranges, 300 per page, anomalous included; the cursor only when paging", () => {
    const range = costWindowRange(weekendFor("2026-11-21"), "weekend");
    expect(utcMinute(range.from)).toBe("2026-11-22T23:00");
    const req = tradesRequest(syntheticAddress(8), range);
    expect(req).toEqual({
      endpoint: `/onchain/networks/solana/pools/${syntheticAddress(8)}/trades/range`,
      params: { from: "2026-11-22T23:00", to: "2026-11-23T01:00", per_page: 300, include_anomalous: true },
    });
    expect(tradesRequest(syntheticAddress(8), range, "abc").params.cursor).toBe("abc");
    expect(MAX_TRADE_PAGES).toBeGreaterThanOrEqual(5);
  });

  const page = (n: number, i = 0): TradePageReceipt => ({
    endpoint: "/onchain/networks/solana/pools/X/trades/range",
    params: { from: "2026-11-22T23:00", to: "2026-11-23T01:00", per_page: 300, include_anomalous: true },
    page: i,
    cursor_sha256: i === 0 ? null : "b".repeat(64),
    fetched_at: "2026-12-04T10:00:00.000Z",
    status: 200,
    sha256: "a".repeat(64),
    bytes: 1234,
    trades: n,
  });

  it("a record built from its trades passes the consistency check, and a tampered one does not", () => {
    const range = costWindowRange(weekendFor("2026-11-21"), "weekend");
    // Alternating buys at 101 and sells at 99 every 10 s from the window start: mid 100, spread 2 %.
    const t0 = range.from.getTime() / 1000;
    const trades = [
      ...Array.from({ length: 12 }, (_, i) => t(i % 2 === 0 ? "buy" : "sell", i % 2 === 0 ? 101 : 99, 20, { at: t0 + i * 10 })),
      t("sell", 1, 1, { at: t0 + 5, anomalous: true }),
    ];
    const rec = costWindowRecord("weekend", range, [page(10), page(4, 1)], trades, 1, true);
    expect(rec).toMatchObject({ kind: "weekend", trades: 14, used: 12, anomalous: 1, unparsed: 1, complete: true });
    expect(rec.first).toBe(range.from.toISOString());
    expect(rec.buckets["1k-5k"].spread).toBeCloseTo(0.02, 12);
    expect(checkCostWindow("w", rec)).toEqual([]);

    const tampered = structuredClone(rec);
    tampered.buckets["1k-5k"].spread = 0.001;
    expect(checkCostWindow("w", tampered).join()).toMatch(/does not follow from the per-side means/);
    const short = structuredClone(rec);
    short.buckets["1k-5k"].matched_sells = 3;
    expect(checkCostWindow("w", short).join()).toMatch(/status ok does not follow/);
    const lost = structuredClone(rec);
    lost.buckets["1k-5k"].n_buys = 1;
    expect(checkCostWindow("w", lost).join()).toMatch(/more matched trades than trades/);
    const raw = structuredClone(rec);
    raw.pages[1].params.cursor = "abc";
    expect(checkCostWindow("w", raw).join()).toMatch(/raw cursor/);
    const missing = structuredClone(rec);
    missing.pages[0].trades = 1;
    expect(checkCostWindow("w", missing).join()).toMatch(/pages list/);
  });

  it("reads the pool fee whether the API sends a string, a number or null", () => {
    const body = (fee: unknown) => ({ data: { attributes: { name: "TSLAx / USDC", pool_fee_percentage: fee }, relationships: { dex: { data: { id: "orca" } } } } });
    expect(poolFeeOf(body("0.04"))).toMatchObject({ pool_fee_percentage: 0.04, name: "TSLAx / USDC", dex: "orca" });
    expect(poolFeeOf(body(0.25)).pool_fee_percentage).toBe(0.25);
    expect(poolFeeOf(body(null)).pool_fee_percentage).toBeNull();
    expect(poolFeeOf(null)).toMatchObject({ pool_fee_percentage: null, name: null, dex: null });
  });
});
