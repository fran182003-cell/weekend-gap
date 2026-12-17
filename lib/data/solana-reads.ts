// Solana RPC reads recorded in the snapshot (change 2) and the demo wallets.
//
// The params here are exactly the ones recorded, so a lookup with the same method and params finds them
// (`Snapshot.findRpc` / `DataSource.rpc`). Read-only `get*` methods only. Pure, isomorphic.

export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

const PARSED = { encoding: "jsonParsed", commitment: "confirmed" } as const;

export interface RpcRead {
  method: string;
  params: unknown[];
}

export const solanaReads = {
  /** Mint account with its Token-2022 extensions (pausable, permanent delegate, scaled UI amount, ...). */
  mintAccount: (mint: string): RpcRead => ({ method: "getAccountInfo", params: [mint, { ...PARSED }] }),
  /** Any account (used to show that a demo wallet is a plain System-owned wallet). */
  account: (address: string): RpcRead => ({ method: "getAccountInfo", params: [address, { ...PARSED }] }),
  /** Token accounts of `owner` for one mint (a few KB). */
  tokenAccountsByMint: (owner: string, mint: string): RpcRead => ({
    method: "getTokenAccountsByOwner",
    params: [owner, { mint }, { ...PARSED }],
  }),
  /** Every Token-2022 account of `owner` (only for normal wallets: custodians return MBs). */
  token2022Accounts: (owner: string): RpcRead => ({
    method: "getTokenAccountsByOwner",
    params: [owner, { programId: TOKEN_2022_PROGRAM_ID }, { ...PARSED }],
  }),
};

/** Largest `getTokenAccountsByOwner` (Token-2022) body the snapshot keeps; bigger ones are skipped and logged. */
export const MAX_TOKEN_ACCOUNTS_BODY_BYTES = 512 * 1024;

export interface DemoWallet {
  address: string;
  label: string;
  why: string;
}

/**
 * Wallets recorded for the demo (read-only). Project rule (2026-12-03): no wallets of anonymous people, even if
 * public. Only addresses that a known entity publicly attributes to itself (with the source of that attribution in
 * `why`) may be listed here. Until one is verified the list is empty and the demo uses the clearly labelled example
 * portfolio (task A11b) or an address the user pastes or connects.
 */
export const DEMO_WALLETS: readonly DemoWallet[] = Object.freeze([]);
