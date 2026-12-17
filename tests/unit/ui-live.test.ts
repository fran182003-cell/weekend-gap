/**
 * Live overlay view helpers (A12b): lib/ui/live.ts over two LiveResponse fixtures built by the real builder
 * from invented candles (live-fixtures.test.ts): Sunday 2026-11-22 19:30 ET (live, one TSLAx pool rate-limited) and Wednesday 2026-12-02
 * 11:00 ET (market open, replay). The same fixtures drive the e2e test (tests/e2e/live.spec.ts).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { LiveResponse } from "@/lib/live/types";
import { countdown, liveRowView, nextWindowAt, replayBanner } from "@/lib/ui/live";

const load = (name: string) => JSON.parse(readFileSync(`tests/e2e/fixtures/${name}`, "utf8")) as LiveResponse;
const sun = load("live-sun-2026-11-22.json");
const wed = load("live-replay-wed-2026-12-02.json");

describe("countdown", () => {
  it("formats hours and days", () => {
    expect(countdown(53 * 3600 * 1000)).toBe("2d 05h 00m");
    expect(countdown(3_723_000)).toBe("01:02:03");
    expect(countdown(-5)).toBe("00:00:00");
  });
});

describe("replayBanner", () => {
  it("market open: fixed sentence, next window Fri 16:00 ET, countdown only with a clock", () => {
    expect(nextWindowAt(wed)).toBe(Date.parse("2026-12-04T21:00:00Z"));
    const server = replayBanner(wed, null);
    expect(server.title).toBe("Market open: the weekend gap is closed.");
    expect(server.countdown).toBe("Next window: Fri 16:00 ET.");
    const b = replayBanner(wed, Date.parse(wed.as_of));
    expect(b.countdown).toBe("Next window: Fri 16:00 ET (in 2d 05h 00m).");
    expect(b.tone).toBe("open");
  });

  it("no live data during a weekend: the API label and the time NYSE reopens", () => {
    const off: LiveResponse = {
      ...sun,
      rows: [],
      live: { state: "replay", reason: "snapshot_mode", label: "Live prices are off (DATA_MODE=snapshot): showing recorded data.", observation: null, refresh_after_s: 60 },
    };
    const b = replayBanner(off, Date.parse(sun.as_of));
    expect(b.title).toBe(off.live.label);
    expect(b.countdown).toBe("NYSE closed now: the weekend gap is open until Mon 09:30 ET (in 14:00:00).");
    expect(b.tone).toBe("closed");
  });
});

describe("liveRowView", () => {
  it("NVDAx on Sunday 19:30 ET: C_fri, latest price and age, m_now and m with their checks", () => {
    const nvda = sun.rows.find((r) => r.ticker === "NVDAx")!;
    const v = liveRowView(nvda, sun.receipts, sun.live.observation?.label ?? null);
    expect(v.cFri).toBeCloseTo(200, 10);
    expect(v.last).toBeCloseTo(208, 10);
    expect(v.lastAge).toBe("5 min ago");
    expect(v.stale).toBe(false);
    expect(v.mNowCheck?.calculation).toMatch(/^m_now = 208\.00 \/ 200\.00 − 1 = \+4\.00 %$/);
    expect(v.mCheck?.calculation).toBe("m = 210.00 / 200.00 − 1 = +5.00 %");
    expect(v.mNowCheck?.receipts.length).toBeGreaterThan(0);
    expect(v.mNowCheck?.receipts.every((r) => r.origin === "live")).toBe(true);
    expect(v.notes).toEqual([]);
  });

  it("warnings in plain words: pool unavailable, old price, error row, P_obs pending", () => {
    const tsla = sun.rows.find((r) => r.ticker === "TSLAx")!;
    expect(liveRowView(tsla, sun.receipts, null).notes.join(" ")).toMatch(/rate limited by the API.*ranking may be incomplete/);

    const nvda = sun.rows.find((r) => r.ticker === "NVDAx")!;
    const old = liveRowView({ ...nvda, last: { ...nvda.last!, age_min: 125, stale: true }, warnings: ["stale_price"] }, sun.receipts, null);
    expect(old.stale).toBe(true);
    expect(old.lastAge).toBe("2 h 5 min ago");
    expect(old.notes).toContain("Price is old: last trade more than 60 min ago.");

    const err = liveRowView({ ...nvda, status: "error", error: "network_error", last: null, m_now: null, m: null, verify: {} }, sun.receipts, null);
    expect(err.notes).toContain("Price unavailable: network error.");
    expect(err.mNowCheck).toBeNull();

    const pending = liveRowView({ ...nvda, m: null, p_obs: { ...nvda.p_obs!, status: "pending", price: null } }, sun.receipts, "Sunday 19:00 ET");
    expect(pending.mNote).toBe("after Sunday 19:00 ET");
    expect(liveRowView({ ...nvda, m: null, p_obs: null }, sun.receipts, null).mNote).toBe("n/a (holiday window)");
  });
});
