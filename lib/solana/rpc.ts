// Read-only Solana RPC calls of the wallet panel (A10), on top of `DataSource.rpc` (A2), so every call inherits the
// snapshot fallback (429 / timeout / RPC error / no RPC → recorded response, labelled) and returns a receipt.
//
// Only two methods, both `get*` and both with `encoding: "jsonParsed"`, as recorded by the
// snapshot (same params → same request key → the recorded response is found):
//   getAccountInfo(mint)                       Token-2022 mint and its extensions (cached 10 min)
//   getTokenAccountsByOwner(owner, { mint })   token accounts of a wallet for ONE mint (a few KB). Never filtered by
//                                              `programId`: for a large holder that answer can be several MB.
//
// Responses are validated (zod) and cross-checked against the request (mint, owner, token program) before use.
// This module takes the reader as a parameter and has no server-only imports, so it can be unit-tested and used by
// `scripts/snapshot.ts` to record the same requests (`rpcCalls`).

import { z } from "zod";

import type { Receipt } from "../cg/receipt";
import type { CallOptions, DataSource, FallbackReason, Origin } from "../data/source";
import { assertSolanaAddress, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./address";

/** Mint extensions change rarely (pause, multiplier updates): 10 minutes (plan, A10). */
export const MINT_TTL_MS = 10 * 60_000;
/** Wallet balances move with every trade: short cache, only to absorb repeated clicks. */
export const TOKEN_ACCOUNTS_TTL_MS = 30_000;

export const PARSED_CONFIG = { encoding: "jsonParsed", commitment: "confirmed" } as const;

export type RpcReader = Pick<DataSource, "rpc">;

export interface RpcCall {
  method: "getAccountInfo" | "getTokenAccountsByOwner";
  params: unknown[];
}

/** The exact JSON-RPC requests made by `lib/solana` (also what the snapshot must record). */
export const rpcCalls = {
  mintAccount(mint: string): RpcCall {
    return { method: "getAccountInfo", params: [assertSolanaAddress(mint, "mint"), { ...PARSED_CONFIG }] };
  },
  tokenAccountsByMint(owner: string, mint: string): RpcCall {
    return {
      method: "getTokenAccountsByOwner",
      params: [assertSolanaAddress(owner, "owner"), { mint: assertSolanaAddress(mint, "mint") }, { ...PARSED_CONFIG }],
    };
  },
} as const;

/** The RPC answered, but not with what was asked (wrong account type, mint, owner or program, or bad JSON shape). */
export class RpcResponseError extends Error {
  constructor(what: string) {
    super(`Unexpected RPC response: ${what}`);
    this.name = "RpcResponseError";
  }
}

export interface RpcRead<T> {
  value: T;
  receipt: Receipt;
  origin: Origin;
  fallback: FallbackReason | null;
  slot: number | null;
}

const digits = z.string().regex(/^\d+$/);

const envelope = z.object({
  result: z.object({
    context: z.object({ slot: z.number() }).partial().optional(),
    value: z.unknown(),
  }),
});

async function call(reader: RpcReader, rpc: RpcCall, options: CallOptions): Promise<{ value: unknown; meta: Omit<RpcRead<unknown>, "value"> }> {
  const res = await reader.rpc<unknown>(rpc.method, rpc.params, options);
  const parsed = envelope.safeParse(res.data);
  if (!parsed.success) throw new RpcResponseError(`${rpc.method} envelope`);
  const slot = parsed.data.result.context?.slot ?? res.receipt.slot ?? null;
  return { value: parsed.data.result.value, meta: { receipt: res.receipt, origin: res.origin, fallback: res.fallback, slot } };
}

// ---------------------------------------------------------------------------------------------------------------
// Mint account (raw parsed info; interpreted by mint.ts)
// ---------------------------------------------------------------------------------------------------------------

const extensionEntry = z.object({ extension: z.string(), state: z.record(z.string(), z.unknown()).optional() });

const mintAccountValue = z.object({
  owner: z.string(),
  data: z.object({
    program: z.string(),
    parsed: z.object({
      type: z.literal("mint"),
      info: z.object({
        decimals: z.number().int().min(0).max(255),
        supply: digits,
        isInitialized: z.boolean().optional(),
        mintAuthority: z.string().nullable().optional(),
        freezeAuthority: z.string().nullable().optional(),
        extensions: z.array(extensionEntry).optional(),
      }),
    }),
  }),
});

export type ParsedMintAccount = z.infer<typeof mintAccountValue>;
export type MintExtension = z.infer<typeof extensionEntry>;

/** Validates a `getAccountInfo` (jsonParsed) `result.value` for a mint owned by Token or Token-2022. */
export function parseMintAccountValue(value: unknown, mint: string): ParsedMintAccount {
  if (value === null || value === undefined) throw new RpcResponseError(`account ${mint} not found`);
  const parsed = mintAccountValue.safeParse(value);
  if (!parsed.success) throw new RpcResponseError(`account ${mint} is not a parsed token mint`);
  if (parsed.data.owner !== TOKEN_2022_PROGRAM_ID && parsed.data.owner !== TOKEN_PROGRAM_ID) {
    throw new RpcResponseError(`account ${mint} is not owned by a token program`);
  }
  return parsed.data;
}

export async function readMintAccount(reader: RpcReader, mint: string, options: CallOptions = {}): Promise<RpcRead<ParsedMintAccount>> {
  const { value, meta } = await call(reader, rpcCalls.mintAccount(mint), { ttlMs: options.ttlMs ?? MINT_TTL_MS });
  return { value: parseMintAccountValue(value, mint), ...meta };
}

// ---------------------------------------------------------------------------------------------------------------
// Token accounts of an owner for one mint
// ---------------------------------------------------------------------------------------------------------------

const tokenAccountEntry = z.object({
  pubkey: z.string(),
  account: z.object({
    owner: z.string(),
    data: z.object({
      program: z.string().optional(),
      parsed: z.object({
        type: z.literal("account"),
        info: z.object({
          mint: z.string(),
          owner: z.string(),
          state: z.string(),
          tokenAmount: z.object({
            amount: digits,
            decimals: z.number().int().min(0).max(255),
            uiAmount: z.number().nullable().optional(),
            uiAmountString: z.string().optional(),
          }),
        }),
      }),
    }),
  }),
});

export interface TokenAccount {
  /** Token account address. */
  address: string;
  /** Token program that owns the account. */
  program: string;
  /** `initialized` or `frozen` (a frozen account cannot move its tokens). */
  state: string;
  amountRaw: string;
  decimals: number;
  /** `uiAmountString` as computed by the RPC node (applies the Scaled UI Amount multiplier in force). */
  uiAmountString: string | null;
}

export interface TokenAccountsForMint {
  accounts: TokenAccount[];
  /** Entries dropped because they did not match the request (other mint / owner / program) or were malformed. */
  ignored: number;
}

/** Validates a `getTokenAccountsByOwner` (jsonParsed) `result.value` and keeps only accounts of `owner` for `mint`. */
export function parseTokenAccountsValue(value: unknown, owner: string, mint: string): TokenAccountsForMint {
  if (!Array.isArray(value)) throw new RpcResponseError("getTokenAccountsByOwner value is not a list");
  const accounts: TokenAccount[] = [];
  let ignored = 0;
  for (const raw of value) {
    const parsed = tokenAccountEntry.safeParse(raw);
    if (!parsed.success) {
      ignored++;
      continue;
    }
    const { pubkey, account } = parsed.data;
    const info = account.data.parsed.info;
    const programOk = account.owner === TOKEN_2022_PROGRAM_ID || account.owner === TOKEN_PROGRAM_ID;
    if (!programOk || info.mint !== mint || info.owner !== owner) {
      ignored++;
      continue;
    }
    accounts.push({
      address: pubkey,
      program: account.owner,
      state: info.state,
      amountRaw: info.tokenAmount.amount,
      decimals: info.tokenAmount.decimals,
      uiAmountString: info.tokenAmount.uiAmountString ?? null,
    });
  }
  return { accounts, ignored };
}

export async function readTokenAccountsByMint(
  reader: RpcReader,
  owner: string,
  mint: string,
  options: CallOptions = {},
): Promise<RpcRead<TokenAccountsForMint>> {
  const { value, meta } = await call(reader, rpcCalls.tokenAccountsByMint(owner, mint), { ttlMs: options.ttlMs ?? TOKEN_ACCOUNTS_TTL_MS });
  return { value: parseTokenAccountsValue(value, owner, mint), ...meta };
}
