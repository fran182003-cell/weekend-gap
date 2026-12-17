// Exit now or hold (B4). Numbers worked out by hand.
import { describe, expect, it } from "vitest";

import { NO_TRADES_AT_SIZE, exitOrHold } from "@/lib/wallet/exit";
import type { ExitCostBucket, GapRiskStats, TickerRisk } from "@/lib/wallet/exposure";
import { exitCostVerification } from "@/lib/wallet/verify";

const stats: GapRiskStats = {
  n: 40, nExcluded: 0, excludedByReason: {}, nFallbackPool: 0, setAside: 0, smallSample: false,
  p5: -0.03, p50: 0.002, min: { value: -0.1, weekendId: "2026-03-07" },
};

function bucket(id: string, over: Partial<ExitCostBucket> = {}): ExitCostBucket {
  return { id, label: id, n: 0, insufficient: 20, negative: 0, median_spread: null, median_cost: null, trades: 0, verification: null, ...over };
}

function risk(buckets: ExitCostBucket[] | null): TickerRisk {
  return {
    ticker: "TSLAx", underlying: "TSLA", name: "Tesla xStock", all: stats, withoutExtreme: null, setAside: [], series: [], source: null,
    exitCost: buckets ? { windowLabel: "Sunday 18:00-20:00 ET", weekendsUsable: 70, weekendsRecorded: 60, buckets } : null,
  };
}

const buckets = [
  bucket("0-1k", { n: 28, insufficient: 32, median_spread: 0.0036, median_cost: 0.0018, trades: 900 }),
  bucket("1k-5k", { n: 3, insufficient: 57, median_spread: -0.0004, median_cost: 0, trades: 60 }),
  bucket("5k-25k"),
  bucket("25k+"),
];

describe("exitOrHold", () => {
  it("cost in dollars = V × median cost for the size bucket, next to V × P5 / P50 / min", () => {
    const r = exitOrHold({ ticker: "TSLAx", valueUsd: 800 }, risk(buckets))!;
    expect(r.exit.status).toBe("ok");
    expect(r.exit.bucket).toBe("0-1k");
    expect(r.exit.costUsd).toBeCloseTo(1.44, 10);
    expect(r.exit.n).toBe(28);
    expect(r.exit.smallSample).toBe(false);
    expect(r.hold!.p5Usd).toBeCloseTo(-24, 10);
    expect(r.hold!.p50Usd).toBeCloseTo(1.6, 10);
    expect(r.hold!.minUsd).toBeCloseTo(-80, 10);
  });

  it("median spread ≤ 0 is 'below resolution', not a 0.000 % figure; small n is labelled", () => {
    const r = exitOrHold({ ticker: "TSLAx", valueUsd: 2000 }, risk(buckets))!;
    expect(r.exit.status).toBe("below_resolution");
    expect(r.exit.smallSample).toBe(true);
    expect(r.exit.n).toBe(3);
  });

  it("a bucket without weekends with enough trades gives no number", () => {
    const r = exitOrHold({ ticker: "TSLAx", valueUsd: 9000 }, risk(buckets))!;
    expect(r.exit).toMatchObject({ status: "no_data", cost: null, costUsd: null, n: 0, bucket: "5k-25k" });
    expect(r.hold).not.toBeNull();
    expect(NO_TRADES_AT_SIZE).toBe("not enough weekend trades at this size");
  });

  it("a ticker without recorded trade windows: no exit figure, hold side intact; no value: nothing", () => {
    const r = exitOrHold({ ticker: "TSLAx", valueUsd: 800 }, risk(null))!;
    expect(r.exit.status).toBe("no_data");
    expect(r.exit.costUsd).toBeNull();
    expect(exitOrHold({ ticker: "TSLAx", valueUsd: null }, risk(buckets))).toBeNull();
    expect(exitOrHold({ ticker: "TSLAx", valueUsd: 800 }, undefined)).toBeNull();
  });

  it("verification shows the exact product and the disclaimer", () => {
    const pos = { valueUsd: 800 } as Parameters<typeof exitCostVerification>[0];
    const r = exitOrHold({ ticker: "TSLAx", valueUsd: 800 }, risk(buckets))!;
    const v = exitCostVerification({ ...pos, ticker: "TSLAx" }, r.exit, risk(buckets));
    expect(v.calculation).toBe("$800.00 × 0.180% = $1.44");
    expect(v.notes.join(" ")).toContain("not a recommendation");
  });
});
