/** Plain base58 encoder (independent of lib/solana/address.ts) to build addresses of the wrong length. */
export function encodeBase58(bytes: Uint8Array): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = BigInt(0);
  for (const b of bytes) n = n * BigInt(256) + BigInt(b);
  let out = "";
  while (n > BigInt(0)) {
    out = alphabet[Number(n % BigInt(58))] + out;
    n /= BigInt(58);
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

/** Synthetic, valid addresses (32 equal bytes), built at run time: not taken from any chain data. */
export function syntheticAddress(seed: number): string {
  return encodeBase58(new Uint8Array(32).fill(seed));
}
