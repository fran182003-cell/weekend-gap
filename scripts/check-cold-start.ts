// Starts `next start` on a free port in DATA_MODE=snapshot (no key, no network) and times the FIRST request to each
// main route, in a fresh process. Fails if any takes 2 s or more. Run after `npm run snapshot` and `npm run build`.
// The snapshot is warmed at start-up by instrumentation.ts, so the cost lands before "Ready", not on the first visitor.
import { spawn } from "node:child_process";

const PORT = Number(process.env.COLD_PORT ?? 3987);
const LIMIT_MS = 2000;
const ROUTES = (process.env.COLD_ROUTES ?? "/api/board,/,/t/NVDAx,/wallet").split(",");

const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
  env: { ...process.env, DATA_MODE: "snapshot", COINGECKO_PRO_API_KEY: "", NEXT_TELEMETRY_DISABLED: "1" },
  stdio: "ignore",
});

async function waitUntilListening(): Promise<void> {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    try {
      await fetch(`http://localhost:${PORT}/api/health`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("server did not start in 60 s");
}

async function main(): Promise<boolean> {
  let failed = false;
  try {
    await waitUntilListening();
    // /api/health answers without the cached board: the first route below is still the first real one.
    for (const route of ROUTES) {
      const t0 = performance.now();
      const res = await fetch(`http://localhost:${PORT}${route}`);
      await res.arrayBuffer();
      const ms = Math.round(performance.now() - t0);
      const ok = res.status === 200 && ms < LIMIT_MS;
      if (!ok) failed = true;
      console.log(`${ok ? "ok  " : "FAIL"} first ${route}: HTTP ${res.status} in ${ms} ms (limit ${LIMIT_MS} ms)`);
    }
  } finally {
    server.kill("SIGTERM");
  }
  return failed;
}

main().then(
  (failed) => process.exit(failed ? 1 : 0),
  (err) => {
    console.error(String(err));
    server.kill("SIGTERM");
    process.exit(1);
  },
);
