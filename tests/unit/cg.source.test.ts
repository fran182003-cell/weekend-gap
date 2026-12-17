import { afterEach, describe, expect, it } from "vitest";
import { CgClient, CgError } from "@/lib/cg/client";
import { cgEndpoints } from "@/lib/cg/endpoints";
import { loadSnapshot } from "@/lib/data/snapshot";
import { universeRequests } from "@/lib/data/universe";
import {
  CUSTOM_RPC_LABEL,
  DataSource,
  dataSourceFromEnv,
  DataUnavailableError,
  getDataSource,
  httpRpcTransport,
  parseDataMode,
  PUBLIC_RPC_LABEL,
  resetDataSource,
  type DataMode,
} from "@/lib/data/source";
import { countingLimiter, FAKE_KEY, fakeFetch, fakeSleep, type Scripted } from "./cg-helpers";
import { MINT_SLOT, ohlcvReq, SAMPLE_DIR, sampleEntry } from "./samples";

const snapshot = loadSnapshot(SAMPLE_DIR);
const TSLA_MINT = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const RPC_PARAMS = [TSLA_MINT, { encoding: "jsonParsed", commitment: "confirmed" }];
const ohlcvSha = sampleEntry("ohlcv").sha256;

function source(mode: DataMode, opts: { key?: boolean; cgScript?: Scripted[]; rpcScript?: Scripted[]; rpc?: boolean; snap?: boolean; ttl?: number } = {}) {
  const cgFetch = fakeFetch(opts.cgScript);
  const rpcFetch = fakeFetch(opts.rpcScript);
  const client =
    opts.key === false
      ? null
      : new CgClient({ apiKey: FAKE_KEY, fetch: cgFetch.fetch, sleep: fakeSleep().sleep, limiter: countingLimiter().limiter });
  const ds = new DataSource({
    mode,
    client,
    snapshot: opts.snap === false ? null : snapshot,
    rpc: opts.rpc === false ? null : httpRpcTransport({ url: "https://rpc.example.invalid/?api-key=secret-rpc-key", label: CUSTOM_RPC_LABEL, fetch: rpcFetch.fetch }),
    cgCacheTtlMs: opts.ttl ?? 0,
  });
  return { ds, cgSeen: cgFetch.seen, rpcSeen: rpcFetch.seen };
}

afterEach(() => resetDataSource());

describe("DataSource: CoinGecko", () => {
  it("auto + key: serves live data with a live receipt", async () => {
    const { ds, cgSeen } = source("auto");
    const r = await ds.cg(ohlcvReq);
    expect(r.origin).toBe("live");
    expect(r.fallback).toBeNull();
    expect(r.receipt.origin).toBe("live");
    expect(r.receipt.sha256).toBe(ohlcvSha);
    expect(cgSeen).toHaveLength(1);
    expect(ds.status()).toMatchObject({ requested: "auto", effective: "live", hasKey: true, plan: "pro", fallbackReason: null, snapshotDate: "2026-12-03" });
  });

  it("auto without key: snapshot for everything, labelled no_key, no request sent", async () => {
    const { ds, cgSeen } = source("auto", { key: false });
    const r = await ds.cg(ohlcvReq);
    expect(r).toMatchObject({ origin: "snapshot", fallback: "no_key" });
    expect(r.receipt).toMatchObject({ origin: "snapshot", sha256: ohlcvSha, snapshot_date: "2026-12-03" });
    expect(cgSeen).toHaveLength(0);
    expect(ds.status()).toMatchObject({ effective: "snapshot", fallbackReason: "no_key", hasKey: false });
  });

  it("auto + revoked key (401, attack/expiry): falls back and stays on the snapshot", async () => {
    const { ds, cgSeen } = source("auto", { cgScript: [{ status: 401 }] });
    const r1 = await ds.cg(ohlcvReq);
    expect(r1).toMatchObject({ origin: "snapshot", fallback: "auth_failed" });
    const r2 = await ds.cg(universeRequests.rwa("tesla"));
    expect(r2).toMatchObject({ origin: "snapshot", fallback: "auth_failed" });
    expect(cgSeen).toHaveLength(1); // sticky: no second call with a dead key
    expect(ds.status()).toMatchObject({ effective: "snapshot", fallbackReason: "auth_failed" });
  });

  it("auto + rate limit after retries: snapshot for that request only", async () => {
    const limited: Scripted[] = Array.from({ length: 4 }, () => ({ status: 429 }));
    const { ds, cgSeen } = source("auto", { cgScript: limited });
    const r = await ds.cg(ohlcvReq);
    expect(r).toMatchObject({ origin: "snapshot", fallback: "rate_limited" });
    expect(cgSeen).toHaveLength(4);
    expect(ds.status().effective).toBe("live"); // not sticky
    expect(ds.status().lastFallback?.reason).toBe("rate_limited");
    const r2 = await ds.cg(ohlcvReq);
    expect(r2.origin).toBe("live");
  });

  it("auto + outage on a request that is not recorded: the live error surfaces", async () => {
    const down: Scripted[] = Array.from({ length: 4 }, () => ({ status: 503 }));
    const { ds } = source("auto", { cgScript: down });
    await expect(ds.cg(cgEndpoints.pool("So11111111111111111111111111111111111111112"))).rejects.toMatchObject({ kind: "upstream" });
  });

  it("live mode never falls back: 401 and missing key are errors", async () => {
    const { ds } = source("live", { cgScript: [{ status: 401 }] });
    await expect(ds.cg(ohlcvReq)).rejects.toBeInstanceOf(CgError);
    const { ds: noKey } = source("live", { key: false });
    await expect(noKey.cg(ohlcvReq)).rejects.toMatchObject({ kind: "no_key" });
  });

  it("snapshot mode never calls the API, even with a key", async () => {
    const { ds, cgSeen } = source("snapshot");
    const r = await ds.cg(ohlcvReq);
    expect(r).toMatchObject({ origin: "snapshot", fallback: null });
    expect(cgSeen).toHaveLength(0);
    expect(ds.status()).toMatchObject({ effective: "snapshot", hasKey: false, fallbackReason: null });
    await expect(ds.cg(cgEndpoints.rwa("not-recorded"))).rejects.toMatchObject({ reason: "not_in_snapshot" });
    const { ds: empty } = source("snapshot", { snap: false });
    await expect(empty.cg(ohlcvReq)).rejects.toBeInstanceOf(DataUnavailableError);
  });

  it("caches live responses for the TTL", async () => {
    const { ds, cgSeen } = source("auto", { ttl: 60_000 });
    await ds.cg(ohlcvReq);
    await ds.cg(ohlcvReq);
    expect(cgSeen).toHaveLength(1);
  });
});

describe("DataSource: Solana RPC (read-only, snapshot fallback)", () => {
  it("live RPC: receipt with method, params, slot and a label instead of the URL", async () => {
    const { ds, rpcSeen } = source("auto");
    const r = await ds.rpc<{ result: { value: { owner: string } } }>("getAccountInfo", RPC_PARAMS);
    expect(r.origin).toBe("live");
    expect(r.data.result.value.owner).toBe("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
    expect(r.receipt).toMatchObject({
      source: "solana-rpc",
      endpoint: "getAccountInfo",
      params: { method: "getAccountInfo", params: RPC_PARAMS },
      slot: MINT_SLOT,
      via: CUSTOM_RPC_LABEL,
      sha256: sampleEntry("mint-TSLAx").sha256,
    });
    expect(JSON.stringify(r.receipt)).not.toContain("secret-rpc-key");
    expect(rpcSeen[0].body).toMatchObject({ jsonrpc: "2.0", method: "getAccountInfo" });
  });

  it.each([
    [{ status: 429 } as Scripted, "rpc_rate_limited"],
    ["timeout" as Scripted, "rpc_timeout"],
    ["network-error" as Scripted, "rpc_network_error"],
    [{ status: 502 } as Scripted, "rpc_http_error"],
    [{ status: 200, body: '{"jsonrpc":"2.0","error":{"code":-32005,"message":"busy"},"id":1}' } as Scripted, "rpc_error"],
  ])("falls back to the recorded response on %o → %s", async (scripted, reason) => {
    const { ds } = source("auto", { rpcScript: [scripted] });
    const r = await ds.rpc("getAccountInfo", RPC_PARAMS);
    expect(r).toMatchObject({ origin: "snapshot", fallback: reason });
    expect(r.receipt).toMatchObject({ origin: "snapshot", slot: MINT_SLOT });
  });

  it("snapshot mode and no RPC: recorded data, no network", async () => {
    const { ds, rpcSeen } = source("snapshot");
    expect(await ds.rpc("getAccountInfo", RPC_PARAMS)).toMatchObject({ origin: "snapshot", fallback: null });
    expect(rpcSeen).toHaveLength(0);
    const { ds: noRpc } = source("auto", { rpc: false });
    expect(await noRpc.rpc("getAccountInfo", RPC_PARAMS)).toMatchObject({ origin: "snapshot", fallback: "rpc_disabled" });
  });

  it("refuses non-read methods (attack: sendTransaction through the data source)", async () => {
    const { ds, rpcSeen } = source("auto");
    await expect(ds.rpc("sendTransaction", ["AQAB"])).rejects.toMatchObject({ reason: "rpc_method_not_allowed" });
    await expect(ds.rpc("requestAirdrop", [TSLA_MINT, 1])).rejects.toBeInstanceOf(DataUnavailableError);
    expect(rpcSeen).toHaveLength(0);
  });

  it("an RPC failure on an unrecorded call is reported as unavailable, with the live reason", async () => {
    const { ds } = source("auto", { rpcScript: [{ status: 429 }] });
    await expect(ds.rpc("getAccountInfo", ["11111111111111111111111111111111", { encoding: "jsonParsed" }])).rejects.toMatchObject({
      reason: "not_in_snapshot",
      fallback: "rpc_rate_limited",
    });
  });
});

describe("configuration from the environment", () => {
  it("parses DATA_MODE with auto as default", () => {
    expect(parseDataMode("LIVE")).toBe("live");
    expect(parseDataMode("snapshot")).toBe("snapshot");
    expect(parseDataMode(undefined)).toBe("auto");
    expect(parseDataMode("bogus")).toBe("auto");
  });

  it("builds the source from env: snapshot dir, public RPC by default, no key → snapshot", () => {
    const ds = dataSourceFromEnv({ SNAPSHOT_DIR: SAMPLE_DIR });
    expect(ds.status()).toMatchObject({
      requested: "auto",
      effective: "snapshot",
      fallbackReason: "no_key",
      snapshotDate: "2026-12-03",
      solana: { rpc: "public", label: PUBLIC_RPC_LABEL },
    });
    const custom = dataSourceFromEnv({ SNAPSHOT_DIR: SAMPLE_DIR, SOLANA_RPC_URL: "https://rpc.example.invalid/?api-key=x", COINGECKO_PRO_API_KEY: FAKE_KEY });
    expect(custom.status()).toMatchObject({ effective: "live", hasKey: true, solana: { rpc: "custom" } });
    expect(JSON.stringify(custom.status())).not.toContain(FAKE_KEY);
    expect(JSON.stringify(custom.status())).not.toContain("api-key=x");
    const snap = dataSourceFromEnv({ DATA_MODE: "snapshot", SNAPSHOT_DIR: SAMPLE_DIR, COINGECKO_PRO_API_KEY: FAKE_KEY });
    expect(snap.status()).toMatchObject({ effective: "snapshot", hasKey: false, solana: { rpc: "none" } });
    expect(dataSourceFromEnv({ SNAPSHOT_DIR: "data/nowhere" }).status().snapshotDate).toBeNull();
  });

  it("getDataSource is a process-wide singleton", () => {
    expect(getDataSource()).toBe(getDataSource());
  });
});
