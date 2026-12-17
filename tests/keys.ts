// Test keypair of the paper ticket (C2): `.keys/paper-ticket-test.json` (Solana CLI format, 64-byte array).
// `.keys/` is ignored by git; the file is created on first use (mode 600) and only ever holds devnet SOL, if any.
// It is a throwaway key made for these tests: never a personal wallet.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { Keypair } from "@solana/web3.js";

// Relative to the repo root (vitest and Playwright both run from it; works in CommonJS and ESM).
export const TEST_KEYPAIR_PATH = join(process.cwd(), ".keys", "paper-ticket-test.json");

export function testKeypair(path = TEST_KEYPAIR_PATH): Keypair {
  if (existsSync(path)) {
    const bytes = JSON.parse(readFileSync(path, "utf8")) as number[];
    return Keypair.fromSecretKey(Uint8Array.from(bytes));
  }
  const kp = Keypair.generate();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    // "wx": if another test process created it first, use that one.
    writeFileSync(path, JSON.stringify([...kp.secretKey]), { mode: 0o600, flag: "wx" });
  } catch {
    return testKeypair(path);
  }
  return kp;
}
