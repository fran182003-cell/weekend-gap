// The only door to the CoinGecko API (server only).
//
// - Transport: the official SDK `@coingecko/coingecko-typescript` 9.1.0 (`client.get(path, { query })`, which handles
//   the base URL per plan and the auth header), read as a raw `Response` so the receipt hashes the exact body.
// - Limit: shared sliding-window limiter, 250 requests per minute (each attempt counts).
// - Retries: 429, 5xx and network errors / timeouts, at most 3 retries with exponential backoff (honours
//   `Retry-After`). The SDK's own retries are off so there is a single policy.
// - Every call returns `{ data, receipt, body }`: `body` is the raw text (the snapshot script stores it verbatim).
//
// The key comes from `COINGECKO_PRO_API_KEY` and only travels in the `x-cg-pro-api-key` header (`x-cg-demo-api-key`
// with `COINGECKO_PLAN=demo`). It is never logged, put in an error message, a receipt or a file.
import "server-only";

import { APIConnectionTimeoutError, APIError, Coingecko } from "@coingecko/coingecko-typescript";

import type { CgRequest } from "./endpoints";
import { byteLength, sha256Hex } from "./hash";
import { sharedCoinGeckoLimiter, type Limiter } from "./limiter";
import type { QueryParams, Receipt } from "./receipt";

export type CgPlan = "pro" | "demo";

export type CgErrorKind =
  | "no_key" // no key configured
  | "auth" // 401 / 403: key missing, wrong, expired or not allowed for the endpoint
  | "rate_limited" // 429 after all retries
  | "upstream" // 5xx after all retries
  | "network" // connection error or timeout after all retries
  | "client" // other 4xx (bad params, unknown pool, ...)
  | "invalid_body"; // 200 with a body that is not JSON

export class CgError extends Error {
  readonly kind: CgErrorKind;
  readonly status: number | null;
  readonly endpoint: string;
  readonly attempts: number;

  constructor(kind: CgErrorKind, endpoint: string, message: string, status: number | null = null, attempts = 0) {
    super(`CoinGecko ${endpoint}: ${message}`);
    this.name = "CgError";
    this.kind = kind;
    this.status = status;
    this.endpoint = endpoint;
    this.attempts = attempts;
  }
}

export interface CgResponse<T> {
  data: T;
  receipt: Receipt;
  /** Raw body exactly as received (its sha256 is `receipt.sha256`). */
  body: string;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface CgClientOptions {
  apiKey: string;
  plan?: CgPlan;
  /** Injected in tests (recorded responses); defaults to the global fetch. */
  fetch?: FetchLike;
  limiter?: Limiter;
  /** Retries after the first attempt (default 3). */
  maxRetries?: number;
  /** First backoff in ms; doubles on each retry (default 500 ms: 0.5 s, 1 s, 2 s). */
  backoffMs?: number;
  /** Upper bound for a `Retry-After` wait (default 60 s). */
  maxRetryAfterMs?: number;
  /** Per-attempt timeout (default 30 s). */
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class CgClient {
  readonly plan: CgPlan;
  // ECMAScript-private: the SDK instance holds the key, so it must not show up in JSON.stringify / console.log.
  readonly #sdk: Coingecko;
  private readonly limiter: Limiter;
  private readonly maxRetries: number;
  private readonly backoffMs: number;
  private readonly maxRetryAfterMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(options: CgClientOptions) {
    const apiKey = options.apiKey?.trim();
    if (!apiKey) throw new CgError("no_key", "-", "no API key configured (COINGECKO_PRO_API_KEY)");
    this.plan = options.plan ?? "pro";
    this.limiter = options.limiter ?? sharedCoinGeckoLimiter();
    this.maxRetries = options.maxRetries ?? 3;
    this.backoffMs = options.backoffMs ?? 500;
    this.maxRetryAfterMs = options.maxRetryAfterMs ?? 60_000;
    this.sleep = options.sleep ?? realSleep;
    this.now = options.now ?? Date.now;
    this.#sdk = new Coingecko({
      // baseURL: null so a stray COINGECKO_BASE_URL in the environment cannot redirect the key elsewhere.
      baseURL: null,
      environment: this.plan,
      proAPIKey: this.plan === "pro" ? apiKey : null,
      demoAPIKey: this.plan === "demo" ? apiKey : null,
      maxRetries: 0,
      timeout: options.timeoutMs ?? 30_000,
      logLevel: "off",
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  toJSON(): { plan: CgPlan } {
    return { plan: this.plan };
  }

  /** GET one endpoint. Resolves with the parsed body and its receipt, or rejects with a `CgError`. */
  async request<T = unknown>(req: CgRequest): Promise<CgResponse<T>> {
    const { endpoint } = req;
    const query = definedParams(req.params);
    let attempt = 0;
    for (;;) {
      attempt++;
      try {
        await this.limiter.acquire();
      } catch (err) {
        // A bounded limiter turned the request away: same outcome as a 429, without spending a call.
        if (err instanceof Error && err.name === "LimiterBusyError") throw new CgError("rate_limited", endpoint, "local rate limiter busy", null, attempt);
        throw err;
      }
      let failure: { kind: CgErrorKind; status: number | null; retryAfterMs: number | null; detail: string };
      try {
        const res = await this.#sdk.get(endpoint, { query }).asResponse();
        const body = await res.text();
        const fetchedAt = new Date(this.now()).toISOString();
        let data: T;
        try {
          data = JSON.parse(body) as T;
        } catch {
          throw new CgError("invalid_body", endpoint, `HTTP ${res.status} with a body that is not JSON`, res.status, attempt);
        }
        const receipt: Receipt = {
          source: "coingecko",
          endpoint,
          params: { ...query },
          fetched_at: fetchedAt,
          sha256: sha256Hex(body),
          bytes: byteLength(body),
          status: res.status,
          origin: "live",
        };
        return { data, receipt, body };
      } catch (err) {
        if (err instanceof CgError) throw err;
        failure = classify(err);
      }
      const retryable = failure.kind === "rate_limited" || failure.kind === "upstream" || failure.kind === "network";
      if (!retryable || attempt > this.maxRetries) {
        const what = failure.status !== null ? `HTTP ${failure.status}` : failure.detail;
        throw new CgError(failure.kind, endpoint, `${what} after ${attempt} attempt${attempt === 1 ? "" : "s"}`, failure.status, attempt);
      }
      const backoff = this.backoffMs * 2 ** (attempt - 1);
      const wait = failure.retryAfterMs !== null ? Math.max(backoff, Math.min(failure.retryAfterMs, this.maxRetryAfterMs)) : backoff;
      await this.sleep(wait);
    }
  }
}

function definedParams(params: QueryParams): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined) out[k] = v;
  return out;
}

function classify(err: unknown): { kind: CgErrorKind; status: number | null; retryAfterMs: number | null; detail: string } {
  if (err instanceof APIConnectionTimeoutError) return { kind: "network", status: null, retryAfterMs: null, detail: "timeout" };
  if (err instanceof APIError && typeof err.status === "number") {
    const status = err.status;
    const retryAfterMs = parseRetryAfter(err.headers instanceof Headers ? err.headers.get("retry-after") : null);
    if (status === 401 || status === 403) return { kind: "auth", status, retryAfterMs: null, detail: "" };
    if (status === 429) return { kind: "rate_limited", status, retryAfterMs, detail: "" };
    if (status >= 500) return { kind: "upstream", status, retryAfterMs, detail: "" };
    return { kind: "client", status, retryAfterMs: null, detail: "" };
  }
  // APIConnectionError or anything thrown by fetch: a network failure. Never echo the error text (it could
  // include request details); the kind is enough.
  return { kind: "network", status: null, retryAfterMs: null, detail: "network error" };
}

/** `Retry-After` in seconds or as an HTTP date → ms (null if absent or invalid). */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

/** Environment variables read: `COINGECKO_PRO_API_KEY`, `COINGECKO_PLAN`. */
export type CgEnv = Record<string, string | undefined>;

/** Whether a key is configured (for /api/health: never returns or logs the key itself). */
export function hasCoinGeckoKey(env: CgEnv = process.env): boolean {
  return Boolean(env.COINGECKO_PRO_API_KEY?.trim());
}

export function parsePlan(value: string | undefined): CgPlan {
  return value?.trim().toLowerCase() === "demo" ? "demo" : "pro";
}

/** Client configured from the environment, or `null` when there is no key. */
export function cgClientFromEnv(env: CgEnv = process.env, overrides: Partial<CgClientOptions> = {}): CgClient | null {
  const apiKey = env.COINGECKO_PRO_API_KEY?.trim();
  if (!apiKey) return null;
  return new CgClient({ plan: parsePlan(env.COINGECKO_PLAN), ...overrides, apiKey });
}
