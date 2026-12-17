/**
 * Helpers for the cg.* tests: a fake `fetch` that answers CoinGecko and Solana RPC requests with the invented samples
 * of samples.ts and records what was asked. No network, no real key (the tests use an obviously fake one).
 */
import { FAKE_KEY, sampleFor } from "./samples";

export { FAKE_KEY };

export interface SeenRequest {
  url: URL;
  /** Which auth header was sent (never its value). */
  authHeader: "pro" | "demo" | "none";
  keyMatches: boolean;
  method: string;
  body?: unknown;
}

export type Scripted = { status: number; body?: string; headers?: Record<string, string> } | "network-error" | "timeout";

/**
 * Fake fetch. `script` (consumed in order) overrides the next responses; after it is exhausted, requests are served
 * from the samples (404 if there is none).
 */
export function fakeFetch(script: Scripted[] = []) {
  const seen: SeenRequest[] = [];
  const queue = [...script];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    const pro = headers.get("x-cg-pro-api-key");
    const demo = headers.get("x-cg-demo-api-key");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    seen.push({
      url,
      authHeader: pro ? "pro" : demo ? "demo" : "none",
      keyMatches: (pro ?? demo) === FAKE_KEY,
      method,
      body,
    });
    const next = queue.shift();
    if (next === "network-error") throw new TypeError("fetch failed");
    if (next === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (next) return new Response(next.body ?? "{}", { status: next.status, headers: next.headers });

    const rpc = method === "POST" && body ? (body as { method: string; params: unknown[] }) : null;
    const sample = rpc
      ? sampleFor("solana-rpc", rpc.method, rpc.params)
      : sampleFor("coingecko", url.pathname.replace(/^\/api\/v3/, ""), Object.fromEntries(url.searchParams));
    if (sample === undefined) return new Response(JSON.stringify({ error: "not recorded" }), { status: 404 });
    return new Response(sample, { status: 200, headers: { "content-type": "application/json" } });
  };
  return { fetch: fn, seen };
}

/** Sleep that records the requested waits and returns at once. */
export function fakeSleep() {
  const waits: number[] = [];
  return {
    waits,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
}

/** Limiter that never waits but counts acquisitions. */
export function countingLimiter() {
  const state = { count: 0 };
  return {
    state,
    limiter: {
      acquire: async () => {
        state.count++;
      },
    },
  };
}
