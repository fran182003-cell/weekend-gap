// Abuse limits of /api/wallet (security review M1) and the wallet read without a CoinGecko key (correction 7).
// No network: RPC answers are the invented samples of samples.ts, served by a fake transport.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { GET } from "@/app/api/wallet/[address]/route";
import { CgError } from "@/lib/cg/client";
import type { CgRequest } from "@/lib/cg/endpoints";
import { LimiterBusyError, SlidingWindowLimiter } from "@/lib/cg/limiter";
import { DataSource, DataUnavailableError, PUBLIC_RPC_LABEL, resetDataSource, type RpcTransport } from "@/lib/data/source";
import { readWalletHoldings, tokenPoolsRequest } from "@/lib/solana/holdings";
import { WALLET_UNIVERSE } from "@/lib/solana/universe";
import { exposureFromHoldings, isRpcWithRecordedPrices } from "@/lib/wallet/exposure";
import { ClientRateLimiter, DailyBudget, clientKey, groupIpv6, gatedReader, resetWalletLimits, walletLimitsFromEnv } from "@/lib/wallet/limits";
import { parseWalletRpc, walletReadPlan } from "@/lib/wallet/reader";
import { NOW, sampleSnapshot, spyReader, SAMPLE_WALLET } from "./solana-helpers";
import { SAMPLE_DIR } from "./samples";

function clock(start = 0) {
  const state = { t: start };
  return { state, now: () => state.t, sleep: async (ms: number) => void (state.t += ms) };
}

describe("SlidingWindowLimiter bounds", () => {
  it("turns callers away beyond maxQueue instead of queueing them", async () => {
    const c = clock();
    // A sleep that never resolves on its own: callers stay queued.
    let release: () => void = () => {};
    const limiter = new SlidingWindowLimiter({ limit: 1, windowMs: 1000, maxQueue: 2, now: c.now, sleep: () => new Promise<void>((r) => (release = r)) });
    await limiter.acquire(); // takes the only slot
    const second = limiter.acquire(); // waits
    const third = limiter.acquire(); // waits (queue = 2)
    await expect(limiter.acquire()).rejects.toBeInstanceOf(LimiterBusyError);
    expect(limiter.queued()).toBe(2);
    c.state.t = 1000;
    release();
    await second;
    c.state.t = 2000;
    release();
    await third;
    expect(limiter.queued()).toBe(0);
  });

  it("rejects a caller whose wait would exceed maxWaitMs, and the next caller still gets served", async () => {
    const c = clock();
    const limiter = new SlidingWindowLimiter({ limit: 2, windowMs: 60_000, maxWaitMs: 5_000, now: c.now, sleep: c.sleep });
    await limiter.acquire();
    await limiter.acquire();
    await expect(limiter.acquire()).rejects.toMatchObject({ name: "LimiterBusyError", reason: "wait_too_long" });
    c.state.t = 58_000; // the first slot frees in 2 s: within the bound
    await limiter.acquire();
    expect(c.state.t).toBe(60_000);
  });

  it("rejects nonsensical bounds", () => {
    expect(() => new SlidingWindowLimiter({ maxQueue: 0 })).toThrow(RangeError);
    expect(() => new SlidingWindowLimiter({ maxWaitMs: -1 })).toThrow(RangeError);
  });
});

describe("per-client limit", () => {
  it("allows `limit` reads per minute per client, then answers with a Retry-After", () => {
    const c = clock(1_000_000);
    const l = new ClientRateLimiter({ limit: 3, now: c.now });
    for (let i = 0; i < 3; i++) expect(l.check("a").allowed).toBe(true);
    expect(l.check("a")).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect(l.check("b").allowed).toBe(true); // other clients are not affected
    c.state.t += 60_001;
    expect(l.check("a").allowed).toBe(true);
  });

  it("keeps a bounded number of clients in memory", () => {
    const l = new ClientRateLimiter({ limit: 1, maxClients: 2 });
    l.check("a");
    l.check("b");
    l.check("c"); // evicts "a"
    expect(l.check("a").allowed).toBe(true);
  });

  it("client key from x-real-ip, else the first x-forwarded-for entry, else unknown", () => {
    expect(clientKey(new Headers({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1" }))).toBe("203.0.113.7");
    expect(clientKey(new Headers({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" }))).toBe("198.51.100.1");
    expect(clientKey(new Headers())).toBe("unknown");
    expect(clientKey(new Headers({ "x-real-ip": "x".repeat(500) }))).toHaveLength(64);
  });

  it("limits from the environment, with defaults for missing or bad values", () => {
    expect(walletLimitsFromEnv({}).perClient.limit).toBe(10);
    expect(walletLimitsFromEnv({ WALLET_RATE_LIMIT_PER_MIN: "3" }).perClient.limit).toBe(3);
    expect(walletLimitsFromEnv({ WALLET_RATE_LIMIT_PER_MIN: "-1" }).perClient.limit).toBe(10);
    const g = walletLimitsFromEnv({ WALLET_CG_DAILY_BUDGET: "7" }).gate;
    expect(g.daily.limit).toBe(7);
    expect([g.limiter.limit, g.limiter.maxQueue, g.limiter.maxWaitMs]).toEqual([60, 20, 5000]);
  });
});

describe("daily budget", () => {
  it("counts per UTC day", () => {
    const c = clock(Date.parse("2026-12-05T23:59:00Z"));
    const b = new DailyBudget({ limit: 2, now: c.now });
    expect([b.take(), b.take(), b.take()]).toEqual([true, true, false]);
    c.state.t = Date.parse("2026-12-06T00:00:01Z");
    expect(b.take()).toBe(true);
  });
});

describe("wallet gate in front of CoinGecko", () => {
  const poolsReq: CgRequest = tokenPoolsRequest(WALLET_UNIVERSE[0].mint);

  function liveLikeSource(calls: CgRequest[]) {
    return {
      snapshot: () => sampleSnapshot,
      rpc: async () => {
        throw new Error("not used");
      },
      cg: async (req: CgRequest) => {
        calls.push(req);
        return { data: {}, receipt: { source: "coingecko", endpoint: req.endpoint, params: {}, fetched_at: "x", sha256: "0", bytes: 0, status: 200, origin: "live" }, origin: "live", fallback: null };
      },
    } as unknown as Pick<DataSource, "cg" | "rpc" | "snapshot">;
  }

  it("passes calls through while the budget lasts, then answers recorded requests from the snapshot (rate_limited)", async () => {
    const calls: CgRequest[] = [];
    const gate = { limiter: new SlidingWindowLimiter({ limit: 100 }), daily: new DailyBudget({ limit: 1 }) };
    const reader = gatedReader(liveLikeSource(calls), gate);
    const recorded = sampleSnapshot.lookup("coingecko", poolsReq.endpoint, poolsReq.params);
    expect(recorded, "the samples have the pools of the universe").not.toBeNull();
    expect((await reader.cg(poolsReq)).origin).toBe("live");
    const second = await reader.cg(poolsReq);
    expect(second).toMatchObject({ origin: "snapshot", fallback: "rate_limited" });
    expect(calls).toHaveLength(1);
  });

  it("an unrecorded request over the budget fails as rate_limited (no live call)", async () => {
    const calls: CgRequest[] = [];
    const gate = { limiter: new SlidingWindowLimiter({ limit: 100 }), daily: new DailyBudget({ limit: 0 }) };
    const reader = gatedReader(liveLikeSource(calls), gate);
    await expect(reader.cg({ endpoint: "/onchain/wallets/x/balances", params: {} })).rejects.toMatchObject({ name: "CgError", kind: "rate_limited" });
    expect(calls).toHaveLength(0);
  });

  it("a full wallet limiter turns calls away instead of queueing them", async () => {
    const calls: CgRequest[] = [];
    const gate = { limiter: new SlidingWindowLimiter({ limit: 1, maxWaitMs: 0 }), daily: new DailyBudget({ limit: 100 }) };
    const reader = gatedReader(liveLikeSource(calls), gate);
    await reader.cg(poolsReq);
    await expect(reader.cg({ endpoint: "/onchain/wallets/x/balances", params: {} })).rejects.toBeInstanceOf(CgError);
    expect(calls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Which source reads a wallet
// ---------------------------------------------------------------------------------------------------------------

describe("walletReadPlan", () => {
  const gate = walletLimitsFromEnv({}).gate;

  it("WALLET_RPC: live unless 'off'", () => {
    expect(parseWalletRpc(undefined)).toBe("live");
    expect(parseWalletRpc(" OFF ")).toBe("off");
  });

  it("snapshot mode: a companion source with the public RPC (no call is made here), unless WALLET_RPC=off", () => {
    const ds = new DataSource({ mode: "snapshot", client: null, snapshot: sampleSnapshot });
    const plan = walletReadPlan(ds, gate, { WALLET_RPC: "live" });
    expect(plan.reader).not.toBe(ds);
    expect(plan.status).toMatchObject({ requested: "snapshot", effective: "snapshot", solana: { rpc: "public", label: PUBLIC_RPC_LABEL } });
    expect(walletReadPlan(ds, gate, { WALLET_RPC: "live" }).reader).toBe(plan.reader); // one companion per source
    const off = walletReadPlan(ds, gate, { WALLET_RPC: "off" });
    expect(off.reader).toBe(ds);
    expect(off.status.solana.rpc).toBe("none");
  });

  it("auto mode without a key: the main source (its RPC is already live)", () => {
    const ds = new DataSource({ mode: "auto", client: null, snapshot: sampleSnapshot, rpc: { label: PUBLIC_RPC_LABEL, call: async () => ({ status: 500, body: "" }) } });
    const plan = walletReadPlan(ds, gate, {});
    expect(plan.reader).toBe(ds);
    expect(plan.gated).toBe(false);
  });

  it("live CoinGecko: behind the wallet gate", () => {
    const fakeClient = { plan: "pro", request: async () => ({}) } as unknown as ConstructorParameters<typeof DataSource>[0]["client"];
    const ds = new DataSource({ mode: "auto", client: fakeClient, snapshot: sampleSnapshot });
    const plan = walletReadPlan(ds, gate, {});
    expect(plan.gated).toBe(true);
    expect(plan.reader).not.toBe(ds);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Correction 7: no CoinGecko key → amounts from the live RPC, values at the recorded prices
// ---------------------------------------------------------------------------------------------------------------

/** A "live" RPC that answers with the recorded bodies (the sample wallet): no network. */
function recordedRpcTransport(): RpcTransport {
  return {
    label: PUBLIC_RPC_LABEL,
    async call(method, params) {
      const hit = sampleSnapshot.lookup("solana-rpc", method, params);
      if (!hit) return { status: 200, body: JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "not recorded" } }) };
      return { status: 200, body: JSON.stringify(hit.data) };
    },
  };
}

describe("wallet without a CoinGecko key", () => {
  it("reads the amounts from the live RPC and values them at the recorded pool prices, labelled", async () => {
    const ds = new DataSource({ mode: "auto", client: null, snapshot: sampleSnapshot, rpc: recordedRpcTransport(), now: () => NOW });
    // The samples have CoinGecko balances for this wallet: hide them.
    const { reader } = spyReader(ds, {
      cg: async (req, next) => {
        if (req.endpoint.includes("/wallets/")) throw new DataUnavailableError("not_in_snapshot", req.endpoint, "no_key");
        return next();
      },
    });
    const h = await readWalletHoldings(reader, SAMPLE_WALLET, { universe: WALLET_UNIVERSE, now: NOW });
    expect(h.available).toBe(true);
    expect(h.sources.coingecko.status).toBe("unavailable");
    expect(h.sources.rpc.origin).toBe("live");
    expect(h.positions.length).toBeGreaterThan(0);
    for (const p of h.positions) {
      expect(p.amountSource).toBe("rpc");
      expect(p.check).toBe("rpc_only");
      expect(p.price).toMatchObject({ source: "coingecko_token_pools", origin: "snapshot" });
      expect(p.valueUsd).toBeGreaterThan(0);
    }
    const view = exposureFromHoldings(h);
    expect(isRpcWithRecordedPrices(view)).toBe(true);
    expect(view.prices.origin).toBe("snapshot");
    expect(view.positions[0].priceRecordedAt).toMatch(/^2026-/);
    expect(view.positions[0].priceSource).toMatch(/recorded .* \(not today's price\)/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Route: 429 per client
// ---------------------------------------------------------------------------------------------------------------

describe("GET /api/wallet/[address] per-client limit", () => {
  const saved = { DATA_MODE: process.env.DATA_MODE, SNAPSHOT_DIR: process.env.SNAPSHOT_DIR, WALLET_RATE_LIMIT_PER_MIN: process.env.WALLET_RATE_LIMIT_PER_MIN };

  beforeAll(() => {
    process.env.DATA_MODE = "snapshot";
    process.env.SNAPSHOT_DIR = SAMPLE_DIR;
    process.env.WALLET_RATE_LIMIT_PER_MIN = "2";
    resetDataSource();
    resetWalletLimits();
  });

  afterEach(() => resetWalletLimits());

  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetDataSource();
    resetWalletLimits();
  });

  function call(ip: string) {
    const address = "11111111111111111111111111111111";
    return GET(new Request(`http://localhost/api/wallet/${address}`, { headers: { "x-real-ip": ip } }), { params: Promise.resolve({ address }) });
  }

  it("answers 429 with Retry-After once a client goes over the limit; other clients still pass", async () => {
    expect((await call("203.0.113.1")).status).toBe(404);
    expect((await call("203.0.113.1")).status).toBe(404);
    const limited = await call("203.0.113.1");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await limited.json()).toMatchObject({ error: "rate_limited" });
    expect((await call("203.0.113.2")).status).toBe(404);
  });
});

// v3 #9 (security B1): spending the global ceiling must not lock out a new legitimate client with a 429 that blames "this connection".
describe("GET /api/wallet/[address] when the global ceiling is spent", () => {
  const keys = ["DATA_MODE", "SNAPSHOT_DIR", "WALLET_RATE_LIMIT_PER_MIN", "WALLET_GLOBAL_RATE_LIMIT_PER_MIN", "WALLET_RPC"] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

  beforeAll(() => {
    process.env.DATA_MODE = "snapshot";
    process.env.SNAPSHOT_DIR = SAMPLE_DIR;
    process.env.WALLET_RPC = "off";
    process.env.WALLET_RATE_LIMIT_PER_MIN = "10";
    process.env.WALLET_GLOBAL_RATE_LIMIT_PER_MIN = "5";
    resetDataSource();
    resetWalletLimits();
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetDataSource();
    resetWalletLimits();
  });

  function call(ip: string) {
    const address = "11111111111111111111111111111111";
    return GET(new Request(`http://localhost/api/wallet/${address}`, { headers: { "x-real-ip": ip } }), { params: Promise.resolve({ address }) });
  }

  it("125 requests from 125 IPs, then a new client: 503 server_busy for everyone, never a 429 'from this connection'", async () => {
    const statuses = new Map<number, number>();
    for (let i = 0; i < 125; i++) {
      const r = await call(`198.51.100.${i + 1}`);
      statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
    }
    expect(statuses.get(429) ?? 0).toBe(0);
    const fresh = await call("8.8.8.8");
    expect(fresh.status).toBe(503);
    const body = await fresh.json();
    expect(body).toMatchObject({ error: "server_busy" });
    expect(body.message).toMatch(/busy .* for everyone, not just you/);
    expect(body.message).not.toMatch(/this connection/);
    expect(Number(fresh.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("IPv6 grouping and the global ceiling", () => {
  it("groups IPv6 by /64, leaves IPv4 alone", () => {
    expect(groupIpv6("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(groupIpv6("2001:db8:1:2:1::9")).toBe("2001:db8:1:2::/64");
    expect(groupIpv6("2001:DB8::1")).toBe("2001:db8:0:0::/64");
    expect(groupIpv6("203.0.113.7")).toBe("203.0.113.7");
    expect(groupIpv6("::ffff:203.0.113.7")).toBe("::ffff:203.0.113.7");
    expect(clientKey(new Headers({ "x-real-ip": "2001:db8:1:2:ffff::1" }))).toBe(clientKey(new Headers({ "x-real-ip": "2001:db8:1:2::2" })));
  });

  it("has a global limiter of its own, configurable", () => {
    expect(walletLimitsFromEnv({}).global.limit).toBe(120);
    expect(walletLimitsFromEnv({ WALLET_GLOBAL_RATE_LIMIT_PER_MIN: "5" }).global.limit).toBe(5);
  });
});
