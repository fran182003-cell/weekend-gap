// Survivorship bounds (v3 #11). Every number worked out by hand.
import { describe, expect, it } from "vitest";

import { largestDropShift, quantileBand, rescuableWeekends, type DropOneRow } from "@/lib/gap/survivorship";

describe("rescuableWeekends", () => {
  it("counts excluded weekends on or after the creation day of the earliest pool not scanned", () => {
    const excluded = ["2025-06-28", "2025-07-19", "2025-08-09", "2026-01-03"];
    expect(rescuableWeekends(excluded, "2025-07-19T10:00:00Z")).toBe(3); // the creation day itself counts (upper bound)
    expect(rescuableWeekends(excluded, "2025-08-10T00:00:00Z")).toBe(1);
    expect(rescuableWeekends(excluded, "2027-01-01T00:00:00Z")).toBe(0);
    expect(rescuableWeekends(excluded, null)).toBe(0);
    expect(rescuableWeekends([], "2025-01-01")).toBe(0);
  });
});

describe("quantileBand (type 7, q = 0.05)", () => {
  const g = [-0.05, -0.01, 0, 0.01, 0.02];

  it("with nothing added the band collapses to the recorded P5", () => {
    // h = (5 − 1) × 0.05 = 0.2 → −0.05 + 0.2 × (−0.01 + 0.05) = −0.042
    const b = quantileBand([{ values: g, added: 0 }])!;
    expect(b.value).toBeCloseTo(-0.042, 12);
    expect(b.low).toBeCloseTo(-0.042, 12);
    expect(b.high).toBeCloseTo(-0.042, 12);
    expect([b.n, b.added]).toEqual([5, 0]);
  });

  it("two weekends added at the recorded minimum / maximum", () => {
    // Low: [−.05, −.05, −.05, −.01, 0, .01, .02], h = 6 × 0.05 = 0.3 → −0.05 (between two equal values).
    // High: [−.05, −.01, 0, .01, .02, .02, .02], h = 0.3 → −0.05 + 0.3 × 0.04 = −0.038.
    const b = quantileBand([{ values: g, added: 2 }])!;
    expect(b.value).toBeCloseTo(-0.042, 12);
    expect(b.low).toBeCloseTo(-0.05, 12);
    expect(b.high).toBeCloseTo(-0.038, 12);
    expect(b.added).toBe(2);
  });

  it("pools groups, each padded with its own minimum and maximum", () => {
    // Recorded: [−.04, .00] ∪ [−.02, .02] → sorted [−.04, −.02, 0, .02], h = 0.15 → −0.04 + 0.15 × 0.02 = −0.037.
    // Low (1 at −.04 for A): [−.04, −.04, −.02, 0, .02], h = 0.2 → −0.04.
    // High (1 at .00 for A): [−.04, −.02, 0, 0, .02], h = 0.2 → −0.04 + 0.2 × 0.02 = −0.036.
    const b = quantileBand([
      { values: [-0.04, 0], added: 1 },
      { values: [-0.02, 0.02], added: 0 },
    ])!;
    expect(b.value).toBeCloseTo(-0.037, 12);
    expect(b.low).toBeCloseTo(-0.04, 12);
    expect(b.high).toBeCloseTo(-0.036, 12);
    expect([b.n, b.added]).toEqual([4, 1]);
  });

  it("null without recorded values; a group without values adds nothing", () => {
    expect(quantileBand([])).toBeNull();
    expect(quantileBand([{ values: [], added: 3 }])).toBeNull();
    expect(quantileBand([{ values: [], added: 3 }, { values: [0.01], added: 0 }])).toMatchObject({ value: 0.01, added: 0 });
  });
});

describe("largestDropShift", () => {
  const row = (pool: string, nWithout: number, p5Without: number | null): DropOneRow => ({ ticker: "T", pool, createdAt: null, n: 60, nWithout, p5: -0.02, p5Without });

  it("keeps the largest |ΔP5| among drops that leave at least minN weekends", () => {
    const rows = [row("a", 50, -0.025), row("b", 10, -0.08), row("c", 40, -0.012), row("d", 0, null)];
    // a: 0.5 pp, b: excluded (n 10 < 20), c: 0.8 pp, d: no data → c.
    expect(largestDropShift(rows, 20)?.pool).toBe("c");
    expect(largestDropShift(rows, 5)?.pool).toBe("b");
    expect(largestDropShift(rows, 61)).toBeNull();
  });
});
