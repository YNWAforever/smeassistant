import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseCampaignCommand } from "./campaign-command";

const request = {
  requestId: randomUUID(), conversationId: randomUUID(), offerId: randomUUID(),
  expectedOfferRevision: 1, channel: "google", baseVersionId: null,
  brief: { goal: "  Lunch  ", audience: " " },
};

describe("campaign submission", () => {
  it("normalizes the brief and binds a refinement to an explicit saved version", () => {
    expect(parseCampaignCommand(request).brief).toEqual({ goal: "Lunch" });
    const baseVersionId = randomUUID();
    expect(parseCampaignCommand({ ...request, baseVersionId, refinement: " Shorter " }))
      .toMatchObject({ baseVersionId, refinement: "Shorter" });
    expect(parseCampaignCommand({ ...request, baseVersionId, refinement: "Warmer", inheritedLimit: 120 }).inheritedLimit).toBe(120);
    expect(parseCampaignCommand({ ...request, brief: { goal: "x".repeat(240) } }).brief.goal).toHaveLength(240);
  });
  it.each([
    { inheritedLimit: 120 }, { baseVersionId: randomUUID(), refinement: "Retry", inheritedLimit: -1 },
    { baseVersionId: "missing" }, { refinement: "change it" }, { expectedOfferRevision: 0 },
    { expectedOfferRevision: 1.1 }, { channel: "both" }, { agentKey: "promotion_copy" },
    { brief: { goal: "  " } }, { brief: { goal: "lunch", price: 999 } },
    { brief: { goal: "y".repeat(241) } }, { voice: "other" }, { requestId: null },
    { conversationId: "missing" }, { offerId: "missing" }, { model: "mine" }, { expectedOfferRevision: Number.MAX_SAFE_INTEGER + 1 },
    { brief: { goal: "Lunch", bookingInstruction: "x".repeat(241) } }, { brief: { goal: "Lunch", audience: "x".repeat(241) } },
    { baseVersionId: randomUUID(), refinement: "   " }, { baseVersionId: randomUUID(), refinement: "x".repeat(241) },
    { baseVersionId: randomUUID(), draftHistory: [] }, { brief: { goal: "Lunch", validFrom: "2026-10-01" } },
  ])("refuses invalid or client-authoritative fields %j", override => {
    expect(() => parseCampaignCommand({ ...request, ...override })).toThrow("invalid_campaign");
  });
});
