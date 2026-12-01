import { describe, expect, it } from "vitest";

import {
  MAIL_RETRY_ATTENTION,
  MAIL_WEDGED_AFTER_MS,
  summariseRunHealth,
  type ActionRunRow,
  type MailOutboxRow,
} from "./run-health";
import { RUN_STALE_AFTER_MS } from "../workspace/run-stale";

const now = new Date("2026-11-27T06:00:00.000Z");

function mail(overrides: Partial<MailOutboxRow> = {}): MailOutboxRow {
  return {
    state: "sent",
    attempts: 1,
    kind: "rescan_complete",
    updatedAt: new Date(now.getTime() - 60_000),
    lastError: null,
    ...overrides,
  };
}

function run(overrides: Partial<ActionRunRow> = {}): ActionRunRow {
  return {
    state: "succeeded",
    startedAt: new Date(now.getTime() - 60_000),
    createdAt: new Date(now.getTime() - 60_000),
    ...overrides,
  };
}

describe("summariseRunHealth", () => {
  it("is clear when nothing is stuck or dead", () => {
    const health = summariseRunHealth({ now, mail: [mail(), mail({ state: "retry", attempts: 1 })], runs: [run()] });
    expect(health).toMatchObject({ status: "clear", deadMail: 0, retryingMail: 0, wedgedMail: 0, stuckRuns: 0, oldestDeadMailHours: null });
    expect(health.findings).toEqual([]);
  });

  it("reports dead mail with its age and first error", () => {
    const health = summariseRunHealth({
      now,
      mail: [mail({ state: "dead", updatedAt: new Date(now.getTime() - 3 * 3_600_000), lastError: "450 recipient rejected" })],
      runs: [],
    });
    expect(health.status).toBe("attention");
    expect(health.deadMail).toBe(1);
    expect(health.oldestDeadMailHours).toBe(3);
    expect(health.findings[0]).toContain("450 recipient rejected");
  });

  it("only flags retries once they have used the attempt budget", () => {
    const atLimit = summariseRunHealth({ now, mail: [mail({ state: "retry", attempts: MAIL_RETRY_ATTENTION - 1 })], runs: [] });
    expect(atLimit.retryingMail).toBe(0);
    const overLimit = summariseRunHealth({ now, mail: [mail({ state: "retry", attempts: MAIL_RETRY_ATTENTION })], runs: [] });
    expect(overLimit.status).toBe("attention");
    expect(overLimit.retryingMail).toBe(1);
  });

  it("treats queued mail that has not moved for a day as wedged", () => {
    const fresh = summariseRunHealth({
      now,
      mail: [mail({ state: "queued", updatedAt: new Date(now.getTime() - MAIL_WEDGED_AFTER_MS + 60_000) })],
      runs: [],
    });
    expect(fresh.wedgedMail).toBe(0);
    const stale = summariseRunHealth({
      now,
      mail: [mail({ state: "queued", updatedAt: new Date(now.getTime() - MAIL_WEDGED_AFTER_MS - 60_000) })],
      runs: [],
    });
    expect(stale.wedgedMail).toBe(1);
    expect(stale.findings.some(line => line.includes("24h"))).toBe(true);
  });

  it("flags open runs older than the reaper threshold and ignores finished ones", () => {
    const stale = summariseRunHealth({
      now,
      mail: [],
      runs: [run({ state: "running", startedAt: new Date(now.getTime() - RUN_STALE_AFTER_MS - 1_000) })],
    });
    expect(stale.stuckRuns).toBe(1);
    expect(stale.findings[0]).toContain("reaper threshold");

    const justUnder = summariseRunHealth({
      now,
      mail: [],
      runs: [run({ state: "running", startedAt: new Date(now.getTime() - RUN_STALE_AFTER_MS + 1_000) })],
    });
    expect(justUnder.stuckRuns).toBe(0);

    const finished = summariseRunHealth({
      now,
      mail: [],
      runs: [run({ state: "succeeded", startedAt: new Date(now.getTime() - RUN_STALE_AFTER_MS * 10) })],
    });
    expect(finished.stuckRuns).toBe(0);
  });

  it("falls back to the creation time when a run never started", () => {
    const health = summariseRunHealth({
      now,
      mail: [],
      runs: [{ state: "queued", startedAt: null, createdAt: new Date(now.getTime() - RUN_STALE_AFTER_MS - 5_000) }],
    });
    expect(health.stuckRuns).toBe(1);
  });

  it("summarises several findings at once", () => {
    const health = summariseRunHealth({
      now,
      mail: [mail({ state: "dead" }), mail({ state: "retry", attempts: 5 }), mail({ state: "sending", updatedAt: new Date(now.getTime() - 2 * 86_400_000) })],
      runs: [run({ state: "queued", startedAt: new Date(now.getTime() - 6 * 60_000) })],
    });
    expect(health).toMatchObject({ status: "attention", deadMail: 1, retryingMail: 1, wedgedMail: 1, stuckRuns: 1 });
    expect(health.findings).toHaveLength(4);
  });
});
