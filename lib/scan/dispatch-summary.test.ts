import { describe, expect, it } from "vitest";
import {
  emptyReclaimSummary, normalizeMailSummary, normalizeNotifySummary, normalizeReconciled,
  normalizeVerifiedSummary, recordReclaimAttempt, safeCount, safeSteps,
} from "./dispatch-summary";

describe("robust safe tick summary", () => {
  it("normalizes unknown or unsafe numeric values instead of serializing null/negative counts", () => {
    expect(safeCount(3)).toBe(3);
    expect(safeCount(2.9)).toBe(2);
    expect(safeCount(-1)).toBe(0);
    expect(safeCount(Number.NaN)).toBe(0);
    expect(safeCount(Number.POSITIVE_INFINITY)).toBe(0);
    expect(safeCount("4")).toBe(0);
    expect(normalizeNotifySummary({ due: 2, notified: Number.NaN, skipped: -3, deferred: true })).toEqual({
      due: 2, notified: 0, skipped: 0, failed: 0, duplicate: 0, deferred: true,
    });
  });

  it("reports persisted and transport outcomes as separate bounded counts", () => {
    const summary = emptyReclaimSummary();
    recordReclaimAttempt(summary, { transport: "completed", persisted: "leased" });
    recordReclaimAttempt(summary, { transport: "unknown", persisted: "completed" });
    expect(summary.transport).toEqual({ completed: 1, deferred: 0, unknown: 1, configuration: 0 });
    expect(summary.persisted).toEqual({ completed: 1, failed: 0, leased: 1, claimable: 0, exhausted: 0, missing: 0, unknown: 0 });
  });

  it("drops private or unknown text from step lists and reconciles only known statuses", () => {
    expect(safeSteps(["deliver_mail", "private merchant detail", "deliver_mail", "reclaim_unknown"])).toEqual(["deliver_mail", "reclaim_unknown"]);
    expect(normalizeReconciled({ completed: 2, retry: Number.NaN, "secret key": 5, deferred: 1 })).toEqual({ completed: 2, deferred: 1 });
    expect(normalizeVerifiedSummary({ locationsChecked: 2, actionsConsidered: -1, actionsVerified: 1, actionsFailed: 0, deferred: true }))
      .toEqual({ locationsChecked: 2, actionsConsidered: 0, actionsVerified: 1, actionsFailed: 0, deferred: true });
    expect(normalizeMailSummary({ sent: 2, private: "secret" }))
      .toEqual({ sent: 2, retried: 0, held: 0, dead: 0, expired: 0, paused: false, deferred: false });
  });
});
