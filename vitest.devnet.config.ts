import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Optional integration test of the paper ticket against the real Solana devnet (`npm run test:devnet`). Not part of
// `npm test`, which never touches the network. Skips itself when devnet does not answer or the test key has no
// devnet SOL and the devnet faucet refuses an airdrop.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./", import.meta.url)) },
  },
  test: {
    include: ["tests/devnet/**/*.test.ts"],
    environment: "node",
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
