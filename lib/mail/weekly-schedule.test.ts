import { describe, expect, it } from "vitest";

import { weeklyExpiresAt, weeklySendDue, weeklyWeekLabel } from "./weekly-schedule";

/**
 * All instants are UTC; the module works in the report timezone (+08:00). The
 * cases pin the edges that would silently mail the wrong week: Sunday night in
 * UTC is already Monday in Hong Kong, the expiry minute, and the ISO week that
 * spans a year boundary.
 */
describe("weeklyWeekLabel", () => {
  it.each([
    ["Monday 09:00 HK", "2026-11-16T01:00:00Z", "2026-W47"],
    ["Sunday 23:59 HK, the last minute of the week", "2026-11-22T15:59:00Z", "2026-W47"],
    ["Monday 00:30 HK, the first minutes of the next week", "2026-11-22T16:30:00Z", "2026-W48"],
  ])("%s -> %s", (_label, instant, expected) => {
    expect(weeklyWeekLabel(new Date(instant))).toBe(expected);
  });

  it("labels a New Year week by its Thursday's year, not by the calendar date", () => {
    // 2027-01-01 04:00 HK is still ISO week 53 of 2026.
    expect(weeklyWeekLabel(new Date("2026-12-31T20:00:00Z"))).toBe("2026-W53");
  });
});

describe("weeklyExpiresAt", () => {
  it("is the next Monday 00:00 in the report timezone", () => {
    expect(weeklyExpiresAt(new Date("2026-11-16T01:00:00Z")).toISOString()).toBe("2026-11-22T16:00:00.000Z");
    expect(weeklyExpiresAt(new Date("2026-11-22T15:59:00Z")).toISOString()).toBe("2026-11-22T16:00:00.000Z");
  });

  it("stays correct across a year boundary", () => {
    expect(weeklyExpiresAt(new Date("2026-12-31T20:00:00Z")).toISOString()).toBe("2027-01-03T16:00:00.000Z");
  });

  it("is later than the instant it is computed from", () => {
    const now = new Date("2026-11-19T05:00:00Z");
    expect(weeklyExpiresAt(now).getTime()).toBeGreaterThan(now.getTime());
  });
});

describe("weeklySendDue", () => {
  it.each([
    ["Monday 09:00 HK exactly", "2026-11-16T01:00:00Z", true],
    ["Monday 09:59 HK", "2026-11-16T01:59:00Z", true],
    ["Monday 08:59 HK, one minute early", "2026-11-16T00:59:00Z", false],
    ["Monday 10:00 HK, the window has closed", "2026-11-16T02:00:00Z", false],
    ["Tuesday 09:00 HK", "2026-11-17T01:00:00Z", false],
    ["Sunday 09:00 HK", "2026-11-15T01:00:00Z", false],
  ])("%s -> %s", (_label, instant, expected) => {
    expect(weeklySendDue(new Date(instant))).toBe(expected);
  });
});
