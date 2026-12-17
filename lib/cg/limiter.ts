// Sliding-window rate limiter: at most `limit` requests in any `windowMs` window (CoinGecko Analyst: 250 RPM,
// shared by the app server and the snapshot script). Callers are served in FIFO order. Clock and sleep are
// injectable so the tests do not wait.
//
// Optionally bounded (security review M1): `maxQueue` caps the callers waiting for a slot and `maxWaitMs` caps how
// long one caller may wait. A caller over either bound is rejected with `LimiterBusyError` instead of queueing
// forever; the public routes turn that into a `rate_limited` answer. The shared CoinGecko limiter stays unbounded
// (the snapshot script must wait its turn); the wallet route gets its own bounded one (lib/wallet/limits.ts).

export const COINGECKO_RPM = 250;

export interface Limiter {
  /** Resolves when one more request may be sent; counts that request. */
  acquire(): Promise<void>;
}

export interface SlidingWindowOptions {
  limit?: number;
  windowMs?: number;
  /** Callers allowed to wait for a slot at the same time (default: unbounded). */
  maxQueue?: number;
  /** Longest a caller may wait for a slot, from `acquire()` (default: unbounded). */
  maxWaitMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** The limiter is full: the caller was not queued (`maxQueue`) or would wait longer than `maxWaitMs`. */
export class LimiterBusyError extends Error {
  readonly reason: "queue_full" | "wait_too_long";
  constructor(reason: "queue_full" | "wait_too_long") {
    super(`rate limiter busy: ${reason.replace("_", " ")}`);
    this.name = "LimiterBusyError";
    this.reason = reason;
  }
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class SlidingWindowLimiter implements Limiter {
  readonly limit: number;
  readonly windowMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  readonly maxQueue: number;
  readonly maxWaitMs: number;
  private readonly sent: number[] = [];
  private queue: Promise<void> = Promise.resolve();
  private waiting = 0;

  constructor({
    limit = COINGECKO_RPM,
    windowMs = 60_000,
    maxQueue = Number.POSITIVE_INFINITY,
    maxWaitMs = Number.POSITIVE_INFINITY,
    now = Date.now,
    sleep = realSleep,
  }: SlidingWindowOptions = {}) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be a positive integer");
    if (!(windowMs > 0)) throw new RangeError("windowMs must be positive");
    if (!(maxQueue >= 1)) throw new RangeError("maxQueue must be at least 1");
    if (!(maxWaitMs >= 0)) throw new RangeError("maxWaitMs must not be negative");
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxQueue = maxQueue;
    this.maxWaitMs = maxWaitMs;
    this.now = now;
    this.sleep = sleep;
  }

  acquire(): Promise<void> {
    if (this.waiting >= this.maxQueue) return Promise.reject(new LimiterBusyError("queue_full"));
    this.waiting++;
    const startedAt = this.now();
    const turn = this.queue.then(() => this.waitForSlot(startedAt)).finally(() => {
      this.waiting--;
    });
    // Keep the chain alive even if a sleep rejects or a caller is turned away.
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  /** Callers waiting for a slot right now. */
  queued(): number {
    return this.waiting;
  }

  /** Requests counted in the current window (for tests and /api/health). */
  inWindow(): number {
    this.prune(this.now());
    return this.sent.length;
  }

  private prune(t: number): void {
    while (this.sent.length > 0 && this.sent[0] <= t - this.windowMs) this.sent.shift();
  }

  private async waitForSlot(startedAt: number): Promise<void> {
    for (;;) {
      const t = this.now();
      this.prune(t);
      if (this.sent.length < this.limit) {
        this.sent.push(t);
        return;
      }
      const wait = Math.max(1, this.sent[0] + this.windowMs - t);
      if (t - startedAt + wait > this.maxWaitMs) throw new LimiterBusyError("wait_too_long");
      await this.sleep(wait);
    }
  }
}

/** One limiter per process for CoinGecko (server and scripts). */
let shared: SlidingWindowLimiter | null = null;
export function sharedCoinGeckoLimiter(): SlidingWindowLimiter {
  shared ??= new SlidingWindowLimiter({ limit: COINGECKO_RPM, windowMs: 60_000 });
  return shared;
}
