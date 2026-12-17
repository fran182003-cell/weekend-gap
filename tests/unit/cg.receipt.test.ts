import { describe, expect, it } from "vitest";
import { cgEndpoints } from "@/lib/cg/endpoints";
import { byteLength, sha256Hex } from "@/lib/cg/hash";
import { normalizeQuery, requestKey, stableStringify } from "@/lib/cg/receipt";
import { ohlcvCandles } from "@/lib/cg/schemas";
import { MINTS, OHLCV_POOL, sampleRaw } from "./samples";

describe("receipt helpers", () => {
  it("sha256Hex matches the FIPS 180-2 test vector and counts UTF-8 bytes", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(byteLength("é")).toBe(2);
  });

  it("normalizeQuery sorts keys, stringifies values and drops undefined / null", () => {
    expect(normalizeQuery({ limit: 1000, aggregate: 5, include_empty_intervals: true, token: undefined, x: null })).toEqual({
      aggregate: "5",
      include_empty_intervals: "true",
      limit: "1000",
    });
    expect(Object.keys(normalizeQuery({ b: 1, a: 2 }))).toEqual(["a", "b"]);
  });

  it("requestKey ignores key order and number-vs-string in query params", () => {
    const a = requestKey("coingecko", "/x", { aggregate: 5, limit: 1000, currency: "usd" });
    const b = requestKey("coingecko", "/x", { currency: "usd", limit: "1000", aggregate: "5" });
    expect(a).toBe(b);
    expect(requestKey("coingecko", "/x", { aggregate: 15 })).not.toBe(requestKey("coingecko", "/x", { aggregate: 5 }));
    expect(requestKey("coingecko", "/y", {})).not.toBe(requestKey("coingecko", "/x", {}));
  });

  it("requestKey for RPC keeps array order and sorts nested object keys", () => {
    const p1 = ["Mint", { encoding: "jsonParsed", commitment: "confirmed" }];
    const p2 = ["Mint", { commitment: "confirmed", encoding: "jsonParsed" }];
    expect(requestKey("solana-rpc", "getAccountInfo", p1)).toBe(requestKey("solana-rpc", "getAccountInfo", p2));
    expect(requestKey("solana-rpc", "getAccountInfo", [{ a: 1 }, "Mint"])).not.toBe(requestKey("solana-rpc", "getAccountInfo", ["Mint", { a: 1 }]));
    expect(stableStringify({ b: [2, { d: 1, c: 0 }], a: undefined })).toBe('{"b":[2,{"c":0,"d":1}]}');
  });
});

describe("cgEndpoints", () => {
  it("builds the documented paths and params", () => {
    const req = cgEndpoints.ohlcv(OHLCV_POOL, "minute", { aggregate: 5, limit: 1000 });
    expect(req.endpoint).toBe(`/onchain/networks/solana/pools/${OHLCV_POOL}/ohlcv/minute`);
    expect(requestKey("coingecko", req.endpoint, req.params)).toBe(requestKey("coingecko", req.endpoint, { limit: "1000", aggregate: "5" }));
    expect(cgEndpoints.rwasList().endpoint).toBe("/rwas/list");
    expect(cgEndpoints.rwa("tesla").endpoint).toBe("/rwas/tesla");
    expect(cgEndpoints.tokenPools(MINTS.TSLAx).endpoint).toBe(`/onchain/networks/solana/tokens/${MINTS.TSLAx}/pools`);
    expect(cgEndpoints.walletBalances(MINTS.TSLAx).endpoint).toBe(`/onchain/wallets/${MINTS.TSLAx}/balances`);
    expect(cgEndpoints.tradesRange(OHLCV_POOL, { from: "2025-07-12T14:00", to: "2025-07-12T20:00" }).endpoint).toBe(
      `/onchain/networks/solana/pools/${OHLCV_POOL}/trades/range`,
    );
  });

  it("rejects path segments that could change the URL (attack: path / query injection)", () => {
    expect(() => cgEndpoints.pool("../../coins/bitcoin")).toThrow(TypeError);
    expect(() => cgEndpoints.walletBalances("abc/../../key")).toThrow(TypeError);
    expect(() => cgEndpoints.ohlcv("pool?x=1", "minute", {})).toThrow(TypeError);
    expect(() => cgEndpoints.rwa("..")).toThrow(TypeError);
    expect(() => cgEndpoints.tokenPools("")).toThrow(TypeError);
  });
});

describe("ohlcvCandles (zod)", () => {
  it("accepts a 5-min OHLCV body and returns its rows unchanged", () => {
    const body = JSON.parse(sampleRaw("ohlcv"));
    const candles = ohlcvCandles(body);
    expect(candles).toHaveLength(1000);
    expect(candles[0]).toEqual(body.data.attributes.ohlcv_list[0]);
  });

  it("rejects malformed bodies (attack: strings, NaN, negative volume, short rows, error payloads)", () => {
    const wrap = (rows: unknown) => ({ data: { attributes: { ohlcv_list: rows } } });
    expect(() => ohlcvCandles(wrap([[1752500700, "318.5", 1, 1, 1, 1]]))).toThrow();
    expect(() => ohlcvCandles(wrap([[1752500700, Number.NaN, 1, 1, 1, 1]]))).toThrow();
    expect(() => ohlcvCandles(wrap([[1752500700, 1, 1, 1, 1, -5]]))).toThrow();
    expect(() => ohlcvCandles(wrap([[1752500700, 1, 1, 1, 1]]))).toThrow();
    expect(() => ohlcvCandles({ status: { error_code: 429 } })).toThrow();
  });
});
