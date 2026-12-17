/**
 * The two LiveResponse files under tests/e2e/fixtures are what the real builder returns for the invented candles below
 * (all seven tickers closed at round prices; one TSLAx pool is rate limited). This test rebuilds them and compares;
 * `UPDATE_FIXTURES=1 npx vitest run live-fixtures` rewrites them after a change of the response.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";

import { CgClient } from "@/lib/cg/client";
import { DataSource } from "@/lib/data/source";
import { resolveUniverse } from "@/lib/data/universe";
import { buildLive } from "@/lib/live/build";
import { countingLimiter, fakeSleep, FAKE_KEY } from "./cg-helpers";
import { c } from "./gap-fixtures";
import { poolAddress, SAMPLE_PRICES, sampleSnapshot, type Ticker } from "./samples";

const CASES = [
  { file: "tests/e2e/fixtures/live-sun-2026-11-22.json", now: "2026-11-23T00:30:00.000Z" }, // Sunday 19:30 ET
  { file: "tests/e2e/fixtures/live-replay-wed-2026-12-02.json", now: "2026-12-02T16:00:00.000Z" }, // Wednesday 11:00 ET
];

/** Friday close, Sunday 19:00 ET (+5 %) and Sunday 19:25 ET (+4 %); NVDAx closes at 200. */
function candles(ticker: Ticker) {
  const p = ticker === "NVDAx" ? 200 : SAMPLE_PRICES[ticker];
  return [c("2026-11-23T00:25:00Z", p * 1.04, 200), c("2026-11-23T00:00:00Z", p * 1.05, 300), c("2026-11-20T20:55:00Z", p, 1000)];
}

async function build(nowIso: string) {
  const now = new Date(nowIso);
  const fetch = async (input: string | URL | Request): Promise<Response> => {
    const pool = /\/pools\/([^/]+)\//.exec(String(input instanceof Request ? input.url : input))?.[1];
    if (pool === poolAddress("TSLAx", 1)) return new Response("{}", { status: 429 });
    const ticker = (Object.keys(SAMPLE_PRICES) as Ticker[]).find((t) => [0, 1, 2].some((i) => poolAddress(t, i) === pool))!;
    return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: candles(ticker) } }, meta: {} }), { status: 200 });
  };
  const client = new CgClient({ apiKey: FAKE_KEY, fetch, sleep: fakeSleep().sleep, limiter: countingLimiter().limiter });
  const source = new DataSource({ mode: "auto", client, snapshot: sampleSnapshot, rpc: null, cgCacheTtlMs: 60_000 });
  const universe = await resolveUniverse((req) => sampleSnapshot.lookup("coingecko", req.endpoint, req.params)?.data ?? null);
  const body = await buildLive({ source, snapshot: sampleSnapshot, universe, now }, { obs: "sun19" });
  // The moment of the request is the only thing that changes between runs.
  return JSON.parse(JSON.stringify(body, (k, v) => (k === "fetched_at" ? nowIso : v)));
}

for (const { file, now } of CASES) {
  it(`${file} is up to date`, async () => {
    const body = await build(now);
    if (process.env.UPDATE_FIXTURES === "1") writeFileSync(file, `${JSON.stringify(body, null, 1)}\n`);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(body);
  });
}
