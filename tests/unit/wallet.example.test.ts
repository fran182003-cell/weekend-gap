// Example portfolio (A11b) and per-ticker risk context (A11) on a recording (skipped until
// `npm run snapshot` has written one).
import { describe, expect, it } from "vitest";

import { openSnapshot } from "@/lib/data/snapshot";
import { priceFromTokenPools, tokenPoolsRequest } from "@/lib/solana/holdings";
import { WALLET_UNIVERSE } from "@/lib/solana/universe";
import { EXAMPLE_AMOUNTS, buildExamplePortfolio } from "@/lib/wallet/example";
import { portfolioGapHistory } from "@/lib/wallet/exposure";
import { buildRiskContext } from "@/lib/wallet/page-data";
import { RECORDING } from "./raw-data";

const snapshot = RECORDING ? openSnapshot(RECORDING) : null;

describe.skipIf(!snapshot)("example portfolio on the recorded snapshot", () => {
  it("holds the 7 universe tokens with made-up amounts and no address", async () => {
    const ex = await buildExamplePortfolio(snapshot!);
    expect(ex.source).toBe("example");
    expect(ex.address).toBeNull();
    expect(ex.positions.map((p) => p.ticker).sort()).toEqual(WALLET_UNIVERSE.map((t) => t.ticker).sort());
    for (const p of ex.positions) {
      expect(p.amount).toBe(EXAMPLE_AMOUNTS[p.ticker]);
      expect(p.amountSource).toBe("example");
      expect(p.check).toBe("not_applicable");
    }
  });

  it("values each position with the recorded pool price and shows the recorded mint flags", async () => {
    const ex = await buildExamplePortfolio(snapshot!);
    let total = 0;
    for (const p of ex.positions) {
      const recorded = snapshot!.lookup("coingecko", tokenPoolsRequest(p.mint).endpoint, tokenPoolsRequest(p.mint).params)!;
      const price = priceFromTokenPools(recorded.data, p.mint)!.priceUsd;
      expect(p.priceUsd).toBe(price);
      expect(p.valueUsd).toBeCloseTo(p.amount * price, 6);
      total += p.valueUsd!;
      expect(p.valueReceipts).toHaveLength(1);
      expect(p.valueReceipts[0]).toMatchObject({ source: "coingecko", origin: "snapshot", sha256: recorded.entry.sha256 });
      expect(p.flagReceipts).toHaveLength(1);
      expect(p.flagReceipts[0]).toMatchObject({ source: "solana-rpc", endpoint: "getAccountInfo", origin: "snapshot" });
      // xStocks mints: Token-2022, pausable, permanent delegate, freeze authority.
      expect(p.flags).not.toBeNull();
      expect(p.flags!.isToken2022).toBe(true);
      expect(p.flags!.risk).toMatchObject({ canPause: true, canSeize: true, canFreeze: true });
      expect(p.warnings).not.toContain("flags_unavailable");
      expect(p.warnings).not.toContain("no_price");
    }
    expect(ex.totalValueUsd).toBeCloseTo(total, 6);
    // Sorted by value, like /api/wallet.
    const values = ex.positions.map((p) => p.valueUsd!);
    expect([...values].sort((a, b) => b - a)).toEqual(values);
  });

  it("risk context: per-ticker g statistics, NVDAx also without the extreme event", async () => {
    const risk = await buildRiskContext(snapshot!);
    expect(Object.keys(risk.tickers).sort()).toEqual(WALLET_UNIVERSE.map((t) => t.ticker).sort());
    for (const t of Object.values(risk.tickers)) {
      expect(t.all).not.toBeNull();
      expect(t.series).toHaveLength(t.all!.n);
      expect(t.all!.p5).toBeLessThanOrEqual(t.all!.p50);
      expect(t.all!.min.value).toBeLessThanOrEqual(t.all!.p5);
    }
    const nvda = risk.tickers.NVDAx;
    if (nvda.setAside.length > 0) expect(nvda.withoutExtreme!.n).toBe(nvda.all!.n - nvda.setAside.length);

    const ex = await buildExamplePortfolio(snapshot!);
    const h = portfolioGapHistory(ex.positions, risk.tickers)!;
    expect(h.tickers).toHaveLength(7);
    expect(h.n).toBeGreaterThan(0);
    expect(h.worst.usd).toBeLessThanOrEqual(h.p5Usd);
  }, 60_000);
});
