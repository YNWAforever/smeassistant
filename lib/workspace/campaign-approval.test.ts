import { describe, expect, it } from "vitest";
import { campaignApprovalConflict } from "./campaign-approval";
import type { OfferEvidence } from "@/lib/agents/offer-checks";

const offer: OfferEvidence = {
  price: { amount: 88, currency: "HKD" }, valid_from: "2026-12-14", valid_until: "2026-12-18",
  title: "Lunch", details: "Soup and tea", terms: "Dine in", claims: [], photo_alt_text: null,
};
const valid = "Soup and tea · HK$88 · Dine in 2026-12-14 to 2026-12-18";

describe("commercial facts on the saved version", () => {
  it("keeps a wording change that preserves the confirmed price and dates", () => {
    expect(campaignApprovalConflict({ body: "Join us! " + valid }, offer, [])).toBe(false);
  });
  it.each([
    { body: valid.replace("HK$", "NT$") }, { body: valid.replace("88", "78") },
    { body: "HK$88 anytime" }, { body: valid + " and 2026-12-24" },
    { body: valid + " guaranteed" }, { body: valid, alt_text: "only HK$10" },
    { body: valid.replace("HK$88", ""), alt_text: "HK$88" },
  ])("blocks detectable contradictions after a manual edit", candidate => {
    expect(campaignApprovalConflict(candidate, offer, ["guaranteed"])).toBe(true);
  });
  it("allows a promotion without a price only if the source has none", () => {
    const text = { body: valid.replace("HK$88", "") };
    expect(campaignApprovalConflict(text, { ...offer, price: null }, [])).toBe(false);
    expect(campaignApprovalConflict({ body: valid }, { ...offer, price: null }, [])).toBe(true);
  });
});
