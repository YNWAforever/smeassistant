import { describe, expect, it, vi } from "vitest";

import type { OutboxInsert } from "@/lib/repositories/mail-outbox";

import { MAIL_TEMPLATES_VERSION } from "./availability";
import { enqueueWeeklyTask, type EnqueueWeeklyTaskInput, type WeeklyTaskChoice } from "./enqueue-weekly-task";

const OPEN_ENV = {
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
  taskTitle: "回覆未回覆的 Google 評論",
  taskPath: "/owner/kam-man-kitchen/actions/action-1?location=primary",
};

const INPUT: EnqueueWeeklyTaskInput = {
  userId: "user-1",
  week: "2026-W47",
  expiresAt: new Date("2026-11-22T16:00:00.000Z"),
  locale: "zh-HK",
  choice: CHOICE,
};

function fakeRepo(facts: { accepted: boolean; kindAllowed: boolean; optedIn: boolean; address: string | null; experimentHeld?: boolean }) {
  const insert = vi.fn(async (rows: OutboxInsert[]) => rows.length);
  return { memberFacts: vi.fn(async () => facts), insert };
}

const ROW = { accepted: true, kindAllowed: true, optedIn: true, address: "owner@example.test" };

describe("enqueueWeeklyTask", () => {
  it("writes one job-less row for the current week with a week-scoped dedupe key", async () => {
    const repo = fakeRepo(ROW);
    expect(await enqueueWeeklyTask({ repo, env: OPEN_ENV }, INPUT)).toEqual({ inserted: true, held: false });

    const [row] = repo.insert.mock.calls[0]![0] as OutboxInsert[];
    expect(row).toMatchObject({
      workspace_id: "ws-1",
      user_id: "user-1",
      job_id: null,
      kind: "weekly_task",
      locale: "zh-HK",
      state: "queued",
      hold_reason: null,
      dedupe_key: "2026-W47",
      expires_at: INPUT.expiresAt,
    });
    expect(row.payload).toEqual({
      businessName: "Kam Man Kitchen",
      taskTitle: "回覆未回覆的 Google 評論",
      taskPath: "/owner/kam-man-kitchen/actions/action-1?location=primary",
      weekLabel: "2026-W47",
    });
    // The address is only kept on a row that can actually send.
    expect(row.to_address).toBe("owner@example.test");
  });

  it("enqueues nothing at all for a week with no qualifying task", async () => {
    const repo = fakeRepo(ROW);
    expect(await enqueueWeeklyTask({ repo, env: OPEN_ENV }, { ...INPUT, choice: null })).toEqual({ inserted: false, held: false });
    expect(repo.memberFacts).not.toHaveBeenCalled();
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it.each([
    ["the pilot control arm", { ...ROW, experimentHeld: true }, OPEN_ENV, "experiment_control"],
    ["the member has not opted in", { ...ROW, optedIn: false }, OPEN_ENV, "opted_out"],
    ["the member was removed", { ...ROW, accepted: false }, OPEN_ENV, "not_member"],
    ["no address on file", { ...ROW, address: null }, OPEN_ENV, "no_address"],
    ["mail is not approved", ROW, {}, "mail_unapproved"],
  ])("stores a held row with %s", async (_label, facts, env, reason) => {
    const repo = fakeRepo(facts);
    expect(await enqueueWeeklyTask({ repo, env }, INPUT)).toEqual({ inserted: true, held: true });

    const [row] = repo.insert.mock.calls[0]![0] as OutboxInsert[];
    expect(row).toMatchObject({ state: "held", hold_reason: reason, to_address: null });
    // A held row still records the week, so re-running the week cannot add a second one.
    expect(row.dedupe_key).toBe("2026-W47");
  });

  it("holds an address outside the recipient allowlist", async () => {
    const repo = fakeRepo(ROW);
    await enqueueWeeklyTask({ repo, env: { ...OPEN_ENV, MAIL_RECIPIENT_ALLOWLIST: "staff@example.test" } }, INPUT);
    const [row] = repo.insert.mock.calls[0]![0] as OutboxInsert[];
    expect(row).toMatchObject({ state: "held", hold_reason: "not_allowlisted", to_address: null });
  });

  it("is idempotent for the same owner and week: the second insert is swallowed, not overwritten", async () => {
    const insert = vi.fn(async (rows: OutboxInsert[]) => rows.length);
    const repo = { memberFacts: vi.fn(async () => ROW), insert };
    const first = await enqueueWeeklyTask({ repo, env: OPEN_ENV }, INPUT);
    const second = await enqueueWeeklyTask({ repo, env: OPEN_ENV }, INPUT);
    expect(first).toEqual({ inserted: true, held: false });
    expect(second).toEqual({ inserted: true, held: false });
    const [firstRow] = insert.mock.calls[0]![0] as OutboxInsert[];
    const [secondRow] = insert.mock.calls[1]![0] as OutboxInsert[];
    // Same deterministic id and week: the database's ON CONFLICT DO NOTHING
    // drops the duplicate instead of resetting a row that may already be sent.
    expect(secondRow.id).toBe(firstRow.id);
    expect(secondRow.dedupe_key).toBe(firstRow.dedupe_key);
  });
});
