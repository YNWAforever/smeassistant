import { describe, expect, it, vi } from "vitest";
import { replyPilotAvailable, replyPilotFetch } from "./reply-pilot-transport";
import { issueReviewSelection, readReviewSelection, type ReviewChoiceContext } from "./review-selection";
import { singleReviewBody } from "./single-review-draft";

const fixtureEnv = {
  NODE_ENV: "test", SCAN_SOURCES: "fixture", SME_TEST_IDENTITY: "owned-local",
  SME_TEST_IDENTITY_SECRET: "a".repeat(64), SME_TEST_GBP_REPLY_ORIGIN: "http://127.0.0.1:3031",
  OAUTH_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), GBP_REPLY_PUBLISH_ENABLED: "true",
} as const;
const id = "00000000-0000-4000-8000-000000000001";
const context: ReviewChoiceContext = {
  actorId: id, actionId: id, workspaceId: id, locationId: id, connectionId: id,
  placeId: "fixture-place", factsRevisionId: null, baseVersionId: null,
};

describe("the owned Google reply simulator", () => {
  it("QA42 has no transport in production or without a verified loopback fixture; write flag stays separate from recovery", async () => {
    for (const invalid of [
      { ...fixtureEnv, NODE_ENV: "production" }, { ...fixtureEnv, VERCEL_ENV: "production" },
      { ...fixtureEnv, SCAN_SOURCES: "live" }, { ...fixtureEnv, SME_TEST_GBP_REPLY_ORIGIN: "https://fixture.invalid:3031" },
      { ...fixtureEnv, SME_TEST_GBP_REPLY_ORIGIN: "http://127.0.0.1:3031/extra" },
      { ...fixtureEnv, SME_TEST_IDENTITY_SECRET: "" },
    ] as NodeJS.ProcessEnv[]) {
      expect(replyPilotAvailable(invalid)).toBe(false);
      expect(replyPilotFetch(invalid)).toBeNull();
    }
    expect(replyPilotAvailable(fixtureEnv)).toBe(true);
    const off = { ...fixtureEnv, GBP_REPLY_PUBLISH_ENABLED: "false" };
    expect(replyPilotAvailable(off)).toBe(false);
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}));
    const transport = replyPilotFetch(off, send)!;
    await expect(transport("https://fixture.invalid/outside")).rejects.toThrow("reply_fixture_transport_refused");
    expect(send).not.toHaveBeenCalled();
    await transport("https://mybusiness.googleapis.com/v4/accounts/mock", { headers: { authorization: "not-forwarded" } });
    expect(String(send.mock.calls[0]![0])).toBe("http://127.0.0.1:3031/fixture/google-reply/v4/accounts/mock");
    expect(new Headers(send.mock.calls[0]![1]?.headers).get("authorization")).not.toBe("not-forwarded");
  });

  it("QA37 resolves the exact opaque choice and refuses a forged or expired selection", () => {
    const at = Date.parse("2026-12-01T08:00:00Z");
    const review = { reviewName: "accounts/1/locations/2/reviews/old", revision: "2026-11-20T08:00:00Z" };
    const reference = issueReviewSelection(context, review, at);
    expect(reference).not.toContain(review.reviewName);
    expect(readReviewSelection(reference, at)).toMatchObject({ ...context, reviewName: review.reviewName, reviewRevision: review.revision });
    expect(readReviewSelection(reference, at + 20 * 60_000)).toBeNull();
    expect(readReviewSelection(`${reference}.extra`, at)).toBeNull();
    expect(readReviewSelection(JSON.stringify(review), at)).toBeNull();
  });

  it("QA40 thanks a rating without implying a visit and keeps ungrounded text manual", () => {
    expect(singleReviewBody("Thanks for the rating.")).toEqual({ ok: true, body: "Thanks for the rating." });
    expect(singleReviewBody("謝謝您的評分。")).toEqual({ ok: true, body: "謝謝您的評分。" });
    expect(singleReviewBody("We will refund your entire visit.")).toEqual({ ok: false, reason: "review_copy_only" });
    expect(singleReviewBody("1. Thanks.\n2. Thank you.")).toEqual({ ok: false, reason: "bundle_export_only" });
    expect(singleReviewBody("　 ")).toEqual({ ok: false, reason: "empty_body" });
    const multibyte4096 = `${"謝".repeat(1365)}!`;
    expect(Buffer.byteLength(multibyte4096)).toBe(4096);
    expect(singleReviewBody(multibyte4096)).toEqual({ ok: false, reason: "review_copy_only" });
    expect(singleReviewBody(`${multibyte4096}!`)).toEqual({ ok: false, reason: "too_long" });
  });
});
