/**
 * B9 #4: what a pasted address is, before its balances are read. The RPC answers are fake but shaped like the real
 * `getAccountInfo` responses read on 2026-12-07 (the NVDAx/USDC Raydium CLMM pool: owner CAMMCzo5…, 1544 bytes, not
 * executable; the Raydium CLMM program: executable, 36 bytes). No network.
 */
import { describe, expect, it } from "vitest";

import { DataUnavailableError, type SourceResult } from "@/lib/data/source";
import { classifyAccount, addressInfoCall, readAddressInfo, KNOWN_PROGRAMS, SYSTEM_PROGRAM_ID } from "@/lib/solana/account-kind";
import { addressNotice } from "@/lib/solana/address-notice";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/solana/address";
import { readWalletHoldings } from "@/lib/solana/holdings";
import { WALLET_UNIVERSE } from "@/lib/solana/universe";
import { MINTS, NOW, snapshotSource, spyReader, syntheticAddress, SAMPLE_WALLET } from "./solana-helpers";

const CLMM_PROGRAM = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK";
/** Stands for an NVDAx/USDC pool account (synthetic address). */
const NVDAX_POOL = syntheticAddress(11);
const SLOT = 478700826;

function fake(method: string, params: readonly unknown[], data: unknown): SourceResult<unknown> {
  return {
    data,
    origin: "live",
    fallback: null,
    receipt: {
      source: "solana-rpc",
      endpoint: method,
      params: { method, params: [...params] },
      fetched_at: "2026-12-07T19:13:00.000Z",
      sha256: "0".repeat(64),
      bytes: 100,
      status: 200,
      origin: "live",
      slot: SLOT,
      via: "test",
    },
  };
}

const envelope = (value: unknown) => ({ jsonrpc: "2.0", result: { context: { slot: SLOT }, value }, id: 1 });
const sliced = (owner: string, over: Record<string, unknown> = {}) =>
  envelope({ data: ["", "base64"], executable: false, lamports: 11647124, owner, rentEpoch: 18446744073709551615, space: 1544, ...over });

/** Fake RPC for the classification only; every other method answers from the recorded snapshot. */
function rpcAnswering(address: string, handler: (params: readonly unknown[]) => unknown | "fail") {
  return {
    rpc: async (method: string, params: readonly unknown[], next: () => Promise<SourceResult<unknown>>) => {
      const isClassification = method === "getAccountInfo" && params[0] === address;
      if (!isClassification) return next();
      const out = handler(params);
      if (out === "fail") throw new DataUnavailableError("not_in_snapshot", method, "rpc_timeout");
      return fake(method, params, out);
    },
  };
}
describe("classifyAccount", () => {
  it("pool of Raydium CLMM: owned by the program, not executable → program_account with the program's name", () => {
    const info = classifyAccount({ owner: CLMM_PROGRAM, executable: false, space: 1544, lamports: 11647124 });
    expect(info).toMatchObject({ kind: "program_account", owner: CLMM_PROGRAM, ownerLabel: "Raydium CLMM", executable: false, space: 1544 });
  });

  it("the CLMM program itself is executable → program", () => {
    expect(classifyAccount({ owner: "BPFLoaderUpgradeab1e11111111111111111111111", executable: true, space: 36, lamports: 1857402515 })).toMatchObject({ kind: "program" });
  });

  it("owned by the System Program → wallet; an account that does not exist → unfunded (both read as a wallet)", () => {
    expect(classifyAccount({ owner: SYSTEM_PROGRAM_ID, executable: false, space: 0, lamports: 5 }).kind).toBe("wallet");
    expect(classifyAccount(null).kind).toBe("unfunded");
  });

  it("a token account (Token-2022) → token_account with the wallet that owns it; a mint → mint", () => {
    const tokenOwner = syntheticAddress(7);
    const account = { owner: TOKEN_2022_PROGRAM_ID, executable: false, space: 175 };
    const parsed = { data: { parsed: { type: "account", info: { mint: MINTS.NVDAx, owner: tokenOwner } } } };
    expect(classifyAccount(account, parsed)).toMatchObject({ kind: "token_account", tokenOwner });
    expect(classifyAccount({ owner: TOKEN_PROGRAM_ID, executable: false, space: 82 }, { data: { parsed: { type: "mint", info: {} } } }).kind).toBe("mint");
    // The parsed read failed: still not a wallet.
    expect(classifyAccount(account, null).kind).toBe("program_account");
  });

  it("the table of programs has the four checked against GeckoTerminal's pools and the two Raydium ones", () => {
    expect(Object.values(KNOWN_PROGRAMS)).toEqual(expect.arrayContaining(["Raydium CLMM", "Orca Whirlpools", "Meteora DLMM", "Byreal CLMM", "Raydium AMM v4", "Raydium CPMM"]));
  });
});

describe("readAddressInfo", () => {
  it("asks for no account data: getAccountInfo with an empty data slice (read-only get* method)", () => {
    const call = addressInfoCall(NVDAX_POOL);
    expect(call.method).toBe("getAccountInfo");
    expect(call.params[1]).toMatchObject({ encoding: "base64", dataSlice: { offset: 0, length: 0 } });
  });

  it("a pool of Raydium CLMM read from the RPC", async () => {
    const { reader, calls } = spyReader(snapshotSource(), rpcAnswering(NVDAX_POOL, () => sliced(CLMM_PROGRAM)));
    const read = await readAddressInfo(reader, NVDAX_POOL);
    expect(read?.info).toMatchObject({ kind: "program_account", ownerLabel: "Raydium CLMM", source: "rpc", slot: SLOT });
    expect(read?.receipts).toHaveLength(1);
    expect(calls.rpc).toHaveLength(1);
    expect(calls.rpc.every((c) => /^get[A-Z]/.test(c.method))).toBe(true);
  });

  it("a token account: a second, parsed read gives the wallet that owns it", async () => {
    const tokenOwner = syntheticAddress(8);
    const tokenAccount = syntheticAddress(9);
    const { reader, calls } = spyReader(
      snapshotSource(),
      rpcAnswering(tokenAccount, (params) =>
        (params[1] as { encoding: string }).encoding === "jsonParsed"
          ? envelope({ owner: TOKEN_2022_PROGRAM_ID, executable: false, space: 175, data: { program: "spl-token-2022", parsed: { type: "account", info: { mint: MINTS.NVDAx, owner: tokenOwner } } } })
          : sliced(TOKEN_2022_PROGRAM_ID, { space: 175 }),
      ),
    );
    const read = await readAddressInfo(reader, tokenAccount);
    expect(read?.info).toMatchObject({ kind: "token_account", tokenOwner });
    expect(calls.rpc).toHaveLength(2);
  });

  it("no second read for anything that is not owned by a token program", async () => {
    const { reader, calls } = spyReader(snapshotSource(), rpcAnswering(NVDAX_POOL, () => sliced(SYSTEM_PROGRAM_ID, { space: 0 })));
    const read = await readAddressInfo(reader, NVDAX_POOL);
    expect(read?.info.kind).toBe("wallet");
    expect(calls.rpc).toHaveLength(1);
  });

  it("the RPC fails or answers something else: null (no warning, nothing blocked)", async () => {
    const failing = spyReader(snapshotSource(), rpcAnswering(NVDAX_POOL, () => "fail"));
    expect(await readAddressInfo(failing.reader, NVDAX_POOL)).toBeNull();
    const garbage = spyReader(snapshotSource(), rpcAnswering(NVDAX_POOL, () => ({ result: { value: { nope: true } } })));
    expect(await readAddressInfo(garbage.reader, NVDAX_POOL)).toBeNull();
  });

  it("a pool of the snapshot is recognised without any RPC read", async () => {
    const { reader, calls } = spyReader();
    const read = await readAddressInfo(reader, NVDAX_POOL, { knownPool: { name: "NVDAx / USDC", dex: "raydium-clmm" } });
    expect(calls.rpc).toHaveLength(0);
    expect(read?.info).toMatchObject({ kind: "program_account", source: "snapshot_pool", ownerLabel: "Raydium CLMM", pool: { name: "NVDAx / USDC" } });
  });
});

describe("addressNotice", () => {
  it("pool: names it, says its balances are inventory, asks for a personal wallet", () => {
    const n = addressNotice(classifyAccount({ owner: CLMM_PROGRAM, executable: false, space: 1544 }, null, SLOT, { name: "NVDAx / USDC", dex: "raydium-clmm" }));
    expect(n).toMatchObject({ kind: "program_account", inventory: true });
    expect(n?.text).toContain("NVDAx / USDC pool on Raydium CLMM");
    expect(n?.text).toContain("change with every swap");
    expect(n?.text).toContain("Paste a personal wallet");
  });

  it("other program account: says whose it is without inventing what it is", () => {
    const n = addressNotice(classifyAccount({ owner: syntheticAddress(3), executable: false, space: 100 }));
    expect(n?.text).toMatch(/owned by program /);
    expect(n?.text).not.toMatch(/pool on/);
  });

  it("program, token account (suggests its wallet) and mint", () => {
    expect(addressNotice(classifyAccount({ owner: "BPFLoaderUpgradeab1e11111111111111111111111", executable: true }))?.title).toMatch(/program/);
    const tokenOwner = syntheticAddress(7);
    const ta = addressNotice(classifyAccount({ owner: TOKEN_PROGRAM_ID, executable: false }, { data: { parsed: { type: "account", info: { owner: tokenOwner } } } }));
    expect(ta).toMatchObject({ kind: "token_account", suggestedOwner: tokenOwner, inventory: false });
    expect(addressNotice(classifyAccount({ owner: TOKEN_PROGRAM_ID, executable: false }, { data: { parsed: { type: "mint" } } }))?.kind).toBe("mint");
  });

  it("a normal wallet, an unfunded address and an unclassified one get no notice", () => {
    expect(addressNotice(classifyAccount({ owner: SYSTEM_PROGRAM_ID, executable: false }))).toBeNull();
    expect(addressNotice(classifyAccount(null))).toBeNull();
    expect(addressNotice(null)).toBeNull();
  });
});

describe("readWalletHoldings: the address kind travels with the holdings", () => {
  const opts = { universe: WALLET_UNIVERSE, now: NOW };

  it("a normal wallet (the sample wallet, System-owned): addressInfo wallet, positions as before", async () => {
    const { reader } = spyReader(snapshotSource(), rpcAnswering(SAMPLE_WALLET, () => sliced(SYSTEM_PROGRAM_ID, { space: 0 })));
    const h = await readWalletHoldings(reader, SAMPLE_WALLET, opts);
    expect(h.addressInfo?.kind).toBe("wallet");
    expect(h.positions).toHaveLength(7);
    // The classification read is not counted among the per-mint RPC calls of the cross-check.
    expect(h.sources.rpc.calls).toBe(7);
  });

  it("a pool: addressInfo says so, and the balances are still read", async () => {
    const { reader } = spyReader(snapshotSource(), rpcAnswering(SAMPLE_WALLET, () => sliced(CLMM_PROGRAM)));
    const h = await readWalletHoldings(reader, SAMPLE_WALLET, opts);
    expect(h.addressInfo).toMatchObject({ kind: "program_account", ownerLabel: "Raydium CLMM" });
    expect(h.positions.length).toBeGreaterThan(0);
  });

  it("a pool of the snapshot with no RPC and no CoinGecko answer: not available, but classified", async () => {
    const { reader } = spyReader(snapshotSource());
    const h = await readWalletHoldings(reader, NVDAX_POOL, { ...opts, knownPool: (a) => (a === NVDAX_POOL ? { name: "NVDAx / USDC", dex: "raydium-clmm" } : null) });
    expect(h.available).toBe(false);
    expect(h.addressInfo).toMatchObject({ kind: "program_account", source: "snapshot_pool", pool: { name: "NVDAx / USDC" } });
  });
});
