/**
 * Universe (lib/data/universe.ts) from the invented `/rwas/{id}?tokens=true` and `tokens/{mint}/pools` samples: stable
 * quote, stock as base, reserve of at least $50k.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MIN_RESERVE_USD,
  UNIVERSE,
  candidatePools,
  minReserveUsd,
  parseTokenPools,
  poolExistsBefore,
  resolveUniverse,
  solanaTokenFromRwa,
  universeRequests,
  universeTicker,
  type PoolInfo,
} from "@/lib/data/universe";
import { poolAddress, sampleSnapshot } from "./samples";

const body = (req: { endpoint: string; params: Record<string, unknown> }) => sampleSnapshot.lookup("coingecko", req.endpoint, req.params)?.data ?? null;

const NVDA_MINT = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";

describe("universe constants", () => {
  it("has seven tickers and the 50k reserve default", () => {
    expect(UNIVERSE.map((u) => u.ticker)).toEqual(["TSLAx", "SPYx", "NVDAx", "AAPLx", "GOOGLx", "MSTRx", "CRCLx"]);
    expect(DEFAULT_MIN_RESERVE_USD).toBe(50_000);
    expect(universeTicker("nvda")?.ticker).toBe("NVDAx");
    expect(universeTicker("nvdax")?.rwaId).toBe("nvidia");
    expect(universeTicker("QQQx")).toBeUndefined();
  });

  it("reads MIN_RESERVE_USD and falls back to 50k on empty or invalid values", () => {
    expect(minReserveUsd("100000")).toBe(100_000);
    expect(minReserveUsd(" 0 ")).toBe(0);
    expect(minReserveUsd(undefined)).toBe(50_000);
    expect(minReserveUsd("")).toBe(50_000);
    expect(minReserveUsd("lots")).toBe(50_000);
    expect(minReserveUsd("-5")).toBe(50_000);
  });
});

describe("solanaTokenFromRwa", () => {
  it("finds the xStocks mint on Solana in /rwas/nvidia?tokens=true", () => {
    const detail = body(universeRequests.rwa("nvidia"));
    expect(solanaTokenFromRwa(detail)).toEqual({ mint: NVDA_MINT, tokenId: "nvda-xstock", tokenSymbol: "nvdax", issuer: "xStocks" });
  });

  it("returns null for an issuer without a Solana token, or a body that is not an RWA", () => {
    expect(solanaTokenFromRwa(body(universeRequests.rwa("nvidia")), "Nobody")).toBeNull();
    expect(solanaTokenFromRwa({ error: "not found" })).toBeNull();
    expect(solanaTokenFromRwa(null)).toBeNull();
  });
});

describe("candidate pools", () => {
  const nvdaPools = () => [
    ...parseTokenPools(body(universeRequests.tokenPools(NVDA_MINT, 1)), NVDA_MINT),
    ...parseTokenPools(body(universeRequests.tokenPools(NVDA_MINT, 2)), NVDA_MINT),
  ];

  it("keeps the NVDAx/USDC pools with ≥ $50k, largest reserve first; no SOL pool, no duplicate across pages", () => {
    const pools = candidatePools(nvdaPools());
    expect(pools.map((p) => p.pool)).toEqual([0, 1, 2].map((i) => poolAddress("NVDAx", i)));
    expect(pools.every((p) => p.baseIsMint && p.stableQuote && p.reserveUsd >= 50_000)).toBe(true);
    expect(pools[pools.length - 1].createdAt).toBe("2025-06-27T12:00:00Z");
  });

  it("drops the pool under $100k when the minimum is raised", () => {
    expect(candidatePools(nvdaPools(), 100_000).map((p) => p.pool)).toEqual([0, 1].map((i) => poolAddress("NVDAx", i)));
  });

  it("rejects non-stable quotes, pools where the stock is the quote, and duplicates across pages", () => {
    const base: PoolInfo = { pool: "A", name: "X / USDC", dex: null, baseIsMint: true, quoteSymbol: "USDC", stableQuote: true, reserveUsd: 60_000, createdAt: null };
    const pools = candidatePools([
      base,
      { ...base },
      { ...base, pool: "B", quoteSymbol: "SOL", stableQuote: false, reserveUsd: 900_000 },
      { ...base, pool: "C", baseIsMint: false, reserveUsd: 900_000 },
      { ...base, pool: "D", reserveUsd: 49_999 },
      { ...base, pool: "E", reserveUsd: 60_000 },
    ]);
    expect(pools.map((p) => p.pool)).toEqual(["A", "E"]);
  });

  it("treats a pool as existing for a window only if it was created before the window ends", () => {
    const tOpen = new Date("2025-06-30T13:30:00Z");
    expect(poolExistsBefore({ createdAt: "2025-06-27T12:55:29Z" }, tOpen)).toBe(true);
    expect(poolExistsBefore({ createdAt: "2026-05-01T00:00:33Z" }, tOpen)).toBe(false);
    expect(poolExistsBefore({ createdAt: "2025-06-30T13:30:00Z" }, tOpen)).toBe(false);
    expect(poolExistsBefore({ createdAt: null }, tOpen)).toBe(true);
  });
});

describe("resolveUniverse", () => {
  it("rebuilds the seven tickers and their pools from the recorded bodies", async () => {
    const universe = await resolveUniverse(body);
    expect(universe.missing).toEqual([]);
    expect(Object.fromEntries(universe.entries.map((e) => [e.ticker, e.pools.length]))).toEqual({
      TSLAx: 2,
      SPYx: 2,
      NVDAx: 3,
      AAPLx: 1,
      GOOGLx: 2,
      MSTRx: 1,
      CRCLx: 1,
    });
    expect(universe.entries.find((e) => e.ticker === "TSLAx")?.mint).toBe("XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB");
  });

  it("reports a ticker whose RWA body is missing instead of guessing", async () => {
    const universe = await resolveUniverse((req) => (req.endpoint === "/rwas/nvidia" ? null : body(req)), { tickers: UNIVERSE.slice(2, 4) });
    expect(universe.entries.map((e) => e.ticker)).toEqual(["AAPLx"]);
    expect(universe.missing).toEqual([{ ticker: "NVDAx", reason: "no /rwas/nvidia response" }]);
  });
});
