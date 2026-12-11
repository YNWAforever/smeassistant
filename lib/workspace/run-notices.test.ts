import { beforeEach, describe, expect, it, vi } from "vitest";

const repo = vi.hoisted(() => ({ inserted: [] as Array<Record<string, unknown>>, slug: "kam-man-house" as string | null }));
vi.mock("@/lib/repositories/notifications", () => ({
  notificationRepository: () => ({
    acceptedMemberIds: async () => ["owner-1", "manager-1"],
    insert: async (rows: Array<Record<string, unknown>>) => { repo.inserted.push(...rows); return rows.length; },
    hasSince: async () => false,
    workspaceSlug: async () => repo.slug,
  }),
}));

import { sendDraftFailedNotice } from "./run-notices";

beforeEach(() => { repo.inserted = []; repo.slug = "kam-man-house"; });

describe("sendDraftFailedNotice (QA F-14)", () => {
  it("tells only the person who started the draft, and links to the task", async () => {
    await sendDraftFailedNotice({ workspaceId: "w-1", actionId: "a-1", userId: "manager-1" });
    expect(repo.inserted).toHaveLength(1);
    expect(repo.inserted[0]).toMatchObject({
      user_id: "manager-1",
      kind: "run.failed",
      title: { en: "A draft didn't finish", "zh-HK": "有份草稿未寫成", "zh-TW": "有一份草稿沒有完成" },
    });
    expect(String(repo.inserted[0].href)).toMatch(/\/actions\/a-1$/);
  });
});
