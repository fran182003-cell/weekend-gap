/**
 * NYSE calendar tests. Every expected instant is computed by hand from the
 * official calendar (see NYSE_CALENDAR_SOURCES) and the US DST rules:
 * EDT = UTC−4 (2nd Sunday of March → 1st Sunday of November), EST = UTC−5.
 * 16:00 EDT = 20:00Z, 16:00 EST = 21:00Z, 09:30 EDT = 13:30Z, 09:30 EST = 14:30Z,
 * 13:00 EDT = 17:00Z, 13:00 EST = 18:00Z.
 */
import { describe, expect, it } from "vitest";
import {
  CalendarRangeError,
  NYSE_CALENDAR_SOURCES,
  NYSE_EARLY_CLOSES,
  NYSE_HOLIDAYS,
  addDays,
  completedWeekends,
  dayOfWeek,
  formatEt,
  formatUtc,
  holidayName,
  isTradingDay,
  marketStatus,
  nextTradingDay,
  nyUtcOffset,
  observationTime,
  previousTradingDay,
  sessionFor,
  toNy,
  weekendFor,
  weekendsBetween,
} from "@/lib/gap/calendar";

const iso = (d: Date | null) => d?.toISOString() ?? null;

describe("calendar tables", () => {
  it("cite official NYSE / ICE sources", () => {
    expect(NYSE_CALENDAR_SOURCES.length).toBeGreaterThan(0);
    for (const s of NYSE_CALENDAR_SOURCES) {
      expect(s.url).toMatch(/^https:\/\/(www\.nyse\.com|ir\.theice\.com)\//);
    }
  });

  it("list holidays and early closes only on weekdays, sorted and unique", () => {
    for (const table of [NYSE_HOLIDAYS, NYSE_EARLY_CLOSES]) {
      const dates = table.map((h) => h.date);
      expect([...dates].sort()).toEqual(dates);
      expect(new Set(dates).size).toBe(dates.length);
      for (const d of dates) expect([1, 2, 3, 4, 5]).toContain(dayOfWeek(d));
    }
    // An early close is never also a holiday.
    const holidays = new Set(NYSE_HOLIDAYS.map((h) => h.date));
    for (const e of NYSE_EARLY_CLOSES) expect(holidays.has(e.date)).toBe(false);
  });

  it("have 10 regular holidays per year (+ Carter day of mourning in 2025)", () => {
    const perYear = (y: string) => NYSE_HOLIDAYS.filter((h) => h.date.startsWith(y)).length;
    expect(perYear("2025")).toBe(11);
    expect(perYear("2026")).toBe(10);
    expect(perYear("2027")).toBe(10);
  });
});

describe("date helpers", () => {
  it("adds days across month, year and DST boundaries", () => {
    expect(addDays("2026-03-07", 1)).toBe("2026-03-08");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("rejects malformed and impossible dates", () => {
    expect(() => addDays("2026-2-1", 1)).toThrow(TypeError);
    expect(() => dayOfWeek("2026-02-30")).toThrow(TypeError);
  });

  it("knows the day of week", () => {
    expect(dayOfWeek("2026-04-03")).toBe(5); // Good Friday 2026 is a Friday
    expect(dayOfWeek("2026-01-19")).toBe(1); // MLK 2026 is a Monday
  });

  it("converts instants to New York dates across midnight UTC", () => {
    // 2026-12-05T03:00Z = Fri 2026-12-04 22:00 EST
    expect(toNy(new Date("2026-12-05T03:00:00Z"))).toEqual({ date: "2026-12-04", minutes: 22 * 60, dayOfWeek: 5 });
  });

  it("reports the real New York UTC offset (DST)", () => {
    expect(nyUtcOffset(new Date("2026-07-01T12:00:00Z"))).toBe("-04:00");
    expect(nyUtcOffset(new Date("2026-12-01T12:00:00Z"))).toBe("-05:00");
  });

  it("formats ET and UTC labels", () => {
    const t = new Date("2026-11-27T18:00:00Z");
    expect(formatEt(t)).toBe("Fri 2026-11-27 13:00 ET (EST)");
    expect(formatUtc(t)).toBe("Fri 2026-11-27 18:00 UTC");
    expect(formatEt(new Date("2026-07-02T20:00:00Z"))).toBe("Thu 2026-07-02 16:00 ET (EDT)");
  });
});

describe("trading days and sessions", () => {
  it("closes on weekends and holidays", () => {
    expect(isTradingDay("2026-12-05")).toBe(false); // Saturday
    expect(isTradingDay("2026-12-06")).toBe(false); // Sunday
    expect(isTradingDay("2026-04-03")).toBe(false); // Good Friday
    expect(holidayName("2026-04-03")).toBe("Good Friday");
    expect(isTradingDay("2026-01-19")).toBe(false); // MLK
    expect(isTradingDay("2025-01-09")).toBe(false); // Carter day of mourning
    expect(isTradingDay("2026-12-04")).toBe(true);
    expect(holidayName("2026-12-04")).toBeNull();
  });

  it("uses 09:30-16:00 ET on a regular day (EST)", () => {
    const s = sessionFor("2026-12-04");
    expect(iso(s?.open ?? null)).toBe("2026-12-04T14:30:00.000Z");
    expect(iso(s?.close ?? null)).toBe("2026-12-04T21:00:00.000Z");
    expect(s?.earlyClose).toBe(false);
  });

  it("uses 13:00 ET on scheduled early closes", () => {
    const s = sessionFor("2025-07-03");
    expect(iso(s?.close ?? null)).toBe("2025-07-03T17:00:00.000Z"); // 13:00 EDT
    expect(s?.earlyClose).toBe(true);
    expect(s?.earlyCloseName).toBe("Day before Independence Day");
  });

  it("has no session on a holiday", () => {
    expect(sessionFor("2026-12-25")).toBeNull();
  });

  it("does not invent an early close before Independence Day 2026 (official list has none)", () => {
    expect(sessionFor("2026-07-02")?.earlyClose).toBe(false);
  });

  it("walks to the previous and next trading day", () => {
    expect(previousTradingDay("2026-04-04")).toBe("2026-04-02");
    expect(nextTradingDay("2026-01-17")).toBe("2026-01-20");
    expect(nextTradingDay("2026-12-31")).toBe("2027-01-04");
  });

  it("throws outside the covered range instead of guessing", () => {
    expect(() => isTradingDay("2024-12-31")).toThrow(CalendarRangeError);
    expect(() => isTradingDay("2028-01-03")).toThrow(CalendarRangeError);
    expect(() => weekendFor("2025-01-01")).toThrow(TypeError); // a Wednesday
  });
});

describe("weekend windows", () => {
  it("regular weekend: Fri 16:00 ET → Mon 09:30 ET = 65.5 h", () => {
    const w = weekendFor("2026-12-05");
    expect(w.id).toBe("2026-12-05");
    expect(w.closeDate).toBe("2026-12-04");
    expect(w.openDate).toBe("2026-12-07");
    expect(iso(w.tClose)).toBe("2026-12-04T21:00:00.000Z");
    expect(iso(w.tOpen)).toBe("2026-12-07T14:30:00.000Z");
    expect(w.long).toBe(false);
    expect(w.earlyClose).toBe(false);
    expect(w.holidays).toEqual([]);
    expect(w.durationHours).toBe(65.5);
  });

  it("accepts the Sunday of the weekend too", () => {
    expect(weekendFor("2026-12-06")).toEqual(weekendFor("2026-12-05"));
  });

  it("DST ends 2025-11-02: close in EDT, open in EST, one extra hour", () => {
    const w = weekendFor("2025-11-01");
    expect(iso(w.tClose)).toBe("2025-10-31T20:00:00.000Z"); // Fri 16:00 EDT
    expect(iso(w.tOpen)).toBe("2025-11-03T14:30:00.000Z"); // Mon 09:30 EST
    expect(w.durationHours).toBe(66.5);
    expect(w.long).toBe(false);
  });

  it("DST starts 2026-03-08: close in EST, open in EDT, one hour less", () => {
    const w = weekendFor("2026-03-07");
    expect(iso(w.tClose)).toBe("2026-03-06T21:00:00.000Z"); // Fri 16:00 EST
    expect(iso(w.tOpen)).toBe("2026-03-09T13:30:00.000Z"); // Mon 09:30 EDT
    expect(w.durationHours).toBe(64.5);
  });

  it("Good Friday 2026-04-03: long weekend from Thursday close", () => {
    const w = weekendFor("2026-04-04");
    expect(w.closeDate).toBe("2026-04-02");
    expect(iso(w.tClose)).toBe("2026-04-02T20:00:00.000Z"); // Thu 16:00 EDT
    expect(iso(w.tOpen)).toBe("2026-04-06T13:30:00.000Z"); // Mon 09:30 EDT
    expect(w.long).toBe(true);
    expect(w.holidays).toEqual([{ date: "2026-04-03", name: "Good Friday" }]);
    expect(w.durationHours).toBe(89.5);
  });

  it("MLK 2026-01-19: long weekend to Tuesday open", () => {
    const w = weekendFor("2026-01-17");
    expect(iso(w.tClose)).toBe("2026-01-16T21:00:00.000Z"); // Fri 16:00 EST
    expect(w.openDate).toBe("2026-01-20");
    expect(iso(w.tOpen)).toBe("2026-01-20T14:30:00.000Z"); // Tue 09:30 EST
    expect(w.long).toBe(true);
    expect(w.holidays).toEqual([{ date: "2026-01-19", name: "Martin Luther King, Jr. Day" }]);
    expect(w.durationHours).toBe(89.5);
  });

  it("early close 2026-11-27 (day after Thanksgiving): 13:00 ET, not a long weekend", () => {
    const w = weekendFor("2026-11-28");
    expect(w.closeDate).toBe("2026-11-27");
    expect(iso(w.tClose)).toBe("2026-11-27T18:00:00.000Z"); // Fri 13:00 EST
    expect(iso(w.tOpen)).toBe("2026-11-30T14:30:00.000Z");
    expect(w.earlyClose).toBe(true);
    expect(w.long).toBe(false);
    expect(w.durationHours).toBe(68.5);
  });

  it("Christmas 2026 (Friday): Thursday 13:00 early close and long weekend", () => {
    const w = weekendFor("2026-12-26");
    expect(w.closeDate).toBe("2026-12-24");
    expect(iso(w.tClose)).toBe("2026-12-24T18:00:00.000Z"); // Thu 13:00 EST
    expect(iso(w.tOpen)).toBe("2026-12-28T14:30:00.000Z");
    expect(w.earlyClose).toBe(true);
    expect(w.long).toBe(true);
    expect(w.holidays).toEqual([{ date: "2026-12-25", name: "Christmas Day" }]);
    expect(w.durationHours).toBe(92.5);
  });

  it("Independence Day 2025 (Friday): Thursday 13:00 EDT early close", () => {
    const w = weekendFor("2025-07-05");
    expect(iso(w.tClose)).toBe("2025-07-03T17:00:00.000Z");
    expect(iso(w.tOpen)).toBe("2025-07-07T13:30:00.000Z");
    expect(w.earlyClose).toBe(true);
    expect(w.long).toBe(true);
  });

  it("New Year 2027 (Friday): window crosses the year", () => {
    const w = weekendFor("2027-01-02");
    expect(iso(w.tClose)).toBe("2026-12-31T21:00:00.000Z");
    expect(iso(w.tOpen)).toBe("2027-01-04T14:30:00.000Z");
    expect(w.long).toBe(true);
  });

  it("a midweek holiday does not change the next weekend (Carter, Thu 2025-01-09)", () => {
    const w = weekendFor("2025-01-11");
    expect(w.closeDate).toBe("2025-01-10");
    expect(w.long).toBe(false);
    expect(w.holidays).toEqual([]);
  });

  it("lists weekends by Saturday, inclusive, oldest first", () => {
    const ws = weekendsBetween("2026-11-26", "2026-12-12");
    expect(ws.map((w) => w.id)).toEqual(["2026-11-28", "2026-12-05", "2026-12-12"]);
    expect(weekendsBetween("2026-12-05", "2026-12-05").map((w) => w.id)).toEqual(["2026-12-05"]);
    expect(weekendsBetween("2026-12-06", "2026-12-11")).toEqual([]);
  });

  it("lists the 8 long weekends of 2026", () => {
    const long = weekendsBetween("2026-01-01", "2026-12-31").filter((w) => w.long);
    // MLK, Presidents, Good Friday, Memorial, Juneteenth (Fri), July 3 (Fri), Labor, Christmas (Fri).
    // Thanksgiving (Thu) is not long: the window still starts on Friday (early close).
    // New Year 2027 (Fri) belongs to Saturday 2027-01-02, outside the range.
    expect(long.map((w) => w.id)).toEqual([
      "2026-01-17",
      "2026-02-14",
      "2026-04-04",
      "2026-05-23",
      "2026-06-20",
      "2026-07-04",
      "2026-09-05",
      "2026-12-26",
    ]);
  });

  it("only returns weekends whose Monday open has passed", () => {
    // Sunday 2026-12-06 noon: the 12-05 weekend is still in progress.
    const now = new Date("2026-12-06T17:00:00Z");
    const done = completedWeekends("2026-11-20", now);
    expect(done.map((w) => w.id)).toEqual(["2026-11-21", "2026-11-28"]);
    const afterOpen = completedWeekends("2026-11-20", new Date("2026-12-07T14:30:00Z"));
    expect(afterOpen.map((w) => w.id)).toEqual(["2026-11-21", "2026-11-28", "2026-12-05"]);
  });
});

describe("observation points", () => {
  it("default is Sunday 19:00 ET", () => {
    expect(iso(observationTime(weekendFor("2026-12-05")))).toBe("2026-12-07T00:00:00.000Z");
  });

  it("follows DST: Sunday 2026-03-08 12:00 is already EDT", () => {
    const w = weekendFor("2026-03-07");
    expect(iso(observationTime(w, "sat12"))).toBe("2026-03-07T17:00:00.000Z"); // EST
    expect(iso(observationTime(w, "sun12"))).toBe("2026-03-08T16:00:00.000Z"); // EDT
    expect(iso(observationTime(w, "sun19"))).toBe("2026-03-08T23:00:00.000Z");
  });

  it("always lies inside the closed window", () => {
    for (const w of weekendsBetween("2025-01-01", "2027-12-25")) {
      for (const p of ["sat12", "sun12", "sun19"] as const) {
        const t = observationTime(w, p).getTime();
        expect(t).toBeGreaterThan(w.tClose.getTime());
        expect(t).toBeLessThan(w.tOpen.getTime());
      }
    }
  });
});

describe("market status (Live overlay)", () => {
  it("Saturday: weekend window in progress", () => {
    const s = marketStatus(new Date("2026-12-05T15:00:00Z"));
    expect(s.phase).toBe("weekend");
    expect(s.weekend?.id).toBe("2026-12-05");
    expect(iso(s.nextOpen)).toBe("2026-12-07T14:30:00.000Z");
    expect(s.nextWeekend.id).toBe("2026-12-12");
  });

  it("Wednesday 11:00 ET: open, next window Friday 16:00 ET", () => {
    const s = marketStatus(new Date("2026-12-09T16:00:00Z"));
    expect(s.phase).toBe("open");
    expect(s.weekend).toBeNull();
    expect(iso(s.sessionClose)).toBe("2026-12-09T21:00:00.000Z");
    expect(iso(s.nextWeekend.tClose)).toBe("2026-12-11T21:00:00.000Z");
  });

  it("window boundaries: open at t_close − 1 ms, weekend at t_close, open again at t_open", () => {
    const w = weekendFor("2026-12-05");
    expect(marketStatus(new Date(w.tClose.getTime() - 1)).phase).toBe("open");
    expect(marketStatus(w.tClose).phase).toBe("weekend");
    expect(marketStatus(new Date(w.tOpen.getTime() - 1)).phase).toBe("weekend");
    expect(marketStatus(w.tOpen).phase).toBe("open");
  });

  it("Friday after an early close is already the weekend", () => {
    const s = marketStatus(new Date("2026-11-27T19:00:00Z")); // 14:00 EST
    expect(s.phase).toBe("weekend");
    expect(s.weekend?.id).toBe("2026-11-28");
  });

  it("Good Friday counts as part of the long weekend", () => {
    const s = marketStatus(new Date("2026-04-03T16:00:00Z"));
    expect(s.phase).toBe("weekend");
    expect(s.weekend?.id).toBe("2026-04-04");
  });

  it("MLK Monday morning is still the weekend, until Tuesday 09:30 ET", () => {
    const s = marketStatus(new Date("2026-01-19T15:00:00Z"));
    expect(s.phase).toBe("weekend");
    expect(iso(s.nextOpen)).toBe("2026-01-20T14:30:00.000Z");
  });

  it("Thanksgiving Thursday is a midweek holiday, not a weekend", () => {
    const s = marketStatus(new Date("2026-11-26T17:00:00Z"));
    expect(s.phase).toBe("holiday");
    expect(s.holiday).toBe("Thanksgiving Day");
    expect(iso(s.nextOpen)).toBe("2026-11-27T14:30:00.000Z");
    expect(s.nextWeekend.id).toBe("2026-11-28");
  });

  it("weekday night is overnight, with the next open", () => {
    const s = marketStatus(new Date("2026-12-09T23:00:00Z")); // Wed 18:00 EST
    expect(s.phase).toBe("overnight");
    expect(iso(s.nextOpen)).toBe("2026-12-10T14:30:00.000Z");
    const early = marketStatus(new Date("2026-12-10T13:00:00Z")); // Thu 08:00 EST
    expect(early.phase).toBe("overnight");
    expect(iso(early.nextOpen)).toBe("2026-12-10T14:30:00.000Z");
  });
});
