import { describe, expect, it } from "vitest";
import { CgError } from "@/lib/cg/client";
import { CUSTOM_RPC_LABEL, DataSource, DataUnavailableError, httpRpcTransport } from "@/lib/data/source";
import { InvalidAddressError } from "@/lib/solana/address";
import {
  MOVED_TOLERANCE,
  estimateUiAmount,
  holdingsRequests,
  positionValueUsd,
  priceFromTokenPools,
  rawToDecimalString,
  readWalletHoldings,
  relativeDifference,
  sumRaw,
  walletBalancesRequest,
} from "@/lib/solana/holdings";
import { WALLET_UNIVERSE } from "@/lib/solana/universe";
import { fakeFetch } from "./cg-helpers";
import { ACCOUNTS_SLOT, poolAddress } from "./samples";
import { deepClone, MINTS, NOW, snapshotSource, sampleJson, sampleSnapshot, spyReader, syntheticAddress, SAMPLE_WALLET, withData } from "./solana-helpers";

// A synthetic wallet with invented balances: the seven universe tokens, in two token accounts per mint (samples.ts).
const W = SAMPLE_WALLET;

type Balances = { data: { attributes: { total_holdings: number; balances: { address: string; network: string; balance_raw: string; price_usd: string; value_usd: string }[] } } };
type TokenAccounts = { result: { value: { account: { data: { parsed: { info: { mint: string; owner: string; state: string; tokenAmount: { amount: string } } } } } }[] } };

const opts = { universe: WALLET_UNIVERSE, now: NOW };

describe("pure helpers", () => {
  it("raw → decimal string, exact", () => {
    expect(rawToDecimalString("123456789012", 8)).toBe("1234.56789012");
    expect(rawToDecimalString("100000000", 8)).toBe("1");
    expect(rawToDecimalString("5", 8)).toBe("0.00000005");
    expect(rawToDecimalString("0", 8)).toBe("0");
    expect(rawToDecimalString("000120", 2)).toBe("1.2");
    expect(rawToDecimalString("18446742660136298220", 8)).toBe("184467426601.3629822");
    expect(() => rawToDecimalString("-1", 8)).toThrow(RangeError);
    expect(() => rawToDecimalString("1e9", 8)).toThrow(RangeError);
  });

  it("sums raw amounts exactly beyond 2^53", () => {
    expect(sumRaw(["70000000000", "30000000000"])).toBe("100000000000");
    expect(sumRaw(["9007199254740993", "1"])).toBe("9007199254740994");
    expect(sumRaw([])).toBe("0");
  });

  it("valuation rule: raw / 10^decimals × price, never uiAmount × price", () => {
    expect(positionValueUsd("30000000000", 8, 500)).toBeCloseTo(150_000, 8); // 300 tokens at $500
    // The wrong rule, uiAmount × price, overstates it by the multiplier (here 1.02).
    expect((300 * 1.02 * 500) / positionValueUsd("30000000000", 8, 500) - 1).toBeCloseTo(0.02, 12);
  });

  it("estimated uiAmount = raw × multiplier, truncated to the decimals", () => {
    expect(estimateUiAmount("30000000000", 8, 1.02)).toBe(306);
    expect(estimateUiAmount("100000000001", 8, 1)).toBe(1000.00000001);
  });

  it("fallback price: the largest USDC/USDT pool where the token is the base", () => {
    const pools = sampleJson("pools-TSLAx");
    expect(priceFromTokenPools(pools, MINTS.TSLAx)).toEqual({
      priceUsd: 200,
      pool: poolAddress("TSLAx", 0),
      reserveUsd: 900_000,
    });
    // Asking for another mint with the same body finds nothing: the base token must match.
    expect(priceFromTokenPools(pools, MINTS.SPYx)).toBeNull();
    expect(priceFromTokenPools({ data: "nope" }, MINTS.TSLAx)).toBeNull();
  });

  it("the requests are the ones the snapshot can serve", () => {
    expect(sampleSnapshot.findCg(walletBalancesRequest(W))?.id).toBe("balances");
    expect(walletBalancesRequest(W, 2).params).toMatchObject({ page: 2, per_page: 100, networks: "solana" });
    const req = holdingsRequests(W, WALLET_UNIVERSE);
    expect(req.cg).toHaveLength(1 + WALLET_UNIVERSE.length);
    expect(req.rpc).toHaveLength(2 * WALLET_UNIVERSE.length);
    expect(req.rpc.every((c) => c.method.startsWith("get"))).toBe(true);
  });
});

describe("readWalletHoldings on the sample wallet (snapshot mode)", () => {
  it("7 positions valued as CoinGecko values them; RPC contrast matches where recorded", async () => {
    const { reader, calls } = spyReader();
    const h = await readWalletHoldings(reader, W, opts);
    const cg = sampleJson<Balances>("balances").data.attributes.balances;

    expect(h.available).toBe(true);
    expect(h.positions.map((p) => p.ticker).sort()).toEqual(["AAPLx", "CRCLx", "GOOGLx", "MSTRx", "NVDAx", "SPYx", "TSLAx"]);
    for (const p of h.positions) {
      const entry = cg.find((b) => b.address === p.mint)!;
      expect(p.amountSource).toBe("coingecko");
      expect(p.amountRaw).toBe(entry.balance_raw);
      expect(p.price).toMatchObject({ source: "coingecko_wallet_balances", origin: "snapshot" });
      expect(p.valueUsd!).toBeCloseTo(Number(entry.value_usd), 3);
    }
    // Sorted by value; total = sum of the CoinGecko values.
    const values = h.positions.map((p) => p.valueUsd!);
    expect(values).toEqual([...values].sort((a, b) => b - a));
    const cgTotal = WALLET_UNIVERSE.reduce((s, t) => s + Number(cg.find((b) => b.address === t.mint)!.value_usd), 0);
    expect(h.totalValueUsd).toBeCloseTo(cgTotal, 2);

    // RPC was recorded for 5 of the 7 mints: those match exactly; MSTRx and CRCLx are CoinGecko-only.
    const check = Object.fromEntries(h.positions.map((p) => [p.ticker, p.check]));
    expect(check).toEqual({ TSLAx: "match", SPYx: "match", NVDAx: "match", AAPLx: "match", GOOGLx: "match", MSTRx: "coingecko_only", CRCLx: "coingecko_only" });
    expect(h.sources.rpc).toMatchObject({ status: "partial", origin: "snapshot", calls: 7, failed: 2, slot: ACCOUNTS_SLOT });
    expect(h.issues.filter((i) => i.source === "rpc").map((i) => [i.ticker, i.reason])).toEqual([
      ["MSTRx", "not_in_snapshot"],
      ["CRCLx", "not_in_snapshot"],
    ]);

    // SPYx: wallet shows the scaled amount (RPC uiAmount), value uses the raw amount.
    const spy = h.positions.find((p) => p.ticker === "SPYx")!;
    expect(spy).toMatchObject({ amount: 300, uiAmount: 306, uiAmountSource: "rpc", multiplier: 1.02, decimals: 8 });
    expect(spy.flags?.risk).toMatchObject({ canSeize: true, canFreeze: true, canPause: true, paused: false });
    expect(spy.receipts.map((r) => r.endpoint)).toEqual([`/onchain/wallets/${W}/balances`, "getTokenAccountsByOwner", "getAccountInfo"]);

    // Mint accounts of MSTRx / CRCLx are not in the samples: flags unavailable, said so.
    const mstr = h.positions.find((p) => p.ticker === "MSTRx")!;
    expect(mstr.flags).toBeNull();
    expect(mstr.warnings).toContain("flags_unavailable");
    expect(mstr.uiAmount).toBeNull();

    // CoinGecko listed every universe token on page 1: no paging, no pool price calls.
    expect(calls.cg).toHaveLength(1);
    expect(h.sources.coingecko).toMatchObject({ status: "ok", origin: "snapshot", pages: 1, totalHoldings: 8, truncated: false });
    expect(h.receipts.every((r) => r.origin === "snapshot" && r.snapshot_date === "2026-12-03")).toBe(true);
    expect(h.unknown).toEqual([]);
  });

  it("two token accounts per mint are summed before the comparison", async () => {
    const h = await readWalletHoldings(snapshotSource(), W, opts);
    const tsla = h.positions.find((p) => p.ticker === "TSLAx")!;
    expect(tsla.rpc).toMatchObject({ amountRaw: "100000000000", accounts: 2, frozenAccounts: 0 });
    expect(tsla.check).toBe("match");
    expect(tsla.amount).toBe(1000);
  });
});

describe("fallbacks (risk 5)", () => {
  it("auto mode, no CoinGecko key and the RPC rate-limited: everything from the recording, labelled", async () => {
    const rpc = fakeFetch(Array.from({ length: 20 }, () => ({ status: 429 })));
    const ds = new DataSource({
      mode: "auto",
      client: null,
      snapshot: sampleSnapshot,
      rpc: httpRpcTransport({ url: "https://rpc.example.invalid/?api-key=secret", label: CUSTOM_RPC_LABEL, fetch: rpc.fetch }),
    });
    const h = await readWalletHoldings(ds, W, opts);
    expect(h.sources.coingecko).toMatchObject({ origin: "snapshot", fallback: "no_key" });
    expect(h.sources.rpc).toMatchObject({ origin: "snapshot", fallback: "rpc_rate_limited", fetchedAt: "2026-12-03T10:00:00.000Z" });
    expect(h.positions.find((p) => p.ticker === "SPYx")?.check).toBe("match");
    expect(JSON.stringify(h)).not.toContain("secret");
    // Only get* methods went to the RPC, by mint.
    expect(rpc.seen.every((s) => (s.body as { method: string }).method.startsWith("get"))).toBe(true);
  });

  it("CoinGecko balances unavailable: positions from the RPC, valued with the largest stable pool price", async () => {
    const { reader, calls } = spyReader(snapshotSource(), {
      cg: async (req, next) => {
        if (req.endpoint.includes("/wallets/")) throw new DataUnavailableError("not_in_snapshot", req.endpoint, "rate_limited");
        return next();
      },
    });
    const h = await readWalletHoldings(reader, W, opts);
    expect(h.available).toBe(true);
    expect(h.sources.coingecko).toMatchObject({ status: "unavailable", pages: 0 });
    expect(h.issues).toContainEqual({ source: "coingecko", reason: "not_in_snapshot", fallback: "rate_limited" });
    // MSTRx and CRCLx: no CoinGecko answer and no recorded RPC answer → unknown, not zero.
    expect(h.unknown).toEqual(["MSTRx", "CRCLx"]);
    expect(h.positions.map((p) => p.ticker).sort()).toEqual(["AAPLx", "GOOGLx", "NVDAx", "SPYx", "TSLAx"]);
    const tsla = h.positions.find((p) => p.ticker === "TSLAx")!;
    expect(tsla).toMatchObject({
      amountSource: "rpc",
      check: "rpc_only",
      amountRaw: "100000000000",
      priceUsd: 200,
      price: { source: "coingecko_token_pools", pool: poolAddress("TSLAx", 0) },
    });
    expect(tsla.valueUsd!).toBeCloseTo(200_000, 6);
    expect(calls.cg.filter((c) => c.endpoint.endsWith("/pools"))).toHaveLength(5);
  });

  it("nothing answers: not available, with the reasons", async () => {
    const { reader } = spyReader(snapshotSource(), {
      cg: async (req) => {
        throw new CgError("upstream", req.endpoint, "simulated", 503);
      },
      rpc: async (method) => {
        throw new DataUnavailableError("not_in_snapshot", method, "rpc_timeout");
      },
    });
    const h = await readWalletHoldings(reader, W, opts);
    expect(h.available).toBe(false);
    expect(h.positions).toEqual([]);
    expect(h.unknown).toHaveLength(7);
    expect(h.issues[0]).toEqual({ source: "coingecko", reason: "coingecko_upstream", fallback: null });
    expect(h.issues.filter((i) => i.source === "rpc").every((i) => i.fallback === "rpc_timeout")).toBe(true);
  });

  it("CoinGecko truncated at page 1 (more holdings than one page, token missing): asks page 2, then relies on the RPC", async () => {
    const { reader, calls } = spyReader(snapshotSource(), {
      cg: async (req, next) => {
        const res = await next();
        if (!req.endpoint.includes("/wallets/")) return res;
        const body = deepClone(res.data as Balances);
        body.data.attributes.balances = body.data.attributes.balances.filter((b) => b.address !== MINTS.SPYx);
        while (body.data.attributes.balances.length < 100) body.data.attributes.balances.push({ ...body.data.attributes.balances[0], address: "dust" });
        body.data.attributes.total_holdings = 150;
        return withData(res, body);
      },
    });
    const h = await readWalletHoldings(reader, W, opts);
    // Page 2 is not recorded → truncated; SPYx comes from the RPC and is not called a mismatch.
    expect(calls.cg.filter((c) => c.endpoint.includes("/wallets/")).map((c) => c.params.page ?? 1)).toEqual([1, 2]);
    expect(h.sources.coingecko).toMatchObject({ pages: 1, truncated: true, status: "partial" });
    const spy = h.positions.find((p) => p.ticker === "SPYx")!;
    expect(spy).toMatchObject({ amountSource: "rpc", check: "rpc_only", amountRaw: "30000000000" });
    expect(spy.price?.source).toBe("coingecko_token_pools");
  });
});

describe("tampered or inconsistent data (attack / error cases)", () => {
  it("an invalid address throws before any call", async () => {
    const { reader, calls } = spyReader();
    for (const bad of ["", "../etc/passwd", MINTS.TSLAx + "?x=1", "0".repeat(44)]) {
      await expect(readWalletHoldings(reader, bad, opts)).rejects.toThrow(InvalidAddressError);
    }
    expect(calls.cg).toHaveLength(0);
    expect(calls.rpc).toHaveLength(0);
  });

  it("an RPC answer that slips in another owner's or another mint's account is ignored and reported", async () => {
    const { reader } = spyReader(snapshotSource(), {
      rpc: async (method, params, next) => {
        const res = await next();
        if (method !== "getTokenAccountsByOwner" || (params[1] as { mint: string }).mint !== MINTS.SPYx) return res;
        const body = deepClone(res.data as TokenAccounts);
        const foreignOwner = deepClone(body.result.value[0]);
        foreignOwner.account.data.parsed.info.owner = syntheticAddress(9);
        foreignOwner.account.data.parsed.info.tokenAmount.amount = "999999999999999";
        const foreignMint = deepClone(body.result.value[0]);
        foreignMint.account.data.parsed.info.mint = MINTS.TSLAx;
        body.result.value.push(foreignOwner, foreignMint);
        return withData(res, body);
      },
    });
    const h = await readWalletHoldings(reader, W, opts);
    const spy = h.positions.find((p) => p.ticker === "SPYx")!;
    expect(spy.rpc).toMatchObject({ amountRaw: "30000000000", accounts: 2 });
    expect(spy.check).toBe("match");
    expect(h.issues).toContainEqual({ source: "rpc", ticker: "SPYx", reason: "invalid_response", fallback: null });
  });

  it("CoinGecko and the RPC disagree: flagged as a mismatch with both amounts shown", async () => {
    const { reader } = spyReader(snapshotSource(), {
      rpc: async (method, params, next) => {
        const res = await next();
        if (method !== "getTokenAccountsByOwner" || (params[1] as { mint: string }).mint !== MINTS.NVDAx) return res;
        const body = deepClone(res.data as TokenAccounts);
        body.result.value[0].account.data.parsed.info.tokenAmount.amount = "1000";
        body.result.value[0].account.data.parsed.info.state = "frozen";
        return withData(res, body);
      },
    });
    const h = await readWalletHoldings(reader, W, opts);
    const nvda = h.positions.find((p) => p.ticker === "NVDAx")!;
    // Two NVDAx accounts: 1000 (tampered) + 20000000000 (untouched).
    expect(nvda).toMatchObject({ check: "mismatch", amountSource: "coingecko", amountRaw: "80000000000", rpc: { amountRaw: "20000001000", frozenAccounts: 1 } });
    expect(nvda.warnings).toEqual(expect.arrayContaining(["amount_mismatch", "frozen_account"]));
    // The displayed amount is not taken from the disagreeing RPC account.
    expect(nvda.uiAmountSource).toBe("estimated");
  });

  it("balances on another network or with a bogus raw amount are ignored", async () => {
    const { reader } = spyReader(snapshotSource(), {
      cg: async (req, next) => {
        const res = await next();
        const body = deepClone(res.data as Balances);
        for (const b of body.data.attributes.balances) {
          if (b.address === MINTS.TSLAx) b.network = "ethereum";
          if (b.address === MINTS.SPYx) b.balance_raw = "1e30";
        }
        return withData(res, body);
      },
    });
    const h = await readWalletHoldings(reader, W, opts);
    // Both still appear, but from the RPC (CoinGecko did not give a usable Solana balance for them).
    expect(h.positions.find((p) => p.ticker === "TSLAx")).toMatchObject({ amountSource: "rpc", amountRaw: "100000000000" });
    expect(h.positions.find((p) => p.ticker === "SPYx")).toMatchObject({ amountSource: "rpc", amountRaw: "30000000000" });
  });
});

describe("RPC check: a balance that moved between two reads is not a mismatch (B9 #4)", () => {
  /** The sample wallet holds 80000000000 raw NVDAx (CoinGecko and RPC agree); CoinGecko's figure is scaled by `factor`. */
  async function nvdaWith(factor: number, lastUpdatedAt?: string) {
    const { reader } = spyReader(snapshotSource(), {
      cg: async (req, next) => {
        const res = await next();
        if (!req.endpoint.includes("/wallets/")) return res;
        const body = deepClone(res.data as Balances & { data: { attributes: { networks?: { network: string; last_updated_at?: string }[] } } });
        for (const b of body.data.attributes.balances) {
          if (b.address === MINTS.NVDAx) b.balance_raw = String(Math.round(Number(b.balance_raw) * factor));
        }
        if (lastUpdatedAt) body.data.attributes.networks = [{ network: "solana", last_updated_at: lastUpdatedAt }];
        return withData(res, body);
      },
    });
    const h = await readWalletHoldings(reader, W, opts);
    return h.positions.find((p) => p.ticker === "NVDAx")!;
  }

  it("relativeDifference: symmetric, no overflow beyond 2^53", () => {
    expect(relativeDifference("99950", "100000")).toBeCloseTo(0.0005, 12);
    expect(relativeDifference("100000", "99950")).toBeCloseTo(0.0005, 12);
    expect(relativeDifference("0", "0")).toBe(0);
    expect(relativeDifference("0", "5")).toBe(1);
    expect(relativeDifference("9007199254740993", "9007199254740994")).toBeLessThan(1e-9);
    expect(relativeDifference("9007199254740993", "18014398509481986")).toBeCloseTo(0.5, 9);
  });

  it("the tolerance is 1 %", () => {
    expect(MOVED_TOLERANCE).toBe(0.01);
  });

  it("0.06 % apart: `moved`, valued with the later RPC amount, no mismatch warning, both amounts and times kept", async () => {
    const nvda = await nvdaWith(1 - 0.0006, "2026-12-03T11:59:30Z");
    expect(nvda.check).toBe("moved");
    expect(nvda.amountSource).toBe("rpc");
    expect(nvda.amountRaw).toBe("80000000000");
    expect(nvda.warnings).not.toContain("amount_mismatch");
    expect(nvda.uiAmountSource).toBe("rpc");
    expect(nvda.amountDiff).toMatchObject({ coingeckoAt: "2026-12-03T11:59:30Z", rpcRaw: "80000000000", rpcSlot: ACCOUNTS_SLOT });
    expect(nvda.amountDiff!.relative).toBeCloseTo(0.0006, 5);
    expect(nvda.amountDiff!.coingeckoAmount).toBeLessThan(nvda.amountDiff!.rpcAmount);
    expect(nvda.valueUsd!).toBeCloseTo(nvda.amount * nvda.priceUsd!, 6);
    // CoinGecko's own figure is still reported next to it.
    expect(nvda.coingecko?.balanceRaw).toBe(String(Math.round(80000000000 * (1 - 0.0006))));
  });

  it("just under the tolerance is `moved`, just over is a `mismatch` (CoinGecko kept, warning raised)", async () => {
    expect((await nvdaWith(1 - 0.0099)).check).toBe("moved");
    const over = await nvdaWith(1 - 0.0101);
    expect(over.check).toBe("mismatch");
    expect(over.amountSource).toBe("coingecko");
    expect(over.warnings).toContain("amount_mismatch");
    expect(over.amountDiff!.relative).toBeGreaterThan(MOVED_TOLERANCE);
  });

  it("a large disagreement stays a mismatch (a factor of ten, e.g. a decimals mix-up)", async () => {
    const nvda = await nvdaWith(10);
    expect(nvda.check).toBe("mismatch");
    expect(nvda.warnings).toContain("amount_mismatch");
  });

  it("equal amounts stay `match` and carry no difference", async () => {
    const nvda = await nvdaWith(1);
    expect(nvda.check).toBe("match");
    expect(nvda.amountDiff).toBeNull();
  });
});

describe("issueReason across bundles", () => {
  it("recognises the errors of the data source by name, not by class identity (Next can bundle a module twice)", async () => {
    const { issueReason } = await import("@/lib/solana/holdings");
    class DataUnavailableError extends Error {
      reason = "not_in_snapshot";
      fallback = null;
      constructor() {
        super("x");
        this.name = "DataUnavailableError";
      }
    }
    expect(issueReason(new DataUnavailableError())).toBe("not_in_snapshot");
    expect(issueReason(new Error("boom"))).toBe("unexpected_error");
  });
});
