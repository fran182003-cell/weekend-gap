// Privacy rule for everything stored in the repo :
// no wallet address of an anonymous person, even if it is public on-chain data. Only addresses that can be
// attributed to an entity with a public source are allowed, and each one is listed here with that source.
//
// Used by `scripts/check-privacy.ts` (npm run check-privacy, CI), and by tests.
// Pure, isomorphic, no I/O.
import { isSolanaAddress, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../solana/address";
import { KNOWN_SOLANA_TOKENS } from "./universe";

export interface AllowedAddress {
  /** Who controls the address. */
  entity: string;
  /** What the address is for that entity. */
  role: string;
  /** Public source of the attribution (where anyone can check it). */
  source: string;
}

const XSTOCKS_MINT_SOURCE =
  "Account data of every xStocks mint (Solana getAccountInfo, jsonParsed), e.g. TSLAx " +
  "https://explorer.solana.com/address/XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";

/**
 * Addresses of entities. The xStocks authorities are set by the token issuer on its own mints: anyone can read them
 * from the mint accounts, so the attribution is public and on-chain.
 */
export const ENTITY_ADDRESSES: Readonly<Record<string, AllowedAddress>> = Object.freeze({
  S7vYFFWH6BjJyEsdrPQpqpYTqLTrPRK6KW3VwsJuRaS: {
    entity: "xStocks token issuer",
    role: "scaledUiAmountConfig (multiplier) authority of every xStocks mint",
    source: `${XSTOCKS_MINT_SOURCE} → extensions.scaledUiAmountConfig.state.authority`,
  },
  "7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj": {
    entity: "xStocks token issuer",
    role: "mint authority of every xStocks mint",
    source: `${XSTOCKS_MINT_SOURCE} → mintAuthority`,
  },
  JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs: {
    entity: "xStocks token issuer",
    role: "freeze authority and pausableConfig authority of every xStocks mint",
    source: `${XSTOCKS_MINT_SOURCE} → freezeAuthority, extensions.pausableConfig.state.authority`,
  },
  "5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq": {
    entity: "xStocks token issuer",
    role: "permanent delegate, transfer-hook, metadata and confidential-transfer authority of every xStocks mint",
    source: `${XSTOCKS_MINT_SOURCE} → extensions.permanentDelegate.state.delegate (and the other extension authorities)`,
  },
  "8sBYczs8BUvFpWXn8rM5uY2UHUEizC3J1QXjpfdPDJJ8": {
    entity: "xStocks token issuer",
    role:
      "delegate the issuer set on its own token accounts (owner S7vYFFWH…); a program-owned data account (41 bytes, " +
      "owned by the executable upgradeable program F2ZYgyh8…), not a personal wallet",
    source:
      "Token accounts of S7vYFFWH… (getTokenAccountsByOwner, jsonParsed → parsed.info.delegate); " +
      "getAccountInfo of the delegate",
  },
});

/** Programs (not wallets): they show up as account owners. */
export const PROGRAM_ADDRESSES: Readonly<Record<string, AllowedAddress>> = Object.freeze({
  "11111111111111111111111111111111": { entity: "Solana", role: "System Program", source: "https://docs.solana.com" },
  [TOKEN_PROGRAM_ID]: { entity: "Solana", role: "SPL Token program", source: "https://spl.solana.com/token" },
  [TOKEN_2022_PROGRAM_ID]: { entity: "Solana", role: "Token-2022 program", source: "https://spl.solana.com/token-2022" },
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: { entity: "Solana", role: "SPL Memo program v2", source: "https://spl.solana.com/memo" },
  Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo: { entity: "Solana", role: "SPL Memo program v1", source: "https://spl.solana.com/memo" },
  ComputeBudget111111111111111111111111111111: { entity: "Solana", role: "Compute Budget program", source: "https://solana.com/docs/core/fees" },
  BPFLoaderUpgradeab1e11111111111111111111111: { entity: "Solana", role: "BPF Loader Upgradeable (owner of program accounts)", source: "https://solana.com/docs/core/programs" },
  // Programs that own the pools of the tokenized stocks (lib/solana/account-kind.ts, KNOWN_PROGRAMS).
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: { entity: "Raydium", role: "Raydium CLMM program", source: "https://docs.raydium.io" },
  REALQqNEomY6cQGZJUGwywTBD2UmDT32rZcNnfxQ5N2: { entity: "Byreal", role: "Byreal CLMM program (owner of the pools GeckoTerminal tags 'byreal')", source: "https://explorer.solana.com/address/REALQqNEomY6cQGZJUGwywTBD2UmDT32rZcNnfxQ5N2 (owner of a pool GeckoTerminal tags byreal, read 2026-12-07)" },
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: { entity: "Orca", role: "Orca Whirlpools program", source: "https://dev.orca.so" },
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: { entity: "Meteora", role: "Meteora DLMM program", source: "https://docs.meteora.ag" },
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": { entity: "Raydium", role: "Raydium AMM v4 program", source: "https://docs.raydium.io" },
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: { entity: "Raydium", role: "Raydium CPMM program", source: "https://docs.raydium.io" },
});

/** Wallets of the demo / tests may only be these. */
export function isEntityAddress(address: string): boolean {
  return Object.hasOwn(ENTITY_ADDRESSES, address);
}

/** Addresses allowed where a wallet (owner, holder, signer...) is expected. */
export function isAllowedWalletField(address: string): boolean {
  return isEntityAddress(address) || Object.hasOwn(PROGRAM_ADDRESSES, address);
}

const UNIVERSE_MINTS = new Set(Object.values(KNOWN_SOLANA_TOKENS).map((t) => t.mint));

// ---------------------------------------------------------------------------------------------------------------
// Scanners
// ---------------------------------------------------------------------------------------------------------------

export interface PrivacyFinding {
  file: string;
  /** JSON path (`$.data[3].attributes.tx_from_address`) or `line N`. */
  where: string;
  rule: "trade-signer" | "holder-list" | "wallet-field" | "wallet-request" | "wallet-context";
  /** Shortened address (first and last 4 characters): the report does not spread the full address either. */
  address: string;
}

/** Keys whose value identifies who traded (signer or transaction of a swap). Any non-empty value fails. */
const TRADE_KEYS = new Set(["tx_from_address", "tx_hash"]);

/** Keys whose value, when it is an address, is a wallet (or a program, for account owners). */
const WALLET_KEYS = new Set([
  "owner",
  "delegate",
  "wallet",
  "wallet_address",
  "walletAddress",
  "taker",
  "maker",
  "trader",
  "user",
  "signer",
  "fee_payer",
  "feePayer",
  "signatureFeePayer",
  "prioritizationFeePayer",
  "rentFeePayer",
]);

/** RPC methods whose first param is a wallet. */
const WALLET_METHODS = new Set([
  "getTokenAccountsByOwner",
  "getParsedTokenAccountsByOwner",
  "getBalance",
  "getSignaturesForAddress",
  "getTokenAccountsByDelegate",
]);

/** A string that talks about a wallet: every address inside it must be allowed. */
const WALLET_CONTEXT_RE = /wallet|holder|owner|token-accounts|trader|custod|tx_from|taker|signer|payer|byMint|token2022Accounts|holdings/i;

const ADDRESS_RE = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g;

/** Runs of lowercase hex or digits are pieces of hashes and numbers, not addresses (the System Program, all "1", is). */
const HEX_OR_DIGITS_RE = /^[0-9a-f]+$/;
const ALL_ONES_RE = /^1+$/;

/** Every base58 token in `text` that decodes to 32 bytes. */
export function addressesIn(text: string): string[] {
  return (text.match(ADDRESS_RE) ?? []).filter((t) => (ALL_ONES_RE.test(t) || !HEX_OR_DIGITS_RE.test(t)) && isSolanaAddress(t));
}

export function shortAddress(a: string): string {
  return a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a;
}

function allowedInContext(a: string): boolean {
  return isAllowedWalletField(a) || UNIVERSE_MINTS.has(a);
}

/** Wallet addresses in a parsed JSON document (recorded bodies, manifests, fixtures). */
export function scanJson(doc: unknown, file: string): PrivacyFinding[] {
  const out: PrivacyFinding[] = [];
  const add = (where: string, rule: PrivacyFinding["rule"], a: string) => out.push({ file, where, rule, address: shortAddress(a) });

  const checkContextString = (s: string, where: string) => {
    if (!WALLET_CONTEXT_RE.test(s)) return;
    for (const a of addressesIn(s)) if (!allowedInContext(a)) add(where, "wallet-context", a);
  };

  const walk = (v: unknown, path: string, key: string | null): void => {
    if (key !== null && TRADE_KEYS.has(key) && v !== null && v !== undefined && v !== "") {
      add(path, "trade-signer", typeof v === "string" ? v : JSON.stringify(v));
      return;
    }
    if (typeof v === "string") {
      if (key !== null && WALLET_KEYS.has(key) && isSolanaAddress(v) && !isAllowedWalletField(v)) add(path, "wallet-field", v);
      else checkContextString(v, path);
      return;
    }
    if (Array.isArray(v)) {
      if (key === "holders") {
        v.forEach((h, i) => {
          const a = (h as { address?: unknown } | null)?.address;
          if (typeof a === "string" && isSolanaAddress(a) && !isAllowedWalletField(a)) add(`${path}[${i}].address`, "holder-list", a);
        });
      }
      v.forEach((x, i) => walk(x, `${path}[${i}]`, null));
      return;
    }
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (typeof o.method === "string" && WALLET_METHODS.has(o.method) && Array.isArray(o.params)) {
        const first = o.params[0];
        if (typeof first === "string" && isSolanaAddress(first) && !isAllowedWalletField(first)) add(`${path}.params[0]`, "wallet-request", first);
      }
      for (const [k, x] of Object.entries(o)) {
        checkContextString(k, `${path} (key)`);
        walk(x, `${path}.${k}`, k);
      }
    }
  };
  walk(doc, "$", null);
  return out;
}

/** Wallet addresses in source code or prose: an address on a line that talks about wallets must be allowed. */
export function scanText(text: string, file: string): PrivacyFinding[] {
  const out: PrivacyFinding[] = [];
  text.split("\n").forEach((line, i) => {
    if (!WALLET_CONTEXT_RE.test(line)) return;
    for (const a of addressesIn(line)) {
      if (!allowedInContext(a)) out.push({ file, where: `line ${i + 1}`, rule: "wallet-context", address: shortAddress(a) });
    }
  });
  return out;
}
