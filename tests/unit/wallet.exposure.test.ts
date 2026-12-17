// Exposure panel view model (A11): risk in USD, portfolio history, flag badges and labels. Numbers computed by hand.
import { describe, expect, it } from "vitest";

import type { Receipt } from "@/lib/cg/receipt";
import { WALLET_AUTHORITY } from "./solana-helpers";
import type { WalletHoldings } from "@/lib/solana/holdings";
import type { MintFlags } from "@/lib/solana/mint";
import {
  checkLabel,
  exposureFromHoldings,
  extremeWeekendsFor,
  formatUsd,
  formatWeekend,
  isRpcWithRecordedPrices,
  mintFlagChips,
  portfolioGapHistory,
  positionGapRisk,
  type GapRiskStats,
  type TickerRisk,
} from "@/lib/wallet/exposure";
import { riskVerification, valueVerification } from "@/lib/wallet/verify";

const stats: GapRiskStats = {
  n: 40,
  nExcluded: 2,
  excludedByReason: { stale_c_fri: 2 },
  nFallbackPool: 1,
  setAside: 0,
  smallSample: false,
  p5: -0.025, p50: 0.004, min: { value: -0.07, weekendId: "2026-05-30" } };

function tickerRisk(ticker: string, series: [string, number][], setAside: TickerRisk["setAside"] = []): TickerRisk {
  return { ticker, underlying: ticker.replace(/x$/, ""), name: ticker, all: stats, withoutExtreme: null, setAside, series, source: null };
}

describe("positionGapRisk", () => {
  it("is V·P5(g), V·min(g) and V·P50(g)", () => {
    const r = positionGapRisk(10_000, stats)!;
    expect(r.p5Usd).toBeCloseTo(-250, 10);
    expect(r.minUsd).toBeCloseTo(-700, 10);
    expect(r.minWeekendId).toBe("2026-05-30");
    expect(r.p50Usd).toBeCloseTo(40, 10);
    expect(r.stats.n).toBe(40);
  });

  it("is null without a value or without statistics", () => {
    expect(positionGapRisk(null, stats)).toBeNull();
    expect(positionGapRisk(1000, null)).toBeNull();
    expect(positionGapRisk(Number.NaN, stats)).toBeNull();
  });
});

describe("portfolioGapHistory", () => {
  // A: $1,000, B: $3,000. Weekends w1..w4; B has no measurement on w3.
  const risk = {
    Ax: tickerRisk("Ax", [
      ["2026-01-03", -0.1],
      ["2026-01-10", 0.02],
      ["2026-01-17", 0.5],
      ["2026-01-24", -0.01],
    ]),
    Bx: tickerRisk(
      "Bx",
      [
        ["2026-01-03", 0.01],
        ["2026-01-10", -0.02],
        ["2026-01-24", -0.03],
      ],
      [{ weekendId: "2026-01-24", label: "event", g: -0.03 }],
    ),
  };
  const positions = [
    { ticker: "Ax", valueUsd: 1000 },
    { ticker: "Bx", valueUsd: 3000 },
  ];

  it("sums value × g on the weekends where every ticker is usable", () => {
    // w1: −100 + 30 = −70; w2: 20 − 60 = −40; w4: −10 − 90 = −100. Sorted: −100, −70, −40.
    const h = portfolioGapHistory(positions, risk)!;
    expect(h.n).toBe(3);
    expect(h.worst).toEqual({ usd: -100, weekendId: "2026-01-24" });
    // Type 7: P50 = −70; P5: h = 2·0.05 = 0.1 → −100 + 0.1·30 = −97.
    expect(h.p50Usd).toBeCloseTo(-70, 10);
    expect(h.p5Usd).toBeCloseTo(-97, 10);
    expect(h.valueUsd).toBe(4000);
    expect(h.tickers).toEqual(["Ax", "Bx"]);
    expect(h.excludedTickers).toEqual([]);
    expect(h.smallSample).toBe(true);
  });

  it("can skip the extreme-event weekends of the held tickers", () => {
    const skip = extremeWeekendsFor(["Ax", "Bx"], risk);
    expect([...skip]).toEqual(["2026-01-24"]);
    const h = portfolioGapHistory(positions, risk, { skipWeekends: skip })!;
    expect(h.n).toBe(2);
    expect(h.worst).toEqual({ usd: -70, weekendId: "2026-01-03" });
  });

  it("leaves out positions without a value or without history", () => {
    const h = portfolioGapHistory([...positions, { ticker: "Cx", valueUsd: 500 }, { ticker: "Ax", valueUsd: null }], risk)!;
    expect(h.excludedTickers).toEqual(["Cx", "Ax"]);
    expect(h.n).toBe(3);
    expect(portfolioGapHistory([{ ticker: "Cx", valueUsd: 1 }], risk)).toBeNull();
  });
});

function flags(over: Partial<MintFlags["risk"]> = {}, multiplier: { m: number; nm: number; pending: boolean } | null = null): MintFlags {
  return {
    mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
    tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    isToken2022: true,
    decimals: 8,
    supplyRaw: "1",
    mintAuthority: null,
    freezeAuthority: null,
    permanentDelegate: null,
    pausable: null,
    scaledUiAmount: multiplier
      ? {
          authority: null,
          multiplierRaw: String(multiplier.m),
          newMultiplierRaw: String(multiplier.nm),
          multiplier: multiplier.m,
          newMultiplier: multiplier.nm,
          newMultiplierEffectiveTimestamp: 1_800_000_000,
          newMultiplierEffectiveAt: "2027-01-15T08:00:00.000Z",
          effectiveMultiplier: multiplier.m,
          effectiveField: "multiplier",
          pendingChange: multiplier.pending,
        }
      : null,
    defaultAccountState: null,
    transferHook: null,
    metadata: null,
    extensions: [],
    risk: {
      paused: false,
      canPause: false,
      canFreeze: false,
      canSeize: false,
      newAccountsFrozen: false,
      hasTransferHook: false,
      multiplierChangePending: false,
      ...over,
    },
    asOf: "2026-12-03T00:00:00.000Z",
  };
}

describe("mintFlagChips", () => {
  it("marks permanent delegate red and pausable / freeze / multiplier amber", () => {
    const chips = mintFlagChips(flags({ canPause: true, canFreeze: true, canSeize: true }, { m: 1.0075, nm: 1.0075, pending: false }));
    expect(chips.map((c) => [c.id, c.tone])).toEqual([
      ["pausable", "warn"],
      ["permanent_delegate", "danger"],
      ["freeze", "warn"],
      ["multiplier", "warn"],
    ]);
    expect(chips.find((c) => c.id === "multiplier")!.label).toBe("Multiplier ×1.0075");
  });

  it("a paused mint is red, a multiplier of 1 is neutral, a scheduled change is amber", () => {
    expect(mintFlagChips(flags({ paused: true, canPause: true }))[0]).toMatchObject({ id: "paused", tone: "danger" });
    expect(mintFlagChips(flags({}, { m: 1, nm: 1, pending: false }))).toEqual([expect.objectContaining({ id: "multiplier", tone: "muted" })]);
    const pending = mintFlagChips(flags({ multiplierChangePending: true }, { m: 1, nm: 1.01, pending: true }));
    expect(pending[0]).toMatchObject({ id: "multiplier", tone: "warn", label: "Multiplier ×1 → ×1.01" });
  });

  it("no controls → no chips", () => {
    expect(mintFlagChips(flags())).toEqual([]);
  });
});

describe("exposureFromHoldings", () => {
  const r = (source: Receipt["source"], endpoint: string): Receipt => ({
    source,
    endpoint,
    params: {},
    fetched_at: "2026-12-03T12:00:00.000Z",
    sha256: "a".repeat(64),
    bytes: 1,
    status: 200,
    origin: "live",
  });

  it("splits receipts: mint account (Solana RPC) vs balances and prices (CoinGecko)", () => {
    const balances = r("coingecko", "/onchain/wallets/{address}/balances");
    const accounts = r("solana-rpc", "getTokenAccountsByOwner");
    const mint = r("solana-rpc", "getAccountInfo");
    const summary = { status: "ok" as const, origin: "live" as const, fallback: null, fetchedAt: "2026-12-03T12:00:00.000Z", calls: 1, failed: 0 };
    const h = {
      address: WALLET_AUTHORITY,
      asOf: "2026-12-03T12:00:00.000Z",
      valuation: "amount_raw / 10^decimals × GeckoTerminal price (never uiAmount × price)",
      positions: [
        {
          ticker: "TSLAx",
          underlying: "TSLA",
          mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
          name: "Tesla xStock",
          decimals: 8,
          amountRaw: "200000000",
          amount: 2,
          amountSource: "coingecko",
          check: "match",
          amountDiff: null,
          uiAmount: 2,
          uiAmountSource: "rpc",
          multiplier: 1,
          priceUsd: 400,
          price: { source: "coingecko_wallet_balances", origin: "live", fetchedAt: "2026-12-03T12:00:00.000Z" },
          valueUsd: 800,
          coingecko: { balanceRaw: "200000000", valueUsd: 800 },
          rpc: { amountRaw: "200000000", accounts: 1, frozenAccounts: 0, slot: 1 },
          flags: null,
          warnings: ["flags_unavailable"],
          receipts: [balances, accounts, mint],
        },
      ],
      totalValueUsd: 800,
      unknown: [],
      available: true,
      sources: {
        coingecko: { ...summary, pages: 1, totalHoldings: 1, truncated: false, lastUpdatedAt: null },
        rpc: { ...summary, slot: 1 },
        mints: summary,
        prices: summary,
      },
      addressInfo: null,
      issues: [],
      receipts: [balances, accounts, mint],
    } satisfies WalletHoldings;
    const v = exposureFromHoldings(h);
    expect(v.source).toBe("wallet");
    expect(v.positions[0].flagReceipts).toEqual([mint]);
    expect(v.positions[0].valueReceipts).toEqual([balances, accounts]);
    expect(v.positions[0].priceSource).toBe("CoinGecko wallet balances (price_usd)");
    expect(v.positions[0].check).toBe("match");
    expect(v.balances).toEqual({ origin: "live", fetchedAt: "2026-12-03T12:00:00.000Z" });
    expect(v.prices).toEqual({ origin: "live", fetchedAt: "2026-12-03T12:00:00.000Z" });
    expect(v.positions[0].priceRecordedAt).toBeNull();
    expect(isRpcWithRecordedPrices(v)).toBe(false);
  });
});

describe("formatting", () => {
  it("formats USD with a real minus sign", () => {
    expect(formatUsd(-314.16)).toBe("−$314");
    expect(formatUsd(68.194, { signed: true })).toBe("+$68.19");
    expect(formatUsd(30509.68)).toBe("$30,510");
    expect(formatUsd(-0.001)).toBe("$0.00");
  });

  it("formats a weekend id", () => {
    expect(formatWeekend("2026-11-21")).toBe("Nov 21, 2026");
  });
});

describe("verifications (V1)", () => {
  const position = {
    ticker: "NVDAx",
    underlying: "NVDA",
    name: "NVIDIA xStock",
    mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    amount: 40,
    uiAmount: 40.112,
    multiplier: 1.0028,
    priceUsd: 150,
    priceSource: "recorded pool price",
    priceRecordedAt: "2026-12-03T10:00:00.000Z",
    valueUsd: 6000,
    amountSource: "example" as const,
    check: "not_applicable" as const,
    warnings: [],
    flags: null,
    valueReceipts: [],
    flagReceipts: [],
  };

  it("position value: amount × price with its inputs", () => {
    const v = valueVerification(position);
    expect(v.calculation).toBe("value = 40 × $150 = $6,000.00");
    expect(v.inputs.map((i) => i.name)).toEqual(["amount", "price"]);
    expect(v.notes[0]).toContain("×1.0028");
  });

  it("risk: V × P5(g) with the sample", () => {
    const r = positionGapRisk(6000, stats)!;
    const v = riskVerification(position, r, tickerRisk("NVDAx", []), "p5");
    expect(v.calculation).toBe("$6,000.00 × −2.50% = −$150.00");
    expect(v.value).toBeCloseTo(-150, 10);
    expect(v.sample).toMatchObject({ n: 40, excluded: 2, fallback_pool: 1 });
    expect(riskVerification(position, r, tickerRisk("NVDAx", []), "min").calculation).toBe("$6,000.00 × −7.00% = −$420.00");
  });
});

describe("RPC check label (B9 #4)", () => {
  // The NVDAx/USDC pool, 2026-12-07: CoinGecko 14,345.59796071 updated 19:12:02Z, the RPC 14,354.07674272 read at 19:13Z.
  const diff = {
    relative: 0.000591,
    coingeckoRaw: "1434559796071",
    rpcRaw: "1435407674272",
    coingeckoAmount: 14345.59796071,
    rpcAmount: 14354.07674272,
    coingeckoAt: "2026-12-07T19:12:02Z",
    rpcAt: "2026-12-07T19:13:04.000Z",
    rpcSlot: 478700826,
  };

  it("moved: says it moved between reads, with both amounts, both times and the difference; muted, not a warning", () => {
    const l = checkLabel({ check: "moved", amountDiff: diff });
    expect(l.text).toBe("moved between reads, Δ 0.06 %");
    expect(l.tone).toBe("muted");
    expect(l.explain).toContain("CoinGecko 14,345.597961 (updated 19:12:02Z)");
    expect(l.explain).toContain("Solana RPC 14,354.076743 (read 19:13:04Z)");
    expect(l.explain).toContain("difference 0.06 %");
    expect(l.explain).toContain("Valued with the RPC amount");
    expect(l.text.toLowerCase()).not.toContain("mismatch");
  });

  it("mismatch: still a warning, with the difference and the reason it is not a timing effect", () => {
    const l = checkLabel({ check: "mismatch", amountDiff: { ...diff, relative: 0.25 } });
    expect(l.tone).toBe("warn");
    expect(l.text).toBe("mismatch, Δ 25.00 %");
    expect(l.explain).toContain("More than 1 % apart");
  });

  it("other checks keep their plain label, and a tiny difference is not shown as 0.00 %", () => {
    expect(checkLabel({ check: "match", amountDiff: null })).toMatchObject({ text: "match", explain: null, tone: "ok" });
    expect(checkLabel({ check: "moved", amountDiff: { ...diff, relative: 0.0000001 } }).text).toBe("moved between reads, Δ <0.01 %");
  });

  it("a read on another day names the date", () => {
    const l = checkLabel({ check: "moved", amountDiff: { ...diff, coingeckoAt: "2026-12-06T23:59:00Z" } });
    expect(l.explain).toContain("updated Dec 6, 2026 23:59Z");
  });
});
