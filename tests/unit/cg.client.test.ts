import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { CgClient, CgError, cgClientFromEnv, hasCoinGeckoKey, parseRetryAfter } from "@/lib/cg/client";
import { cgEndpoints } from "@/lib/cg/endpoints";
import { universeRequests } from "@/lib/data/universe";
import { walletBalancesRequest } from "@/lib/solana/holdings";
import { createHash } from "node:crypto";
import { countingLimiter, FAKE_KEY, fakeFetch, fakeSleep } from "./cg-helpers";
import { MINTS, ohlcvReq, poolAddress, sampleEntry, sampleRaw, SAMPLE_WALLET } from "./samples";

const recorded = sampleEntry("ohlcv");

function client(script: Parameters<typeof fakeFetch>[0] = [], plan: "pro" | "demo" = "pro") {
  const f = fakeFetch(script);
  const s = fakeSleep();
  const l = countingLimiter();
  const c = new CgClient({ apiKey: FAKE_KEY, plan, fetch: f.fetch, sleep: s.sleep, limiter: l.limiter, now: () => Date.parse("2026-12-03T12:00:00Z") });
  return { c, seen: f.seen, waits: s.waits, limiter: l.state };
}

type Ohlcv = { data: { attributes: { ohlcv_list: number[][] } } };

describe("CgClient with sample responses", () => {
  it("returns {data, receipt, body}: the receipt hashes the exact body received", async () => {
    const { c, seen } = client();
    const res = await c.request<Ohlcv>(ohlcvReq);

    expect(res.body).toBe(sampleRaw("ohlcv"));
    expect(res.data.data.attributes.ohlcv_list).toHaveLength(1000);
    expect(res.receipt).toEqual({
      source: "coingecko",
      endpoint: recorded.endpoint,
      params: recorded.params,
      fetched_at: "2026-12-03T12:00:00.000Z",
      sha256: recorded.sha256,
      bytes: recorded.bytes,
      status: 200,
      origin: "live",
    });
    // The SDK sent it to the Pro API with the Pro header.
    expect(seen).toHaveLength(1);
    expect(seen[0].url.origin + seen[0].url.pathname).toBe(`https://pro-api.coingecko.com/api/v3${recorded.endpoint}`);
    expect(seen[0].url.searchParams.get("include_empty_intervals")).toBe("true");
    expect(seen[0].authHeader).toBe("pro");
    expect(seen[0].keyMatches).toBe(true);
  });

  it("serves the other endpoint families (RWA, pools, wallet balances, trades/range)", async () => {
    const tradesBody = JSON.stringify({
      data: [{ id: "synthetic-1", type: "trade", attributes: { block_timestamp: "2025-07-12T15:11:31Z", kind: "buy", volume_in_usd: "312.5" } }],
      meta: { next_cursor: null },
    });
    const f = fakeFetch([]);
    const fetchWithTrades = async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.endsWith("/trades/range")) return new Response(tradesBody, { status: 200 });
      return f.fetch(input, init);
    };
    const s = fakeSleep();
    const c = new CgClient({ apiKey: FAKE_KEY, plan: "pro", fetch: fetchWithTrades, sleep: s.sleep, limiter: countingLimiter().limiter, now: () => Date.parse("2026-12-03T12:00:00Z") });
    const tsla = MINTS.TSLAx;
    const rwa = await c.request<{ tokens: unknown[] }>(universeRequests.rwa("tesla"));
    expect(rwa.receipt.sha256).toBe(sampleEntry("rwa-TSLAx").sha256);
    const pools = await c.request<{ data: unknown[] }>(universeRequests.tokenPools(tsla, 1));
    expect(pools.receipt.sha256).toBe(sampleEntry("pools-TSLAx").sha256);
    expect(pools.data.data.length).toBeGreaterThan(0);
    const wallet = SAMPLE_WALLET;
    const bal = await c.request<{ data: { attributes: { balances: { symbol: string }[] } } }>(walletBalancesRequest(wallet));
    expect(bal.receipt.sha256).toBe(sampleEntry("balances").sha256);
    expect(bal.data.data.attributes.balances.some((b) => b.symbol === "TSLAx")).toBe(true);
    const pool = poolAddress("TSLAx", 0);
    const trades = await c.request(
      cgEndpoints.tradesRange(pool, { from: "2025-07-12T14:00", to: "2025-07-12T20:00", per_page: 300 }),
    );
    expect(trades.receipt).toMatchObject({ endpoint: `/onchain/networks/solana/pools/${pool}/trades/range`, params: { from: "2025-07-12T14:00", to: "2025-07-12T20:00", per_page: 300 } });
    expect(trades.receipt.sha256).toBe(createHash("sha256").update(tradesBody).digest("hex"));
  });

  it("demo plan goes to api.coingecko.com with the demo header", async () => {
    const { c, seen } = client([], "demo");
    await c.request(cgEndpoints.rwasList());
    expect(seen[0].url.host).toBe("api.coingecko.com");
    expect(seen[0].authHeader).toBe("demo");
  });
});

describe("CgClient retries and errors", () => {
  it("retries 429 and 5xx with exponential backoff (0.5 s, 1 s) and then succeeds", async () => {
    const { c, seen, waits, limiter } = client([{ status: 429 }, { status: 503 }]);
    const res = await c.request(ohlcvReq);
    expect(res.receipt.sha256).toBe(recorded.sha256);
    expect(seen).toHaveLength(3);
    expect(waits).toEqual([500, 1000]);
    expect(limiter.count).toBe(3); // every attempt counts against 250 RPM
  });

  it("honours Retry-After when it is longer than the backoff", async () => {
    const { c, waits } = client([{ status: 429, headers: { "retry-after": "7" } }]);
    await c.request(ohlcvReq);
    expect(waits).toEqual([7000]);
  });

  it("gives up after 3 retries (4 attempts) on persistent 429", async () => {
    const { c, seen, waits } = client([{ status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }]);
    const err = await c.request(ohlcvReq).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CgError);
    expect((err as CgError).kind).toBe("rate_limited");
    expect((err as CgError).status).toBe(429);
    expect((err as CgError).attempts).toBe(4);
    expect(seen).toHaveLength(4);
    expect(waits).toEqual([500, 1000, 2000]);
  });

  it("retries network errors and timeouts", async () => {
    const { c, seen } = client(["network-error", "network-error"]);
    await c.request(ohlcvReq);
    expect(seen).toHaveLength(3);
    const { c: c2 } = client(["network-error", "network-error", "network-error", "network-error"]);
    await expect(c2.request(ohlcvReq)).rejects.toMatchObject({ kind: "network", attempts: 4 });
  });

  it("does not retry 401 / 403 (attack: revoked or wrong key) and never puts the key in the error", async () => {
    for (const status of [401, 403]) {
      const { c, seen } = client([{ status, body: JSON.stringify({ status: { error_code: 10002, error_message: "Invalid API key" } }) }]);
      const err = (await c.request(ohlcvReq).catch((e: unknown) => e)) as CgError;
      expect(err).toBeInstanceOf(CgError);
      expect(err.kind).toBe("auth");
      expect(seen).toHaveLength(1);
      expect(err.message).not.toContain(FAKE_KEY);
      expect(JSON.stringify(err)).not.toContain(FAKE_KEY);
    }
  });

  it("does not retry other 4xx (unknown pool) and flags non-JSON 200 bodies", async () => {
    const { c, seen } = client([{ status: 404, body: '{"errors":[{"status":"404"}]}' }]);
    await expect(c.request(ohlcvReq)).rejects.toMatchObject({ kind: "client", status: 404 });
    expect(seen).toHaveLength(1);
    const { c: c2 } = client([{ status: 200, body: "<html>maintenance</html>" }]);
    await expect(c2.request(ohlcvReq)).rejects.toMatchObject({ kind: "invalid_body" });
  });

  it("parses Retry-After in seconds and as an HTTP date", () => {
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter("Thu, 03 Dec 2026 12:00:10 GMT", Date.parse("2026-12-03T12:00:00Z"))).toBe(10_000);
    expect(parseRetryAfter("soon")).toBeNull();
    expect(parseRetryAfter(null)).toBeNull();
  });
});

describe("configuration from the environment", () => {
  it("has no client without a key and never exposes the key", () => {
    expect(cgClientFromEnv({})).toBeNull();
    expect(cgClientFromEnv({ COINGECKO_PRO_API_KEY: "   " })).toBeNull();
    expect(hasCoinGeckoKey({ COINGECKO_PRO_API_KEY: FAKE_KEY })).toBe(true);
    const c = cgClientFromEnv({ COINGECKO_PRO_API_KEY: FAKE_KEY, COINGECKO_PLAN: "demo" });
    expect(c?.plan).toBe("demo");
    expect(JSON.stringify(c)).not.toContain(FAKE_KEY);
    expect(inspect(c, { depth: 10, showHidden: true })).not.toContain(FAKE_KEY);
    expect(() => new CgClient({ apiKey: "" })).toThrow(CgError);
  });
});
