// Solana address validation (A10). Pure and isomorphic: the wallet page can use it to validate a pasted address
// before calling `/api/wallet/<address>`, and the route uses it before any API or RPC call.
//
// A Solana address is the base58 encoding of exactly 32 bytes (an ed25519 public key or a program-derived address).
// Nothing else is accepted: no whitespace, no `0 O I l`, no path or query characters.

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_INDEX: Record<string, number> = Object.fromEntries([...BASE58_ALPHABET].map((c, i) => [c, i]));

/** 32 bytes encode to 32–44 base58 characters. */
export const MIN_ADDRESS_LENGTH = 32;
export const MAX_ADDRESS_LENGTH = 44;

export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** Decodes a base58 string. Returns null on any character outside the alphabet or an empty string. */
export function decodeBase58(input: string): Uint8Array | null {
  if (input.length === 0) return null;
  const bytes: number[] = [];
  for (const char of input) {
    const value = BASE58_INDEX[char];
    if (value === undefined) return null;
    let carry = value;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  // Each leading "1" is a leading zero byte.
  for (let i = 0; i < input.length && input[i] === "1"; i++) bytes.push(0);
  return Uint8Array.from(bytes.reverse());
}

/** True when `value` is a base58 string that decodes to exactly 32 bytes. */
export function isSolanaAddress(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length < MIN_ADDRESS_LENGTH || value.length > MAX_ADDRESS_LENGTH) return false;
  const bytes = decodeBase58(value);
  return bytes !== null && bytes.length === 32;
}

export class InvalidAddressError extends Error {
  constructor(what = "address") {
    // The rejected value is not echoed back: it is user input.
    super(`Invalid Solana ${what}: expected a base58 string of 32 bytes`);
    this.name = "InvalidAddressError";
  }
}

/** Returns the address unchanged, or throws `InvalidAddressError`. */
export function assertSolanaAddress(value: unknown, what = "address"): string {
  if (!isSolanaAddress(value)) throw new InvalidAddressError(what);
  return value;
}
