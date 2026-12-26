import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real repository is never reached: every test injects a fake.
vi.mock("@/lib/db/client", () => ({
  getPool: () => {
    throw new Error("default_database_forbidden");
  },
}));

import { withInstagramAccessToken } from "./instagram-connection";
import { reconcileInstagramDelivery } from "./instagram-reconcile";
import type { PublishDelivery } from "@/lib/repositories/publishing";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const DELIVERY = "22222222-2222-4222-8222-222222222222";
const ACTOR = "33333333-3333-4333-8333-333333333333";
const TOKEN = "IGQVJtoken-PLAINTEXT";
const ACCOUNT = { id: "17841400000000000", username: "eldage" };
const CAPTION = "Fresh from the kitchen today.";
const NOW = Date.parse("2026-11-18T01:05:00Z");

const delivery = (over: Partial<PublishDelivery> = {}): PublishDelivery => ({
  id: DELIVERY,
  workspaceId: WORKSPACE,
  versionId: "44444444-4444-4444-8444-444444444444",
  actionId: "55555555-5555-4555-8555-555555555555",
  locationId: null,
  templateKey: "social-post",
  versionNo: 1,
  body: CAPTION,
  state: "publishing",
  channel: "instagram",
  payload: { version_no: 1, image_url: "https://cdn.example.com/posts/today.jpg", caption: CAPTION },
  targetRef: ACCOUNT.id,
  counted: false,
  failureReason: null,
  verifiedAt: null,
  createdAt: new Date(NOW - 3 * 60 * 1000).toISOString(),
  ...over,
});

const media = (over: Partial<{ id: string; permalink: string | null; timestamp: string | null; caption: string | null }> = {}) => ({
  id: "media-1",
  permalink: "https://www.instagram.com/p/abc/",
  timestamp: "2026-11-18T01:03:00+0000",
  caption: CAPTION,
  ...over,
});

function repository() {
  return {
    finish: vi.fn(async (): Promise<{ kind: "finished"; state: "published" | "failed"; counted: boolean }> => ({
      kind: "finished",
      state: "published",
      counted: true,
    })),
    getDelivery: vi.fn(async () => null),
  };
}

const withToken = (async (_workspaceId: string, fn: (token: string, account: typeof ACCOUNT) => Promise<unknown>) =>
  fn(TOKEN, ACCOUNT)) as unknown as typeof withInstagramAccessToken;

const savedKey = process.env.OAUTH_TOKEN_ENCRYPTION_KEY;
beforeEach(() => {
  process.env.OAUTH_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
});
afterEach(() => {
  vi.restoreAllMocks();
  if (savedKey === undefined) delete process.env.OAUTH_TOKEN_ENCRYPTION_KEY;
  else process.env.OAUTH_TOKEN_ENCRYPTION_KEY = savedKey;
});

describe("reconcileInstagramDelivery", () => {
  it("settles published with the receipt when exactly one recent media matches the caption", async () => {
    const repo = repository();
    const listMediaPage = vi.fn(async () => ({ items: [media()], nextCursor: null }));

    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, {
        repository: repo as never,
        withToken,
        listMediaPage: listMediaPage as never,
        now: () => NOW,
      }),
    ).resolves.toEqual({ state: "published", counted: true, settledNow: true });
    expect(listMediaPage).toHaveBeenCalledWith(TOKEN, ACCOUNT.id, { limit: 50 });
    expect(repo.finish).toHaveBeenCalledWith({
      deliveryId: DELIVERY,
      actorId: ACTOR,
      outcome: "published",
      receipt: { media_id: "media-1", permalink: "https://www.instagram.com/p/abc/", published_at: "2026-11-18T01:03:00+0000" },
      reason: null,
    });
  });

  it("settles failed: not_applied when no recent media matches", async () => {
    const repo = repository();
    repo.finish.mockResolvedValue({ kind: "finished", state: "failed", counted: false });

    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, {
        repository: repo as never,
        withToken,
        listMediaPage: (async () => ({ items: [media({ caption: "a different post" })], nextCursor: null })) as never,
        now: () => NOW,
      }),
    ).resolves.toEqual({ state: "failed", counted: false, reason: "not_applied", settledNow: true });
    expect(repo.finish).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed", reason: "not_applied" }));
  });

  it("ignores media older than the delivery window and unknown timestamps", async () => {
    const repo = repository();
    repo.finish.mockResolvedValue({ kind: "finished", state: "failed", counted: false });

    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, {
        repository: repo as never,
        withToken,
        listMediaPage: (async () => ({ items: [
          media({ id: "old", timestamp: "2026-11-18T00:30:00+0000" }),
          media({ id: "no-time", timestamp: null }),
        ], nextCursor: null })) as never,
        now: () => NOW,
      }),
    ).resolves.toMatchObject({ state: "failed", reason: "not_applied" });
  });

  it("stays publishing (ambiguous) when two media match instead of guessing", async () => {
    const repo = repository();

    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, {
        repository: repo as never,
        withToken,
        listMediaPage: (async () => ({ items: [media({ id: "a" }), media({ id: "b" })], nextCursor: null })) as never,
        now: () => NOW,
      }),
    ).resolves.toEqual({ state: "publishing", counted: false, reason: "ambiguous", settledNow: false });
    expect(repo.finish).not.toHaveBeenCalled();
  });

  it("never guesses from a delivery with no caption snapshot", async () => {
    const repo = repository();
    repo.finish.mockResolvedValue({ kind: "finished", state: "failed", counted: false });

    await expect(
      reconcileInstagramDelivery(delivery({ payload: { version_no: 1 } }), ACTOR, {
        repository: repo as never,
        withToken,
        listMediaPage: (async () => ({ items: [media()], nextCursor: null })) as never,
        now: () => NOW,
      }),
    ).resolves.toMatchObject({ state: "failed", reason: "not_applied" });
  });

  it("rethrows a provider read failure and changes nothing", async () => {
    const repo = repository();

    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, {
        repository: repo as never,
        withToken,
        listMediaPage: (async () => {
          throw new Error("graph down");
        }) as never,
        now: () => NOW,
      }),
    ).rejects.toThrow("graph down");
    expect(repo.finish).not.toHaveBeenCalled();
  });
  it("finds a unique post on a later page instead of settling not_applied from the first page", async () => {
    const repo = repository();
    const listMediaPage = vi.fn()
      .mockResolvedValueOnce({ items: [media({ id: "newer", caption: "Other post" })], nextCursor: "page-2" })
      .mockResolvedValueOnce({ items: [media({ id: "ours" })], nextCursor: null });
    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, { repository: repo as never, withToken, listMediaPage: listMediaPage as never, now: () => NOW }),
    ).resolves.toEqual({ state: "published", counted: true, settledNow: true });
    expect(listMediaPage.mock.calls).toEqual([
      [TOKEN, ACCOUNT.id, { limit: 50 }],
      [TOKEN, ACCOUNT.id, { limit: 50, after: "page-2" }],
    ]);
    expect(repo.finish).toHaveBeenCalledWith(expect.objectContaining({ outcome: "published", receipt: expect.objectContaining({ media_id: "ours" }) }));
  });
  it("stays publishing when the bounded scan cannot prove complete absence", async () => {
    const repo = repository();
    const listMediaPage = vi.fn(async (_token: string, _account: string, options: { after?: string }) => ({
      items: [media({ caption: "Other post", id: options.after ?? "first" })], nextCursor: `cursor-${options.after ?? "start"}`,
    }));
    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, { repository: repo as never, withToken, listMediaPage: listMediaPage as never, now: () => NOW }),
    ).resolves.toEqual({ state: "publishing", counted: false, settledNow: false });
    expect(listMediaPage).toHaveBeenCalledTimes(5);
    expect(repo.finish).not.toHaveBeenCalled();
  });
  it("settles absence when descending pages pass the window even if older pages remain", async () => {
    const repo = repository();
    repo.finish.mockResolvedValue({ kind: "finished", state: "failed", counted: false });
    const listMediaPage = vi.fn()
      .mockResolvedValueOnce({ items: [media({ id: "recent", caption: "Other post" })], nextCursor: "page-2" })
      .mockResolvedValue({
        items: [media({ id: "old", timestamp: "2026-11-18T00:51:00Z" })],
        nextCursor: "older-history",
      });
    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, { repository: repo as never, withToken, listMediaPage, now: () => NOW }),
    ).resolves.toEqual({ state: "failed", counted: false, reason: "not_applied", settledNow: true });
    expect(listMediaPage).toHaveBeenCalledTimes(2);
  });
  it("does not stop at an out-of-order timestamp inside a page", async () => {
    const repo = repository();
    const listMediaPage = vi.fn()
      .mockResolvedValueOnce({
        items: [media({ id: "old", timestamp: "2026-11-18T00:51:00Z" }), media({ id: "recent", caption: "Other post" })],
        nextCursor: "page-2",
      })
      .mockResolvedValueOnce({ items: [media({ id: "ours" })], nextCursor: null });
    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, { repository: repo as never, withToken, listMediaPage, now: () => NOW }),
    ).resolves.toEqual({ state: "published", counted: true, settledNow: true });
    expect(listMediaPage).toHaveBeenCalledTimes(2);
  });
  it("does not settle a unique match while more pages could contain another match", async () => {
    const repo = repository();
    const listMediaPage = vi.fn(async (_token: string, _account: string, options: { after?: string } = {}) => ({
      items: [media({ id: options.after ?? "first", caption: options.after ? "Other post" : CAPTION })],
      nextCursor: `cursor-${options.after ?? "start"}`,
    }));
    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, { repository: repo as never, withToken, listMediaPage, now: () => NOW }),
    ).resolves.toEqual({ state: "publishing", counted: false, settledNow: false });
    expect(repo.finish).not.toHaveBeenCalled();
  });
  it("rejects a repeating cursor and leaves the delivery uncertain", async () => {
    const repo = repository();
    const listMediaPage = vi.fn(async () => ({ items: [media({ caption: "Other post" })], nextCursor: "same" }));
    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, { repository: repo as never, withToken, listMediaPage: listMediaPage as never, now: () => NOW }),
    ).rejects.toMatchObject({ code: "provider_unavailable" });
    expect(repo.finish).not.toHaveBeenCalled();
  });
  it("does not read or settle the replacement account after a reconnect", async () => {
    const repo = repository();
    const replacement = (async (_workspaceId: string, fn: (token: string, account: typeof ACCOUNT) => Promise<unknown>) =>
      fn(TOKEN, { id: "17841499999999999", username: "replacement" })) as unknown as typeof withInstagramAccessToken;
    const listMediaPage = vi.fn();
    await expect(
      reconcileInstagramDelivery(delivery(), ACTOR, { repository: repo as never, withToken: replacement, listMediaPage: listMediaPage as never, now: () => NOW }),
    ).resolves.toEqual({ state: "publishing", counted: false, reason: "connection_missing", settledNow: false });
    expect(listMediaPage).not.toHaveBeenCalled();
    expect(repo.finish).not.toHaveBeenCalled();
  });
});
