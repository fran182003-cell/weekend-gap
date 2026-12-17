// Abuse limits of the wallet route (security review M1). `/api/wallet/<address>` is public and every new address
// misses the caches, so without limits anyone could spend the CoinGecko quota (Analyst wallet balances) and fill the
// shared limiter that the live overlay also waits on. Three layers:
//
//   1. per client (IP): at most `perClientPerMinute` wallet reads per minute (default 10) → HTTP 429 `rate_limited`;
//   2. a CoinGecko budget of its own for wallet reads: a bounded sliding window (default 60 requests per minute, at
//      most 20 waiting, at most 5 s of wait) in front of the shared 250 RPM limiter, so `/api/live` never queues
//      behind more than 60 wallet calls a minute;
//   3. a daily cap of wallet CoinGecko calls (default 5,000 per UTC day).
// When 2 or 3 says no, the call is answered from the snapshot if it was recorded (prices of the universe are) and
// labelled `rate_limited`; otherwise it fails as `coingecko_rate_limited` and the wallet is read from the Solana RPC.
//
// Pure (no server-only imports, clock injectable) so the tests run it directly.
import { LRUCache } from "lru-cache";

import { CgError } from "../cg/client";
import type { CgRequest } from "../cg/endpoints";
import { LimiterBusyError, SlidingWindowLimiter } from "../cg/limiter";
import type { DataSource, SourceResult } from "../data/source";
import type { HoldingsReader } from "../solana/holdings";

export const WALLET_PER_CLIENT_PER_MINUTE = 10;
export const WALLET_CG_RPM = 60;
export const WALLET_CG_MAX_QUEUE = 20;
export const WALLET_CG_MAX_WAIT_MS = 5_000;
export const WALLET_CG_DAILY_BUDGET = 5_000;
/** Global ceiling of wallet reads (all clients together) per minute: a flood from many /64s cannot exhaust the Solana RPC either. */
export const WALLET_GLOBAL_PER_MINUTE = 120;

// ---------------------------------------------------------------------------------------------------------------
// 1. Per client
// ---------------------------------------------------------------------------------------------------------------

export interface ClientCheck {
  allowed: boolean;
  /** Seconds until the oldest request of the window expires (only when refused). */
  retryAfterSeconds: number;
}

/** Sliding log per client key (IP), kept in an LRU so a flood of distinct keys cannot grow memory without bound. */
export class ClientRateLimiter {
  readonly limit: number;
  readonly windowMs: number;
  private readonly now: () => number;
  private readonly log: LRUCache<string, number[]>;

  constructor({ limit, windowMs = 60_000, maxClients = 10_000, now = Date.now }: { limit: number; windowMs?: number; maxClients?: number; now?: () => number }) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be a positive integer");
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.log = new LRUCache<string, number[]>({ max: maxClients });
  }

  check(key: string): ClientCheck {
    const t = this.now();
    const times = (this.log.get(key) ?? []).filter((x) => x > t - this.windowMs);
    if (times.length >= this.limit) {
      this.log.set(key, times);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((times[0] + this.windowMs - t) / 1000)) };
    }
    times.push(t);
    this.log.set(key, times);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/**
 * Client key of a request: `x-real-ip`, else the first `x-forwarded-for` entry, else "unknown". Behind a proxy both are
 * set by the platform (a client cannot spoof them); behind another host, put a proxy in front that overwrites them.
 */
export function clientKey(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return groupIpv6(real.slice(0, 64));
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return groupIpv6(forwarded.slice(0, 64));
  return "unknown";
}

/** IPv6 addresses are limited per /64 (one subscriber owns a whole /64, so per-address keys are free to rotate); IPv4 and anything else stay as is. */
export function groupIpv6(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip; // IPv4, or IPv4-mapped IPv6 (::ffff:1.2.3.4): left alone
  const [head, tail] = ip.split("::");
  const first = head === "" ? [] : head.split(":");
  const last = tail === undefined || tail === "" ? [] : tail.split(":");
  const groups = tail === undefined ? first : [...first, ...Array(Math.max(0, 8 - first.length - last.length)).fill("0"), ...last];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) return ip;
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

// ---------------------------------------------------------------------------------------------------------------
// 2 + 3. CoinGecko budget of the wallet route
// ---------------------------------------------------------------------------------------------------------------

/** Calls per UTC day; `take()` is false once the budget is spent. */
export class DailyBudget {
  readonly limit: number;
  private readonly now: () => number;
  private day = "";
  private used = 0;

  constructor({ limit, now = Date.now }: { limit: number; now?: () => number }) {
    if (!Number.isInteger(limit) || limit < 0) throw new RangeError("limit must be a non-negative integer");
    this.limit = limit;
    this.now = now;
  }

  take(): boolean {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.used = 0;
    }
    if (this.used >= this.limit) return false;
    this.used++;
    return true;
  }

  spent(): number {
    return this.used;
  }
}

export interface WalletCgGate {
  limiter: SlidingWindowLimiter;
  daily: DailyBudget;
}

/**
 * The data source as seen by the wallet route: every CoinGecko call first passes the wallet gate. A refused call
 * is answered from the snapshot when recorded (labelled `rate_limited`), else it throws `CgError("rate_limited")`,
 * which `readWalletHoldings` turns into an issue (and the amounts then come from the Solana RPC).
 */
export function gatedReader(ds: Pick<DataSource, "cg" | "rpc" | "snapshot">, gate: WalletCgGate): HoldingsReader {
  return {
    rpc: ds.rpc.bind(ds),
    async cg<T = unknown>(req: CgRequest): Promise<SourceResult<T>> {
      let allowed = gate.daily.take();
      if (allowed) {
        try {
          await gate.limiter.acquire();
        } catch (err) {
          // By name: Next can bundle the limiter module twice (see lib/solana/holdings.ts, isNamed).
          if (!(err instanceof LimiterBusyError) && !(err instanceof Error && err.name === "LimiterBusyError")) throw err;
          allowed = false;
        }
      }
      if (allowed) return ds.cg<T>(req);
      const hit = ds.snapshot()?.lookup<T>("coingecko", req.endpoint, req.params);
      if (hit) return { data: hit.data, receipt: hit.receipt, origin: "snapshot", fallback: "rate_limited" };
      throw new CgError("rate_limited", req.endpoint, "wallet budget busy");
    },
  };
}

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value?.trim());
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export interface WalletLimits {
  perClient: ClientRateLimiter;
  /** All clients together (key "all"). */
  global: ClientRateLimiter;
  gate: WalletCgGate;
}

/** From the environment: `WALLET_RATE_LIMIT_PER_MIN` (per client, default 10), `WALLET_CG_DAILY_BUDGET` (default 5,000). */
export function walletLimitsFromEnv(env: Record<string, string | undefined> = process.env): WalletLimits {
  return {
    perClient: new ClientRateLimiter({ limit: positiveInt(env.WALLET_RATE_LIMIT_PER_MIN, WALLET_PER_CLIENT_PER_MINUTE) }),
    global: new ClientRateLimiter({ limit: positiveInt(env.WALLET_GLOBAL_RATE_LIMIT_PER_MIN, WALLET_GLOBAL_PER_MINUTE), maxClients: 1 }),
    gate: {
      limiter: new SlidingWindowLimiter({ limit: WALLET_CG_RPM, windowMs: 60_000, maxQueue: WALLET_CG_MAX_QUEUE, maxWaitMs: WALLET_CG_MAX_WAIT_MS }),
      daily: new DailyBudget({ limit: positiveInt(env.WALLET_CG_DAILY_BUDGET, WALLET_CG_DAILY_BUDGET) }),
    },
  };
}

const GLOBAL_KEY = Symbol.for("weekend-gap.wallet-limits");
type GlobalWithLimits = typeof globalThis & { [GLOBAL_KEY]?: WalletLimits };

/** Process-wide limits (kept across hot reloads in `next dev`). */
export function getWalletLimits(): WalletLimits {
  const g = globalThis as GlobalWithLimits;
  g[GLOBAL_KEY] ??= walletLimitsFromEnv();
  return g[GLOBAL_KEY];
}

/** Drop the process-wide limits (tests). */
export function resetWalletLimits(): void {
  delete (globalThis as GlobalWithLimits)[GLOBAL_KEY];
}
