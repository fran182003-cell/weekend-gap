import { describe, expect, it } from "vitest";
import { COINGECKO_RPM, SlidingWindowLimiter } from "@/lib/cg/limiter";

function clock() {
  const state = { t: 0, waits: [] as number[] };
  return {
    state,
    now: () => state.t,
    sleep: async (ms: number) => {
      state.waits.push(ms);
      state.t += ms;
    },
  };
}

describe("SlidingWindowLimiter", () => {
  it("lets 250 requests through in a minute and makes the 251st wait for the window to slide", async () => {
    const c = clock();
    const limiter = new SlidingWindowLimiter({ now: c.now, sleep: c.sleep });
    expect(COINGECKO_RPM).toBe(250);
    for (let i = 0; i < 250; i++) await limiter.acquire();
    expect(c.state.waits).toEqual([]);
    expect(limiter.inWindow()).toBe(250);
    c.state.t = 12_000; // 12 s later
    await limiter.acquire();
    expect(c.state.waits).toEqual([48_000]); // until the first request is 60 s old
    expect(c.state.t).toBe(60_000);
  });

  it("serves concurrent callers in FIFO order and never exceeds the limit in any window", async () => {
    const c = clock();
    const limiter = new SlidingWindowLimiter({ limit: 3, windowMs: 1000, now: c.now, sleep: c.sleep });
    const order: number[] = [];
    const times: number[] = [];
    await Promise.all(
      Array.from({ length: 7 }, (_, i) =>
        limiter.acquire().then(() => {
          order.push(i);
          times.push(c.state.t);
        }),
      ),
    );
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(times).toEqual([0, 0, 0, 1000, 1000, 1000, 2000]);
    for (const t of times) expect(times.filter((x) => x > t - 1000 && x <= t).length).toBeLessThanOrEqual(3);
  });

  it("rejects nonsensical settings", () => {
    expect(() => new SlidingWindowLimiter({ limit: 0 })).toThrow(RangeError);
    expect(() => new SlidingWindowLimiter({ windowMs: 0 })).toThrow(RangeError);
  });
});
