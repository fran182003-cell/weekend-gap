import { describe, expect, it } from "vitest";

import type { ApiReceipt, Verification } from "@/lib/api/types";
import { exclusionLabel, exclusionRows, receiptsFor, verificationReceiptIds } from "@/lib/ui/verify";

const receipt = (id: string): ApiReceipt => ({
  id,
  source: "coingecko",
  endpoint: `/onchain/networks/solana/pools/${id}/ohlcv/minute`,
  params: { aggregate: 5 },
  fetched_at: "2026-12-03T16:45:28.460Z",
  sha256: "a".repeat(64),
  bytes: 10,
  status: 200,
  origin: "snapshot",
});

const v: Verification = {
  id: "NVDAx.2026-11-21.sun19.g",
  label: "Monday gap g",
  value: 0.2,
  unit: "fraction",
  formula: "g = O_mon / C_fri − 1",
  calculation: "g = 240 / 200.00 − 1 = +20.00 %",
  inputs: [
    { name: "O_mon", value: 240, receipt_ids: ["p0", "p1"] },
    { name: "C_fri", value: 200, receipt_ids: ["p0"] },
  ],
  sample: null,
  receipt_ids: ["p0"],
  sources: [],
  notes: [],
};

describe("verification receipts (V1)", () => {
  it("collects the ids of the figure and its inputs once, in first-seen order", () => {
    expect(verificationReceiptIds(v)).toEqual(["p0", "p1"]);
  });

  it("picks only the referenced receipts and skips unknown ids", () => {
    const all = [receipt("x"), receipt("p1"), receipt("p0")];
    expect(receiptsFor(v, all).map((r) => r.id)).toEqual(["p0", "p1"]);
    expect(receiptsFor(v, [receipt("x")])).toEqual([]);
  });
});

describe("exclusion labels", () => {
  it("labels known reasons and keeps unknown ids", () => {
    expect(exclusionLabel("stale_c_fri")).toBe("no trade within 10 min of the Friday close");
    expect(exclusionLabel("something_else")).toBe("something_else");
  });

  it("orders reasons by count and drops zeros", () => {
    expect(exclusionRows({ stale_p_obs: 4, stale_c_fri: 8, stale_o_mon: 3, no_trades: 0 }).map((r) => [r.reason, r.count])).toEqual([
      ["stale_c_fri", 8],
      ["stale_p_obs", 4],
      ["stale_o_mon", 3],
    ]);
  });
});
