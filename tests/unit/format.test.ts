import { describe, expect, it } from "vitest";
import {
  formatCi,
  formatEtDateTime,
  formatEtDay,
  formatEtTime,
  formatPct,
  formatRawNumber,
  formatUsd,
  formatUsdCompact,
  formatUtcAndEt,
  formatWeekendRange,
  formatUtcDate,
  formatUtcDateTime,
  isSmallSample,
  shortHash,
} from "@/lib/ui/format";

describe("formatPct", () => {
  it("formats fractions as percentages", () => {
    expect(formatPct(0.0123)).toBe("1.2%");
    expect(formatPct(0.5, { digits: 0 })).toBe("50%");
  });
  it("uses a real minus sign and optional plus", () => {
    expect(formatPct(-0.034)).toBe("−3.4%");
    expect(formatPct(0.034, { signed: true })).toBe("+3.4%");
  });
  it("never prints negative zero", () => {
    expect(formatPct(-0.00001)).toBe("0.0%");
    expect(formatPct(0, { signed: true })).toBe("0.0%");
  });
  it("handles non-finite input", () => {
    expect(formatPct(Number.NaN)).toBe("n/a");
  });
});

describe("formatCi", () => {
  it("formats a Wilson interval", () => {
    expect(formatCi([0.312, 0.584])).toBe("[31.2–58.4%]");
  });
  it("handles non-finite bounds", () => {
    expect(formatCi([Number.NaN, 0.5])).toBe("[n/a]");
  });
});

describe("isSmallSample", () => {
  it("flags n < 20", () => {
    expect(isSmallSample(19)).toBe(true);
    expect(isSmallSample(20)).toBe(false);
  });
});

describe("dates", () => {
  it("formats in UTC regardless of local zone", () => {
    expect(formatUtcDateTime("2026-12-03T14:05:00Z")).toBe("Dec 3, 2026, 14:05 UTC");
    expect(formatUtcDate("2026-12-03T23:59:00Z")).toBe("Dec 3, 2026");
  });
  it("returns invalid input unchanged", () => {
    expect(formatUtcDateTime("not a date")).toBe("not a date");
  });
});

describe("shortHash", () => {
  it("shortens long hashes and keeps short ones", () => {
    expect(shortHash("0123456789abcdef")).toBe("012345…cdef");
    expect(shortHash("abc")).toBe("abc");
  });
});

describe("ET and USD helpers (A9/V1)", () => {
  it("formats New York wall-clock time with DST", () => {
    // 2026-11-23 is EST (UTC−5): 14:30Z = 09:30 ET.
    expect(formatEtDateTime("2026-11-23T14:30:00Z")).toBe("Mon, Nov 23, 09:30 ET");
    expect(formatEtTime("2026-11-23T13:55:00Z")).toBe("08:55");
    expect(formatEtDay("2026-11-23T13:55:00Z")).toBe("Mon, Nov 23");
    // 2026-07-06 is EDT (UTC−4): 13:30Z = 09:30 ET.
    expect(formatEtTime("2026-07-06T13:30:00Z")).toBe("09:30");
    expect(formatUtcAndEt("2026-11-20T21:00:00Z")).toBe("Nov 20, 2026, 21:00 UTC · Fri, Nov 20, 16:00 ET");
  });
  it("formats USD prices, compact amounts, raw numbers and weekend ranges", () => {
    expect(formatUsd(123.45678901234)).toBe("$123.46");
    expect(formatUsd(0.1234567)).toBe("$0.123457");
    expect(formatUsdCompact(3_210_000)).toBe("$3.21M");
    expect(formatUsdCompact(123_456)).toBe("$123.46k");
    expect(formatUsdCompact(640.2)).toBe("$640");
    expect(formatRawNumber(35)).toBe("35");
    expect(formatRawNumber(123.45678901234)).toBe("123.456789");
    expect(formatWeekendRange("2026-11-20", "2026-11-23")).toBe("Nov 20–23, 2026");
    expect(formatWeekendRange("2026-10-30", "2026-11-02")).toBe("Oct 30 – Nov 2, 2026");
    expect(formatWeekendRange("2025-12-31", "2026-01-02")).toBe("Dec 31, 2025 – Jan 2, 2026");
  });
});
