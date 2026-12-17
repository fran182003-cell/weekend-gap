/**
 * Privacy rule (A11b): no wallet of an anonymous person in the repo. The scanners of lib/data/privacy.ts on synthetic
 * documents (every rule must fire), on the allowed entities (must not fire), and on plain data.
 * Anonymous-looking addresses here are synthetic and built at run time, never written as literals.
 */
import { describe, expect, it } from "vitest";
import {
  addressesIn,
  ENTITY_ADDRESSES,
  isEntityAddress,
  PROGRAM_ADDRESSES,
  scanJson,
  scanText,
  shortAddress,
} from "@/lib/data/privacy";
import { MINTS, syntheticAddress, WALLET_AUTHORITY } from "./solana-helpers";

const ANON = syntheticAddress(42);
const ANON2 = syntheticAddress(43);
const rules = (f: { rule: string }[]) => f.map((x) => x.rule);

describe("allowlist", () => {
  it("every allowed entity is a valid address with an entity, a role and a public source", () => {
    for (const [address, a] of Object.entries({ ...ENTITY_ADDRESSES, ...PROGRAM_ADDRESSES })) {
      expect(addressesIn(address)).toEqual([address]);
      expect(a.entity.length).toBeGreaterThan(3);
      expect(a.role.length).toBeGreaterThan(3);
      expect(a.source).toMatch(/https:\/\/|getTokenAccountsByOwner/);
    }
    expect(isEntityAddress(WALLET_AUTHORITY)).toBe(true);
    expect(isEntityAddress(ANON)).toBe(false);
  });

});

describe("scanJson: each rule fires on anonymous wallets (attack cases)", () => {
  it("trade signer and transaction (trades/range body)", () => {
    const body = { data: [{ attributes: { tx_hash: "5xYz", tx_from_address: ANON, kind: "buy", from_token_address: MINTS.TSLAx } }] };
    const f = scanJson(body, "data/x.json");
    expect(rules(f).sort()).toEqual(["trade-signer", "trade-signer"]);
    expect(f[0].where).toMatch(/^\$\.data\[0\]\.attributes\.tx_/);
    // The report never prints the full address.
    expect(JSON.stringify(f)).not.toContain(ANON);
  });

  it("holder lists (top_holders body), even when one holder is an entity", () => {
    const body = { data: { attributes: { holders: [{ address: WALLET_AUTHORITY }, { address: ANON, label: null }] } } };
    expect(rules(scanJson(body, "data/x.json"))).toEqual(["holder-list"]);
  });

  it("token-account owner, delegate and balances wallet_address", () => {
    const acc = { result: { value: [{ pubkey: ANON2, account: { owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", data: { parsed: { info: { owner: ANON, delegate: ANON2, mint: MINTS.SPYx } } } } }] } };
    expect(rules(scanJson(acc, "data/x.json"))).toEqual(["wallet-field", "wallet-field"]);
    expect(rules(scanJson({ data: { attributes: { wallet_address: ANON } } }, "data/x.json"))).toEqual(["wallet-field"]);
  });

  it("wallet requests in manifests: RPC by owner, /onchain/wallets/<addr>, names with -holder-<addr>", () => {
    const manifest = {
      [`05-rpc-holder-${ANON}`]: { endpoint: "getAccountInfo", params: { method: "getAccountInfo", params: [ANON] } },
      x: { source: "solana-rpc", method: "getTokenAccountsByOwner", params: [ANON, { mint: MINTS.TSLAx }] },
      y: { endpoint: `/onchain/wallets/${ANON2}/balances` },
    };
    expect(rules(scanJson(manifest, "data/manifest.json")).sort()).toEqual(["wallet-context", "wallet-request", "wallet-context"].sort());
  });

  it("does not fire on entities, programs, mints, pools and plain numbers", () => {
    const ok = {
      result: { value: { owner: "11111111111111111111111111111111", data: { parsed: { info: { owner: WALLET_AUTHORITY, delegate: "8sBYczs8BUvFpWXn8rM5uY2UHUEizC3J1QXjpfdPDJJ8" } } } } },
      endpoint: `/onchain/wallets/${WALLET_AUTHORITY}/balances`,
      pool: ANON2,
      fields: ["tx_from_address", "tx_hash"],
      tx_hash: null,
      sha256: "0123456789abcdef".repeat(4),
    };
    expect(scanJson(ok, "data/x.json")).toEqual([]);
  });
});

describe("scanText", () => {
  it("an address on a line about wallets must be allowed", () => {
    const src = [`const WALLET = "${ANON}";`, `const POOL = "${ANON2}";`, `walletBalances("${WALLET_AUTHORITY}")`].join("\n");
    const f = scanText(src, "tests/x.ts");
    expect(f).toEqual([{ file: "tests/x.ts", where: "line 1", rule: "wallet-context", address: shortAddress(ANON) }]);
  });

});
