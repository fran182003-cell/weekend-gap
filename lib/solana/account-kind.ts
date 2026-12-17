// What kind of account an address is, before its balances are read (B9 #4).
//
// A pasted address is not always a personal wallet: it can be a DEX pool (the first one reported was the NVDAx/USDC
// Raydium CLMM pool), a program, a token account or a mint. Valuing those "as a wallet" misleads: the balances of a
// pool are its inventory and change with every swap. One cheap read decides it, `getAccountInfo` with an empty data
// slice (`dataSlice: { offset: 0, length: 0 }`: owner, executable flag, size and lamports, no account data). Only `get*`
// methods, read-only. If that read fails the address is simply not classified (no warning, nothing blocked).
//
// Rules, in this order (checked against real addresses of each kind):
//   account does not exist                 → "unfunded"        (new or empty wallet: carry on as before)
//   executable                             → "program"
//   owner = System Program                 → "wallet"          (includes System-owned PDAs such as multisig vaults)
//   owner = SPL Token / Token-2022         → "token_account" or "mint" (second read, jsonParsed: the account is small)
//   any other owner                        → "program_account" (pool or state of a protocol)
// The caller may also know the address as a pool of the recorded snapshot: then no RPC read is needed.
import { z } from "zod";

import type { Receipt } from "../cg/receipt";
import type { CallOptions } from "../data/source";
import { assertSolanaAddress, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./address";
import { PARSED_CONFIG, type RpcReader } from "./rpc";

export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

/**
 * Programs that own the pools of the tokenized stocks, with their names. Four of them are checked against data, not
 * memory: each owns a pool that GeckoTerminal tags with that DEX (`getAccountInfo` of a pool of the snapshot, 2026-12-07:
 * raydium-clmm → CAMMCzo5…, byreal → REALQqNE…, orca → whirLbMi…, meteora → LBUZKhRx…, whose pool has the 904 bytes of
 * a DLMM pair). The two Raydium programs below them are executable on mainnet (read the same day); their names come
 * from Raydium's documentation.
 */
export const KNOWN_PROGRAMS: Readonly<Record<string, string>> = Object.freeze({
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: "Raydium CLMM",
  REALQqNEomY6cQGZJUGwywTBD2UmDT32rZcNnfxQ5N2: "Byreal CLMM",
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: "Orca Whirlpools",
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: "Meteora DLMM",
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": "Raydium AMM v4",
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: "Raydium CPMM",
  [TOKEN_PROGRAM_ID]: "SPL Token",
  [TOKEN_2022_PROGRAM_ID]: "Token-2022",
});

/** GeckoTerminal DEX id → display name, for the pools of the snapshot. */
const DEX_NAMES: Readonly<Record<string, string>> = Object.freeze({
  "raydium-clmm": "Raydium CLMM",
  byreal: "Byreal CLMM",
  orca: "Orca Whirlpools",
  meteora: "Meteora DLMM",
});

export type AddressKind = "wallet" | "unfunded" | "program" | "token_account" | "mint" | "program_account";

export interface KnownPool {
  /** "NVDAx / USDC". */
  name: string;
  /** GeckoTerminal DEX id ("raydium-clmm"), when known. */
  dex: string | null;
}

export interface AddressInfo {
  kind: AddressKind;
  /** Program that owns the account (null when the account does not exist or was not read). */
  owner: string | null;
  /** Name of `owner` when it is a program we know. */
  ownerLabel: string | null;
  executable: boolean;
  /** Account data size in bytes. */
  space: number | null;
  /** For a token account: the wallet that owns it (a suggestion for the user). */
  tokenOwner: string | null;
  /** The address is a pool of the recorded snapshot. */
  pool: KnownPool | null;
  /** Where the classification comes from. */
  source: "rpc" | "snapshot_pool";
  slot: number | null;
}

const accountValue = z.object({
  owner: z.string(),
  executable: z.boolean(),
  space: z.number().int().min(0).optional(),
  lamports: z.number().optional(),
});

const parsedValue = z.object({
  data: z.object({
    parsed: z.object({ type: z.string(), info: z.record(z.string(), z.unknown()).optional() }),
  }),
});

/** `getAccountInfo` request that returns no account data. */
export const addressInfoCall = (address: string) => ({
  method: "getAccountInfo" as const,
  params: [assertSolanaAddress(address), { encoding: "base64", dataSlice: { offset: 0, length: 0 }, commitment: PARSED_CONFIG.commitment }] as unknown[],
});

/** Display name of a GeckoTerminal DEX id. */
export function dexName(dex: string | null): string | null {
  return dex ? (DEX_NAMES[dex] ?? dex) : null;
}

/** Account of a pool of the snapshot, described without any RPC read. */
export function infoForKnownPool(pool: KnownPool): AddressInfo {
  return { kind: "program_account", owner: null, ownerLabel: dexName(pool.dex), executable: false, space: null, tokenOwner: null, pool, source: "snapshot_pool", slot: null };
}

/** Classifies a `getAccountInfo` `result.value`. `parsed` is the jsonParsed value of a token-program account, if read. */
export function classifyAccount(value: unknown, parsed: unknown = null, slot: number | null = null, pool: KnownPool | null = null): AddressInfo {
  if (value === null || value === undefined) {
    return { kind: "unfunded", owner: null, ownerLabel: null, executable: false, space: null, tokenOwner: null, pool, source: "rpc", slot };
  }
  const acct = accountValue.safeParse(value);
  if (!acct.success) throw new TypeError("unexpected getAccountInfo value");
  const { owner, executable } = acct.data;
  const base = { owner, ownerLabel: KNOWN_PROGRAMS[owner] ?? null, executable, space: acct.data.space ?? null, tokenOwner: null, pool, source: "rpc" as const, slot };
  if (executable) return { kind: "program", ...base };
  if (owner === SYSTEM_PROGRAM_ID) return { kind: "wallet", ...base };
  if (owner === TOKEN_PROGRAM_ID || owner === TOKEN_2022_PROGRAM_ID) {
    const p = parsedValue.safeParse(parsed);
    if (p.success && p.data.data.parsed.type === "account") {
      const o = p.data.data.parsed.info?.owner;
      return { kind: "token_account", ...base, tokenOwner: typeof o === "string" ? assertOrNull(o) : null };
    }
    if (p.success && p.data.data.parsed.type === "mint") return { kind: "mint", ...base };
  }
  // Another program owns it (a pool, a market, a protocol's state), or a token-program account we could not tell apart.
  return { kind: "program_account", ...base };
}

function assertOrNull(address: string): string | null {
  try {
    return assertSolanaAddress(address);
  } catch {
    return null;
  }
}

export interface AddressInfoRead {
  info: AddressInfo;
  receipts: Receipt[];
}

/** TTL of the classification: what an address is hardly changes; this only absorbs repeated clicks. */
export const ADDRESS_INFO_TTL_MS = 60_000;

/**
 * Reads the kind of `address`. Returns null if the RPC does not answer or answers something unexpected (the page then
 * shows no warning and reads the balances as before). `knownPool` short-circuits the read for a pool of the snapshot.
 */
export async function readAddressInfo(
  reader: RpcReader,
  address: string,
  options: CallOptions & { knownPool?: KnownPool | null } = {},
): Promise<AddressInfoRead | null> {
  if (options.knownPool) return { info: infoForKnownPool(options.knownPool), receipts: [] };
  const ttlMs = options.ttlMs ?? ADDRESS_INFO_TTL_MS;
  try {
    const first = addressInfoCall(address);
    const res = await reader.rpc<{ result?: { context?: { slot?: number }; value?: unknown } }>(first.method, first.params, { ttlMs });
    const result = res.data?.result;
    if (!result || !("value" in result)) return null;
    const slot = result.context?.slot ?? res.receipt.slot ?? null;
    const receipts = [res.receipt];
    let parsed: unknown = null;
    const owner = (result.value as { owner?: unknown } | null)?.owner;
    if (owner === TOKEN_PROGRAM_ID || owner === TOKEN_2022_PROGRAM_ID) {
      // A token account or mint is a few hundred bytes: read it parsed to learn which one it is, and who owns it.
      try {
        const second = await reader.rpc<{ result?: { value?: unknown } }>("getAccountInfo", [assertSolanaAddress(address), { ...PARSED_CONFIG }], { ttlMs });
        parsed = second.data?.result?.value ?? null;
        receipts.push(second.receipt);
      } catch {
        parsed = null;
      }
    }
    return { info: classifyAccount(result.value, parsed, slot), receipts };
  } catch {
    return null;
  }
}
