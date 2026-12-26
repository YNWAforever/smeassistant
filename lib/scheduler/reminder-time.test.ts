import { describe, expect, it } from "vitest";
import { nextReminder, reminderDay, reminderPeriod } from "./reminder-time";

describe("QA27 local reminder calendar", () => {
  it.each(["Asia/Hong_Kong", "Asia/Taipei"] as const)("keeps the local first and clamps month-end in %s", calendar => {
    expect(reminderDay("2026-11-30T16:30:00Z", calendar)).toBe(1);
    expect(nextReminder("2026-11-30T16:30:00Z", 1, calendar)).toBe("2026-12-31T16:00:00.000Z");
    for (const day of [29, 30, 31]) expect(reminderDay(`2026-12-${day}T04:00:00Z`, calendar)).toBe(28);
    expect(reminderPeriod("2026-09-30T16:00:00Z", "2026-12-01T00:30:00Z", 1, calendar))
      .toEqual({ next: "2026-12-31T16:00:00.000Z", skipped: 2 });
  });

  it("does not move a legacy UTC anniversary", () => {
    expect(reminderDay("2026-11-30T16:30:00Z", "legacy_utc")).toBe(28);
    expect(nextReminder("2026-12-01T00:00:00Z", 1, "legacy_utc")).toBe("2027-01-01T00:00:00.000Z");
  });
});
