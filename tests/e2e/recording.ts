import { existsSync, readdirSync } from "node:fs";
import { expect, type APIRequestContext } from "@playwright/test";

/**
 * True when `npm run snapshot` has written a recording to data/snapshot/ (the repository has none). Most specs walk
 * through recorded weekends and are skipped without it; no-recording.spec.ts covers the app as cloned.
 */
export const RECORDED = existsSync("data/snapshot") && readdirSync("data/snapshot").some((d) => existsSync(`data/snapshot/${d}/manifest.json`));

export const NEEDS_RECORDING = "needs a local recording: npm run snapshot";

/** Address of a pool of `ticker` in the recording, as /api/ticker reports it. */
export async function recordedPool(request: APIRequestContext, ticker: string): Promise<string> {
  const res = await request.get(`/api/ticker/${ticker}`);
  expect(res.status()).toBe(200);
  const body = JSON.stringify(await res.json());
  const pool = /"pool":(?:\{"address":)?"([1-9A-HJ-NP-Za-km-z]{32,44})"/.exec(body)?.[1];
  expect(pool, "a pool address in the response").toBeTruthy();
  return pool!;
}
