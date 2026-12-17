// Position sizing against a loss limit (correction 2). Numbers worked out by hand.
import { describe, expect, it } from "vitest";

import { netResult } from "@/lib/gap/cost";
import type { ExitCostStats, ExposurePosition, GapRiskStats, TickerRisk } from "@/lib/wallet/exposure";
import { capWithCost, defaultLossLimit, floorUnits, parseLossLimit, positionSizing, roundTripLossPerDollar, sizingCostTiers } from "@/lib/wallet/sizing";
import { sizingVerification } from "@/lib/wallet/verify";

const stats: GapRiskStats = {
  n: 40,
  nExcluded: 2,
  excludedByReason: { stale_c_fri: 2 },
  nFallbackPool: 1,
  setAside: 0,
  smallSample: false,
  p5: -0.025,
  p50: 0.004,
  min: { value: -0.08, weekendId: "2025-04-05" },
};

const position = { ticker: "NVDAx", amount: 40, priceUsd: 150 };

describe("positionSizing", () => {
  it("N = X / (price × |g|) at P5 and at the worst weekend, compared with the units held", () => {
    const s = positionSizing(position, stats, 300)!;
    expect(s).toMatchObject({ ticker: "NVDAx", maxLossUsd: 300, price: 150, held: 40, n: 40, smallSample: false });
    const [p5, worst] = s.lines;
    // P5: 300 / (150 × 0.025) = 80 units (≈ $12,000); 40 held → within. Held loss 40 × 150 × −2.5 % = −$150.
    expect(p5.basis).toBe("p5");
    expect(p5.maxUnits).toBeCloseTo(80, 10);
    expect(p5.maxValueUsd).toBeCloseTo(12_000, 8);
    expect(p5.status).toBe("within");
    expect(p5.unitsOver).toBe(0);
    expect(p5.heldLossUsd).toBeCloseTo(-150, 10);
    // Worst: 300 / (150 × 0.08) = 25 units (≈ $3,750); 40 held → 15 over (37.5 %).
    expect(worst.basis).toBe("worst");
    expect(worst.weekendId).toBe("2025-04-05");
    expect(worst.maxUnits).toBeCloseTo(25, 10);
    expect(worst.status).toBe("over");
    expect(worst.unitsOver).toBeCloseTo(15, 10);
    expect(worst.shareOver).toBeCloseTo(0.375, 10);
  });

  it("a basis without a recorded loss (g ≥ 0) sets no cap", () => {
    const s = positionSizing(position, { ...stats, p5: 0.001 }, 300)!;
    expect(s.lines[0]).toMatchObject({ status: "no_loss", maxUnits: null, maxValueUsd: null, unitsOver: 0, heldLossUsd: 0 });
  });

  it("null without a price, statistics or a valid limit", () => {
    expect(positionSizing({ ...position, priceUsd: null }, stats, 300)).toBeNull();
    expect(positionSizing(position, null, 300)).toBeNull();
    expect(positionSizing(position, stats, 0)).toBeNull();
    expect(positionSizing(position, stats, Number.NaN)).toBeNull();
  });
});

describe("input and display helpers", () => {
  it("parses dollar amounts and refuses the rest", () => {
    expect(parseLossLimit("500")).toBe(500);
    expect(parseLossLimit(" $1,500.50 ")).toBe(1500.5);
    for (const bad of ["", "0", "-5", "abc", "1e3", "5..0", "2000000000"]) expect(parseLossLimit(bad)).toBeNull();
  });

  it("default limit: about 1 % of the value, rounded down to one significant digit, within $10–$10,000", () => {
    expect(defaultLossLimit(33_000)).toBe(300);
    expect(defaultLossLimit(8_420)).toBe(80);
    expect(defaultLossLimit(50)).toBe(10);
    expect(defaultLossLimit(5e8)).toBe(10_000);
    expect(defaultLossLimit(0)).toBe(100);
  });

  it("floors units for display (never shows more than fits)", () => {
    expect(floorUnits(12.349)).toBe(12.34);
    expect(floorUnits(80)).toBe(80);
  });
});

describe("sizingVerification", () => {
  const p: ExposurePosition = {
    ticker: "NVDAx",
    underlying: "NVDA",
    name: "NVIDIA xStock",
    mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    amount: 40,
    uiAmount: 40,
    multiplier: 1,
    priceUsd: 150,
    priceSource: "GeckoTerminal price of the largest USDC/USDT pool (recorded)",
    priceRecordedAt: "2026-12-03T10:00:00.000Z",
    valueUsd: 6000,
    amountSource: "rpc",
    check: "rpc_only",
    warnings: [],
    flags: null,
    valueReceipts: [],
    flagReceipts: [],
  };
  const ticker: TickerRisk = { ticker: "NVDAx", underlying: "NVDA", name: "NVIDIA xStock", all: stats, withoutExtreme: null, setAside: [], series: [], source: null };

  it("shows the calculation, the sample, the historical label and the not-advice note", () => {
    const s = positionSizing(p, stats, 300)!;
    const v = sizingVerification(p, s, s.lines[1], ticker, stats);
    expect(v.id).toBe("wallet.NVDAx.sizing.worst");
    expect(v.unit).toBe("count");
    expect(v.value).toBeCloseTo(25, 10);
    expect(v.calculation).toBe("N = $300.00 / ($150 × 8.00%) = 25 units (≈ $3,750.00); cost not included: no measured weekend and Monday-open cost for $1k–5k trades");
    expect(v.inputs.map((i) => i.name)).toEqual(["X", "price", "min(g)", "held"]); // no cost inputs without cost data
    expect(v.sample).toMatchObject({ n: 40, excluded: 2 });
    expect(v.notes.join(" ")).toMatch(/Historical, not a prediction/);
    expect(v.notes.join(" ")).toMatch(/not a recommendation/);
    expect(v.notes.join(" ")).toMatch(/Price recorded on 2026-12-03/);
  });

  it("explains a basis without a cap", () => {
    const s = positionSizing(p, { ...stats, p5: 0.001 }, 300)!;
    expect(sizingVerification(p, s, s.lines[0], ticker, stats).calculation).toMatch(/no recorded loss at this level/);
  });
});

describe("positionSizing after the round-trip cost of the size tier (v3 #11)", () => {
  // Made-up medians, worked out by hand. Entry = weekend window, exit = Monday-open window.
  const costs: ExitCostStats = {
    windowLabel: "Sunday 18:00-20:00 ET",
    weekendsUsable: 70,
    weekendsRecorded: 60,
    buckets: [
      { id: "0-1k", label: "$0–1k", n: 30, insufficient: 0, negative: 0, median_spread: 0.008, median_cost: 0.004, trades: 900, verification: null },
      { id: "1k-5k", label: "$1k–5k", n: 20, insufficient: 5, negative: 0, median_spread: 0.004, median_cost: 0.002, trades: 300, verification: null },
      { id: "5k-25k", label: "$5k–25k", n: 8, insufficient: 20, negative: 0, median_spread: 0.002, median_cost: 0.001, trades: 60, verification: null },
      { id: "25k+", label: "> $25k", n: 0, insufficient: 30, negative: 0, median_spread: null, median_cost: null, trades: 0, verification: null },
    ],
    mondayOpen: {
      windowLabel: "Monday 09:30–10:00 ET",
      buckets: [
        { id: "0-1k", label: "$0–1k", n: 25, median_cost: 0.003 },
        { id: "1k-5k", label: "$1k–5k", n: 18, median_cost: 0.0015 },
        { id: "5k-25k", label: "$5k–25k", n: 0, median_cost: null },
        { id: "25k+", label: "> $25k", n: 0, median_cost: null },
      ],
    },
  };

  it("loss per dollar of a round trip is c_e + c_x(1 + g) − g, i.e. −netResult(buy_weekend) × (1 + c_e)", () => {
    // 0.002 + 0.0015 × 0.92 + 0.08 = 0.08338
    expect(roundTripLossPerDollar(-0.08, 0.002, 0.0015)).toBeCloseTo(0.08338, 12);
    for (const [g, ce, cx] of [
      [-0.08, 0.002, 0.0015],
      [-0.025, 0.004, 0.003],
      [0.01, 0.001, 0.002],
    ]) {
      expect(roundTripLossPerDollar(g, ce, cx)).toBeCloseTo(-netResult(g, "buy_weekend", ce, cx)! * (1 + ce), 12);
    }
  });

  it("tiers: entry from the weekend window, exit from the Monday-open window, null when a window has n = 0", () => {
    const t = sizingCostTiers(costs);
    expect(t.map((x) => [x.id, x.entry, x.entryN, x.exit, x.exitN])).toEqual([
      ["0-1k", 0.004, 30, 0.003, 25],
      ["1k-5k", 0.002, 20, 0.0015, 18],
      ["5k-25k", 0.001, 8, null, 0],
      ["25k+", null, 0, null, 0],
    ]);
    expect(sizingCostTiers(null)).toEqual([]);
    // A median over fewer than 3 weekends is not used (MIN_COST_WEEKENDS).
    const thin = sizingCostTiers({ ...costs, buckets: costs.buckets.map((b) => (b.id === "0-1k" ? { ...b, n: 2 } : b)) });
    expect([thin[0].entry, thin[0].entryN, thin[0].exit]).toEqual([null, 0, 0.003]);
    // A snapshot without the Monday-open window: no exit leg, so no tier is usable.
    expect(sizingCostTiers({ ...costs, mondayOpen: null }).every((x) => x.exit === null)).toBe(true);
  });

  it("worst weekend (g = −8 %), X = $300, price $150: the $1k–5k tier is the consistent one", () => {
    const s = positionSizing(position, stats, 300, costs)!;
    const worst = s.lines[1];
    // Before costs: 300 / (150 × 0.08) = 25 units ($3,750).
    expect(worst.maxUnits).toBeCloseTo(25, 10);
    // $0–1k: L = 0.004 + 0.003 × 0.92 + 0.08 = 0.08676 → $3,457.81, not in $0–1k → rejected.
    // $1k–5k: L = 0.08338 → 300 / 0.08338 = $3,597.9851 (in $1k–5k) → 23.98657 units; cost = 3,597.9851 × 0.00338 = $12.1612.
    const c = worst.withCost!;
    expect(c.tier).toBe("1k-5k");
    expect(c.lossPerDollar).toBeCloseTo(0.08338, 12);
    expect(c.maxValueUsd).toBeCloseTo(3597.9851, 3);
    expect(c.maxUnits).toBeCloseTo(23.98657, 4);
    expect(c.costUsd).toBeCloseTo(12.1612, 3);
    // The loss at the cap is the limit: value × |g| + cost = 287.8388 + 12.1612 = 300.
    expect(c.maxValueUsd * 0.08 + c.costUsd).toBeCloseTo(300, 9);
    expect([c.entryCost, c.entryN, c.exitCost, c.exitN]).toEqual([0.002, 20, 0.0015, 18]);
    // Held 40 → judged after costs: 40 − 23.98657 = 16.01343 over (40.03 %).
    expect(worst.capBasis).toBe("with_cost");
    expect(worst.status).toBe("over");
    expect(worst.unitsOver).toBeCloseTo(16.01343, 4);
    expect(worst.shareOver).toBeCloseTo(0.400336, 5);
  });

  it("P5 (g = −2.5 %): the size that fits lands in $5k–25k, whose Monday-open cost was not measured: no figure after costs", () => {
    const s = positionSizing(position, stats, 300, costs)!;
    const p5 = s.lines[0];
    // $5k–25k has no exit leg; $1k–5k gives $10,540.18 and $0–1k gives $9,397.02: neither is in its own tier.
    expect(p5.withCost).toBeNull();
    expect(p5.costMissingTier).toBe("$5k–25k");
    expect(p5.capBasis).toBe("before_cost");
    expect(p5.maxUnits).toBeCloseTo(80, 10);
    expect(p5.status).toBe("within");
  });

  it("when two tiers are consistent the smaller size is kept (costs need not grow with size)", () => {
    const tiers = [
      { id: "0-1k" as const, label: "$0–1k", entry: 0.15, entryN: 5, exit: 0.1, exitN: 5 },
      { id: "1k-5k" as const, label: "$1k–5k", entry: 0.002, entryN: 20, exit: 0.0015, exitN: 18 },
    ];
    // $0–1k: L = 0.15 + 0.1 × 0.92 + 0.08 = 0.322 → $931.68 (in $0–1k); $1k–5k → $3,597.99. Kept: $931.68.
    const c = capWithCost(-0.08, 150, 300, tiers)!;
    expect(c.tier).toBe("0-1k");
    expect(c.maxValueUsd).toBeCloseTo(300 / 0.322, 9);
    expect(capWithCost(0.01, 150, 300, tiers)).toBeNull();
    expect(capWithCost(-0.08, 150, 300, [])).toBeNull();
  });

  it("without cost data the status is judged before costs, and Verify says the cost is not included", () => {
    const s = positionSizing(position, stats, 300)!;
    expect(s.lines[1]).toMatchObject({ withCost: null, capBasis: "before_cost", costMissingTier: "$1k–5k", status: "over" });
    expect(s.lines[1].unitsOver).toBeCloseTo(15, 10);
    const v = sizingVerification(position as never, s, s.lines[1], { source: null } as never, stats);
    expect(v.calculation).toMatch(/cost not included: no measured weekend and Monday-open cost for \$1k–5k trades$/);
    const withC = positionSizing(position, stats, 300, costs)!;
    const vc = sizingVerification(position as never, withC, withC.lines[1], { source: null } as never, stats);
    expect(vc.value).toBeCloseTo(23.98657, 4);
    expect(vc.calculation).toMatch(/after costs \(\$1k–5k trades, c_e = 0\.200% weekend n = 20, c_x = 0\.150% Monday open n = 18\)/);
    expect(vc.calculation).toMatch(/= 23\.9866 units \(≈ \$3,597\.99, of which \$12\.16 is the round-trip cost\)/);
    expect(vc.inputs.map((i) => i.name)).toEqual(["X", "price", "min(g)", "c_e", "c_x", "held"]);
  });
});
