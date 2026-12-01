import { describe, expect, it, vi } from "vitest";

import type { OutboxInsert } from "@/lib/repositories/mail-outbox";

import { MAIL_TEMPLATES_VERSION } from "./availability";
import type { WeeklyTaskChoice } from "./enqueue-weekly-task";
import { sendWeeklyTaskMail, weeklyBatchLimit, WEEKLY_DEFAULT_BATCH, WEEKLY_MAX_BATCH } from "./send-weekly-tasks";

const DUE = new Date("2026-11-16T01:00:00.000Z"); // Monday 09:00 in Hong Kong
const NOT_DUE = new Date("2026-11-16T03:00:00.000Z"); // Monday 11:00

const OPEN_ENV = {
  WEEKLY_TASK_MAIL_ENABLED: "1",
  APPLICATION_MAIL_APPROVED: MAIL_TEMPLATES_VERSION,
  RESEND_API_KEY: "fixture",
  REPORT_EMAIL_FROM: "shop@example.test",
  APP_ORIGIN: "https://app.example.test",
  MAIL_UNSUBSCRIBE_SECRET: "s".repeat(32),
} as const;

const CHOICE: WeeklyTaskChoice = {
  workspaceId: "ws-1",
  businessName: "Kam Man Kitchen",
  actionId: "action-1",
  taskTitle: "Write an Instagram caption",
  taskPath: "/owner/kam-man-kitchen/actions/action-1",
};

function deps(overrides: {
  optIns?: Array<{ userId: string; locale: "en" | "zh-HK" | "zh-TW" | null }>;
  pickFor?: (userId: string) => Promise<{ choice: WeeklyTaskChoice; locale: "en" | "zh-HK" | "zh-TW" } | null>;
  facts?: { accepted: boolean; kindAllowed: boolean; optedIn: boolean; address: string | null; experimentHeld?: boolean };
  env?: Record<string, string | undefined>;
  now?: Date;
  budget?: { remainingMs: () => number; signal: AbortSignal };
} = {}) {
  const insert = vi.fn(async (rows: OutboxInsert[]) => rows.length);
  const repo = { memberFacts: vi.fn(async () => overrides.facts ?? { accepted: true, kindAllowed: true, optedIn: true, address: "owner@example.test" }), insert };
  const optIns = vi.fn(async () => overrides.optIns ?? [{ userId: "user-1", locale: "en" as const }]);
  const pickFor = vi.fn(overrides.pickFor ?? (async () => ({ choice: CHOICE, locale: "en" as const })));
  return { repo, tasks: { optIns, pickFor }, insert, env: overrides.env ?? OPEN_ENV, now: () => overrides.now ?? DUE, budget: overrides.budget };
}

describe("weeklyBatchLimit", () => {
  it.each([
    [undefined, WEEKLY_DEFAULT_BATCH],
    ["", WEEKLY_DEFAULT_BATCH],
    ["   ", WEEKLY_DEFAULT_BATCH],
    ["0", WEEKLY_DEFAULT_BATCH],
    ["-5", WEEKLY_DEFAULT_BATCH],
    ["abc", WEEKLY_DEFAULT_BATCH],
    ["12", 12],
    [" 40 ", 40],
    [String(WEEKLY_MAX_BATCH + 1), WEEKLY_MAX_BATCH],
  ])("treats %j as %i", (value, expected) => {
    expect(weeklyBatchLimit(value)).toBe(expected);
  });
});

describe("sendWeeklyTaskMail", () => {
  it("does nothing at all while the flag is unset", async () => {
    const d = deps({ env: { ...OPEN_ENV, WEEKLY_TASK_MAIL_ENABLED: undefined } });
    expect(await sendWeeklyTaskMail(d)).toEqual({ state: "disabled", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: false });
    expect(d.tasks.optIns).not.toHaveBeenCalled();
    expect(d.insert).not.toHaveBeenCalled();
  });

  it.each(["", "  ", "true", "yes", "0"])("treats %j as closed", async (value) => {
    const d = deps({ env: { ...OPEN_ENV, WEEKLY_TASK_MAIL_ENABLED: value } });
    expect((await sendWeeklyTaskMail(d)).state).toBe("disabled");
    expect(d.tasks.optIns).not.toHaveBeenCalled();
  });

  it("waits for the Monday 09:00 window instead of mailing whenever the cron ticks", async () => {
    const d = deps({ now: NOT_DUE });
    expect(await sendWeeklyTaskMail(d)).toEqual({ state: "not_due", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: false });
    expect(d.tasks.optIns).not.toHaveBeenCalled();
  });

  it.each(["owner selection", "task lookup", "member lookup"] as const)("defers when the window closes during %s", async (stage) => {
    let now = new Date("2026-11-16T01:59:59.999Z");
    const close = () => { now = new Date("2026-11-16T02:00:00.000Z"); };
    const d = deps();
    if (stage === "owner selection") {
      d.tasks.optIns.mockImplementationOnce(async () => { close(); return [{ userId: "user-1", locale: "en" }]; });
    } else if (stage === "task lookup") {
      d.tasks.pickFor.mockImplementationOnce(async () => { close(); return { choice: CHOICE, locale: "en" }; });
    } else {
      d.repo.memberFacts.mockImplementationOnce(async () => { close(); return { accepted: true, kindAllowed: true, optedIn: true, address: "owner@example.test" }; });
    }

    expect(await sendWeeklyTaskMail({ ...d, now: () => now })).toEqual({
      state: "ran", considered: stage === "owner selection" ? 0 : 1, enqueued: 0, held: 0, failed: 0, deferred: true,
    });
    expect(d.tasks.pickFor).toHaveBeenCalledTimes(stage === "owner selection" ? 0 : 1);
    expect(d.repo.memberFacts).toHaveBeenCalledTimes(stage === "member lookup" ? 1 : 0);
    expect(d.insert).not.toHaveBeenCalled();
  });

  it("enqueues one row per owner, not one per shop, and skips owners with no open task", async () => {
    const d = deps({
      optIns: [
        { userId: "user-1", locale: "en" },
        { userId: "user-1", locale: "zh-HK" },
        { userId: "user-2", locale: null },
      ],
      pickFor: async (userId) => (userId === "user-1" ? { choice: CHOICE, locale: "en" } : null),
    });

    expect(await sendWeeklyTaskMail(d)).toEqual({ state: "ran", considered: 2, enqueued: 1, held: 0, failed: 0, deferred: false });
    expect(d.tasks.pickFor).toHaveBeenCalledTimes(2);
    const rows = d.insert.mock.calls.flatMap((call) => call[0] as OutboxInsert[]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "weekly_task", dedupe_key: "2026-W47", job_id: null, user_id: "user-1" });
  });

  it("keeps going when one owner fails, and reports the failure", async () => {
    const d = deps({
      optIns: [
        { userId: "user-1", locale: "en" },
        { userId: "user-2", locale: "en" },
      ],
      pickFor: async (userId) => {
        if (userId === "user-1") throw new Error("db down");
        return { choice: CHOICE, locale: "en" as const };
      },
    });

    expect(await sendWeeklyTaskMail(d)).toEqual({ state: "ran", considered: 2, enqueued: 1, held: 0, failed: 1, deferred: false });
  });

  it("respects the control arm from the shared decision", async () => {
    const d = deps({ facts: { accepted: true, kindAllowed: true, optedIn: true, address: "owner@example.test", experimentHeld: true } });
    expect(await sendWeeklyTaskMail(d)).toEqual({ state: "ran", considered: 1, enqueued: 1, held: 1, failed: 0, deferred: false });
    const [row] = d.insert.mock.calls[0]![0] as OutboxInsert[];
    expect(row).toMatchObject({ state: "held", hold_reason: "experiment_control", dedupe_key: "2026-W47" });
  });

  it("defers a due pass before selecting owners when the enqueue budget is exhausted", async () => {
    const d = deps({ budget: { remainingMs: () => 750, signal: new AbortController().signal } });
    expect(await sendWeeklyTaskMail(d)).toEqual({ state: "ran", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: true });
    expect(d.tasks.optIns).not.toHaveBeenCalled();
    expect(d.insert).not.toHaveBeenCalled();
  });

  it("defers a due pass when candidate selection hits its deadline", async () => {
    const controller = new AbortController();
    const d = deps({ budget: { remainingMs: () => 5000, signal: controller.signal } });
    d.tasks.optIns.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("fixture statement cancelled");
    });
    expect(await sendWeeklyTaskMail(d)).toEqual({ state: "ran", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: true });
    expect(d.tasks.pickFor).not.toHaveBeenCalled();
  });

  it("stops between owners when the tick budget is nearly spent, rather than starving delivery", async () => {
    let remaining = 5000;
    const budget = { remainingMs: () => remaining, signal: new AbortController().signal };
    const d = deps({
      optIns: [
        { userId: "user-1", locale: "en" },
        { userId: "user-2", locale: "en" },
        { userId: "user-3", locale: "en" },
      ],
      budget,
      pickFor: async () => {
        // The first owner consumes the tick; the next owner must not be started.
        remaining = 400;
        return { choice: CHOICE, locale: "en" as const };
      },
    });

    expect(await sendWeeklyTaskMail(d)).toEqual({ state: "ran", considered: 1, enqueued: 1, held: 0, failed: 0, deferred: true });
    expect(d.tasks.pickFor).toHaveBeenCalledTimes(1);
  });
});
