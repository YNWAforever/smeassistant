import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  factory: vi.fn(),
  inserted: [] as Array<Record<string, unknown>>,
  hasSince: vi.fn(),
  hasInMonth: vi.fn(),
  workspaceSlug: vi.fn(),
}));

vi.mock("@/lib/repositories/notifications", () => ({
  notificationRepository: () => mocks.factory(),
}));

import { sendDeliveryNotices } from "./delivery-notices";
import type { Usage } from "./usage";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const ACTION = "33333333-3333-4333-8333-333333333333";
const usage = (approvedDeliveries: number, allowance: number | null): Usage => ({
  period: "2026-10",
  approvedDeliveries,
  allowance,
  tier: allowance === null ? "paid" : "lite",
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inserted = [];
  mocks.hasSince.mockResolvedValue(false);
  mocks.hasInMonth.mockResolvedValue(false);
  mocks.workspaceSlug.mockResolvedValue("kam-man-house");
  mocks.factory.mockReturnValue({
    acceptedMemberIds: async () => ["user-1"],
    insert: async (rows: Array<Record<string, unknown>>) => {
      mocks.inserted.push(...rows);
      return rows.length;
    },
    hasSince: (...args: unknown[]) => mocks.hasSince(...args),
    hasInMonth: (...args: unknown[]) => mocks.hasInMonth(...args),
    workspaceSlug: (...args: unknown[]) => mocks.workspaceSlug(...args),
  });
});

describe("sendDeliveryNotices", () => {
  it.each([
    ["export", "Confirmed text ready", "已確認嘅文字準備好喇"],
    ["copy", "Confirmed text ready", "已確認嘅文字準備好喇"],
    ["publish", "Confirmed reply posted to Google", "確認回覆已貼上 Google"],
  ] as const)("%s: one delivery notice linking the action", async (kind, en, zh) => {
    await sendDeliveryNotices({ workspaceId: WORKSPACE, actionId: ACTION, kind, usage: usage(1, 3) });
    expect(mocks.inserted).toHaveLength(1);
    expect(mocks.inserted[0]).toMatchObject({
      kind: "delivery.exported",
      title: { en, "zh-HK": zh },
      body: { en: "Used this month: 1 of 3." },
      href: `/owner/kam-man-house/actions/${ACTION}`,
    });
  });

  it("QA22 binds a usage-pending notice to the exact version and branch, with a stable recipient id", async () => {
    const intent = { workspaceId: WORKSPACE, actionId: ACTION, versionId: "v1", location: "second-shop", locale: "en" as const, kind: "copy" as const };
    await sendDeliveryNotices({ ...intent, usage: null });
    await sendDeliveryNotices({ ...intent, usage: usage(1, 3) });
    expect(mocks.inserted[0]).toMatchObject({
      id: expect.any(String), body: null, title: { en: "Confirmed text ready" },
      href: `/en/owner/kam-man-house/actions/${ACTION}?version=v1&location=second-shop`,
    });
    expect(mocks.inserted[1].id).toBe(mocks.inserted[0].id);
  });

  it("adds the allowance notice once per period at the warning threshold", async () => {
    await sendDeliveryNotices({ workspaceId: WORKSPACE, actionId: ACTION, kind: "publish", usage: usage(2, 3) });
    expect(mocks.inserted.map((row) => row.kind)).toEqual(["delivery.exported", "usage.allowance_80"]);
    expect(mocks.inserted[1]).toMatchObject({
      title: { en: "1 use left this month", "zh-HK": "本月仲有 1 次可以用", "zh-TW": "本月還有 1 次可用" },
      href: "/owner/kam-man-house/settings/plan",
    });
    expect(mocks.hasInMonth).toHaveBeenCalledWith(WORKSPACE, "usage.allowance_80", "2026-10");

    mocks.inserted = [];
    mocks.hasInMonth.mockResolvedValue(true);
    await sendDeliveryNotices({ workspaceId: WORKSPACE, actionId: ACTION, kind: "publish", usage: usage(2, 3) });
    expect(mocks.inserted.map((row) => row.kind)).toEqual(["delivery.exported"]);
  });

  it("an unlimited allowance says how many deliveries this period and never warns", async () => {
    await sendDeliveryNotices({ workspaceId: WORKSPACE, actionId: ACTION, kind: "export", usage: usage(9, null) });
    expect(mocks.inserted).toHaveLength(1);
    expect(mocks.inserted[0]).toMatchObject({ body: { en: "Used this month: 9.", "zh-HK": "本月已用 9 次。" } });
  });

  it("uses the owner glossary, never the retired delivery wording (QA F-14)", async () => {
    await sendDeliveryNotices({ workspaceId: WORKSPACE, actionId: ACTION, kind: "copy", usage: usage(2, 3) });
    const text = JSON.stringify(mocks.inserted.map((row) => [row.title, row.body]));
    expect(text).not.toMatch(/approved deliver|Upgrade for unlimited|exported|本期/i);
    expect(mocks.inserted[1]).toMatchObject({ body: { en: "Used 2 of 3 this month. The Growth plan has no monthly limit." } });
  });

  it("never throws", async () => {
    mocks.factory.mockImplementation(() => {
      throw new Error("no database");
    });
    await expect(
      sendDeliveryNotices({ workspaceId: WORKSPACE, actionId: ACTION, kind: "publish", usage: usage(2, 3) }),
    ).resolves.toBeUndefined();
  });
});
