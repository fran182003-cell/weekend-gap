import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { assertSolanaAddress, decodeBase58, InvalidAddressError, isSolanaAddress } from "@/lib/solana/address";
import { ENTITY_ADDRESSES } from "@/lib/data/privacy";
import { encodeBase58, MINTS, syntheticAddress, WALLET_AUTHORITY } from "./solana-helpers";

describe("Solana address validation", () => {
  // Mints, the xStocks issuer addresses (entities, lib/data/privacy.ts), programs and a synthetic address.
  const real = [
    ...Object.values(MINTS),
    WALLET_AUTHORITY,
    ...Object.keys(ENTITY_ADDRESSES),
    syntheticAddress(7),
    "11111111111111111111111111111111",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  ];

  it("accepts real addresses and decodes them exactly like @solana/web3.js", () => {
    for (const address of real) {
      expect(isSolanaAddress(address)).toBe(true);
      expect(Array.from(decodeBase58(address) ?? [])).toEqual(Array.from(new PublicKey(address).toBytes()));
    }
  });

  it("the system program (32 zero bytes) is 32 '1' characters", () => {
    expect(Array.from(decodeBase58("11111111111111111111111111111111") ?? [])).toEqual(new Array(32).fill(0));
  });

  it("rejects 31 and 33 bytes, even when the length in characters looks right", () => {
    const b31 = new Uint8Array(31).fill(200);
    const b33 = new Uint8Array(33).fill(7);
    const s31 = encodeBase58(b31);
    const s33 = encodeBase58(b33);
    expect(decodeBase58(s31)?.length).toBe(31);
    expect(decodeBase58(s33)?.length).toBe(33);
    expect(isSolanaAddress(s31)).toBe(false);
    expect(isSolanaAddress(s33)).toBe(false);
    // 32 leading zero bytes + 1 extra zero byte: 33 '1' characters.
    expect(isSolanaAddress("1".repeat(33))).toBe(false);
  });

  it.each([
    ["empty", ""],
    ["too short", "abc"],
    ["too long", "X".repeat(45)],
    ["0 is not base58", MINTS.TSLAx.slice(0, -1) + "0"],
    ["O is not base58", MINTS.TSLAx.slice(0, -1) + "O"],
    ["I is not base58", MINTS.TSLAx.slice(0, -1) + "I"],
    ["l is not base58", MINTS.TSLAx.slice(0, -1) + "l"],
    ["trailing space", MINTS.TSLAx + " "],
    ["path traversal", "../../../../../../../../../etc/passwd"],
    ["query injection", MINTS.TSLAx.slice(0, 40) + "?a=b"],
    ["percent-encoded", "%2E%2E%2F" + MINTS.TSLAx.slice(0, 30)],
    ["hex", "0x" + "ab".repeat(20)],
  ])("rejects %s", (_label, value) => {
    expect(isSolanaAddress(value)).toBe(false);
    expect(() => assertSolanaAddress(value)).toThrow(InvalidAddressError);
  });

  it("rejects non-strings", () => {
    for (const value of [undefined, null, 42, {}, ["XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB"]]) expect(isSolanaAddress(value)).toBe(false);
  });

  it("the error does not echo the rejected input", () => {
    try {
      assertSolanaAddress("<script>alert(1)</script>");
    } catch (err) {
      expect(String(err)).not.toContain("script");
    }
  });
});
