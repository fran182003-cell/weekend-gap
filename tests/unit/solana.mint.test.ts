import { describe, expect, it } from "vitest";
import { CUSTOM_RPC_LABEL, DataSource, httpRpcTransport } from "@/lib/data/source";
import { TOKEN_2022_PROGRAM_ID } from "@/lib/solana/address";
import { effectiveMultiplier, mintFlagsFromAccount, MintFlagsError, readMintFlags } from "@/lib/solana/mint";
import { parseMintAccountValue, RpcResponseError, rpcCalls } from "@/lib/solana/rpc";
import { fakeFetch } from "./cg-helpers";
import { MINT_SLOT, SPY_SCHEDULE } from "./samples";
import { deepClone, MINTS, NOW, snapshotSource, sampleJson, sampleSnapshot, spyReader, SAMPLE_WALLET, withData } from "./solana-helpers";

type MintBody = { result: { value: { owner: string; data: { parsed: { info: { extensions: { extension: string; state: Record<string, unknown> }[] } } } } } };

const SPY_TS = SPY_SCHEDULE.effective; // 2026-09-01T00:00:00Z (invented)

describe("rpcCalls: the requests the recorder stores", () => {
  it("getAccountInfo(mint, jsonParsed) is found in the recorded snapshot", () => {
    const c = rpcCalls.mintAccount(MINTS.SPYx);
    expect(sampleSnapshot.findRpc(c.method, c.params)?.id).toBe("mint-SPYx");
  });

  it("getTokenAccountsByOwner is filtered by mint, never by programId", () => {
    const c = rpcCalls.tokenAccountsByMint(SAMPLE_WALLET, MINTS.SPYx);
    expect(c.params[1]).toEqual({ mint: MINTS.SPYx });
    expect(JSON.stringify(c.params)).not.toContain("programId");
    expect(sampleSnapshot.findRpc(c.method, c.params)?.id).toBe("accounts-SPYx");
  });

  it("refuses to build a call with an invalid address", () => {
    expect(() => rpcCalls.mintAccount("not-an-address")).toThrow();
    expect(() => rpcCalls.tokenAccountsByMint(MINTS.SPYx, "x".repeat(44))).toThrow();
  });
});

describe("effective Scaled UI Amount multiplier", () => {
  const cfg = { multiplier: 1.01, newMultiplier: 1.02, newMultiplierEffectiveTimestamp: SPY_TS };

  it("is `multiplier` before the timestamp and `newMultiplier` from the timestamp on", () => {
    expect(effectiveMultiplier(cfg, SPY_TS - 1)).toEqual({ value: 1.01, field: "multiplier" });
    expect(effectiveMultiplier(cfg, SPY_TS)).toEqual({ value: 1.02, field: "newMultiplier" });
    expect(effectiveMultiplier(cfg, SPY_TS + 86_400)).toEqual({ value: 1.02, field: "newMultiplier" });
  });

  it("matches the RPC: SPYx uiAmount / amount of a recorded account is the new multiplier, not the `multiplier` field", () => {
    const body = sampleJson<{ result: { value: { account: { data: { parsed: { info: { tokenAmount: { amount: string; uiAmountString: string } } } } } }[] } }>(
      "accounts-SPYx",
    );
    const { amount, uiAmountString } = body.result.value[0].account.data.parsed.info.tokenAmount;
    const ratio = Number(uiAmountString) / (Number(amount) / 1e8);
    expect(ratio).toBeCloseTo(1.02, 9);
    expect(Math.abs(ratio - 1.01)).toBeGreaterThan(1e-3);
  });
});

describe("mint flags from sample xStocks mints", () => {
  it("SPYx: Token-2022 with permanent delegate, freeze authority, pausable (not paused) and multiplier in force", async () => {
    const { flags, receipt, origin } = await readMintFlags(snapshotSource(), MINTS.SPYx, { now: NOW });
    expect(origin).toBe("snapshot");
    expect(receipt).toMatchObject({ source: "solana-rpc", endpoint: "getAccountInfo", origin: "snapshot", slot: MINT_SLOT });
    expect(flags).toMatchObject({
      mint: MINTS.SPYx,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      isToken2022: true,
      decimals: 8,
      freezeAuthority: "JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs",
      permanentDelegate: "5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq",
      pausable: { authority: "JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs", paused: false },
      defaultAccountState: "initialized",
      transferHook: { authority: "5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq", programId: null },
      metadata: { symbol: "SPYx", name: "SPYx sample" },
      risk: { paused: false, canPause: true, canFreeze: true, canSeize: true, newAccountsFrozen: false, hasTransferHook: false, multiplierChangePending: false },
    });
    expect(flags.scaledUiAmount).toMatchObject({
      multiplier: 1.01,
      newMultiplier: 1.02,
      newMultiplierEffectiveAt: "2026-09-01T00:00:00.000Z",
      effectiveMultiplier: 1.02,
      effectiveField: "newMultiplier",
      pendingChange: false,
    });
    expect(flags.extensions).toEqual([
      "metadataPointer",
      "permanentDelegate",
      "defaultAccountState",
      "scaledUiAmountConfig",
      "pausableConfig",
      "confidentialTransferMint",
      "transferHook",
      "tokenMetadata",
    ]);
  });

  it("before the effective time the change is flagged as pending (risk 12 warning)", async () => {
    const { flags } = await readMintFlags(snapshotSource(), MINTS.SPYx, { now: (SPY_TS - 3600) * 1000 });
    expect(flags.scaledUiAmount).toMatchObject({ effectiveMultiplier: 1.01, effectiveField: "multiplier", pendingChange: true });
    expect(flags.risk.multiplierChangePending).toBe(true);
  });

  it("TSLAx has multiplier 1 and nothing pending", async () => {
    const { flags } = await readMintFlags(snapshotSource(), MINTS.TSLAx, { now: NOW });
    expect(flags.scaledUiAmount).toMatchObject({ effectiveMultiplier: 1, pendingChange: false });
  });

  it("a paused mint and default-frozen accounts are flagged", () => {
    const body = deepClone(sampleJson<MintBody>("mint-SPYx"));
    const exts = body.result.value.data.parsed.info.extensions;
    exts.find((e) => e.extension === "pausableConfig")!.state.paused = true;
    exts.find((e) => e.extension === "defaultAccountState")!.state.accountState = "frozen";
    const flags = mintFlagsFromAccount(MINTS.SPYx, parseMintAccountValue(body.result.value, MINTS.SPYx), NOW / 1000);
    expect(flags.risk).toMatchObject({ paused: true, canPause: true, newAccountsFrozen: true });
  });

  it("caches the mint for 10 minutes when read live (one RPC request for two reads)", async () => {
    const rpc = fakeFetch();
    const ds = new DataSource({
      mode: "auto",
      client: null,
      snapshot: sampleSnapshot,
      rpc: httpRpcTransport({ url: "https://rpc.example.invalid/", label: CUSTOM_RPC_LABEL, fetch: rpc.fetch }),
    });
    const a = await readMintFlags(ds, MINTS.NVDAx, { now: NOW });
    const b = await readMintFlags(ds, MINTS.NVDAx, { now: NOW });
    expect(a.origin).toBe("live");
    expect(a.receipt.via).toBe(CUSTOM_RPC_LABEL);
    expect(b.receipt.sha256).toBe(a.receipt.sha256);
    expect(rpc.seen).toHaveLength(1);
    expect(rpc.seen[0].body).toMatchObject({ method: "getAccountInfo", params: [MINTS.NVDAx, { encoding: "jsonParsed", commitment: "confirmed" }] });
  });
});

describe("mint flags: tampered or wrong accounts are rejected", () => {
  it("an account not owned by a token program (e.g. a system account passed as a mint)", async () => {
    const { reader } = spyReader(snapshotSource(), {
      rpc: async (_m, _p, next) => {
        const res = await next();
        const body = deepClone(res.data as MintBody);
        body.result.value.owner = "11111111111111111111111111111111";
        return withData(res, body);
      },
    });
    await expect(readMintFlags(reader, MINTS.SPYx, { now: NOW })).rejects.toThrow(RpcResponseError);
  });

  it("a missing account (value null)", async () => {
    const { reader } = spyReader(snapshotSource(), {
      rpc: async (_m, _p, next) => withData(await next(), { jsonrpc: "2.0", result: { context: { slot: 1 }, value: null } }),
    });
    await expect(readMintFlags(reader, MINTS.SPYx, { now: NOW })).rejects.toThrow(/not found/);
  });

  it("a token account where a mint was expected", async () => {
    const tokenAccount = sampleJson<{ result: { value: { account: unknown }[] } }>("accounts-SPYx").result.value[0].account;
    const { reader } = spyReader(snapshotSource(), {
      rpc: async (_m, _p, next) => withData(await next(), { jsonrpc: "2.0", result: { context: { slot: 1 }, value: tokenAccount } }),
    });
    await expect(readMintFlags(reader, MINTS.SPYx, { now: NOW })).rejects.toThrow(RpcResponseError);
  });

  it("a non-numeric or non-positive multiplier", () => {
    for (const bad of ["abc", "0", "-1", ""]) {
      const body = deepClone(sampleJson<MintBody>("mint-SPYx"));
      body.result.value.data.parsed.info.extensions.find((e) => e.extension === "scaledUiAmountConfig")!.state.newMultiplier = bad;
      expect(() => mintFlagsFromAccount(MINTS.SPYx, parseMintAccountValue(body.result.value, MINTS.SPYx), NOW / 1000)).toThrow(MintFlagsError);
    }
  });
});
