import { describe, expect, it } from "vitest";
import { ownerTypedAnswers } from "./owner-answers";

const brand = { voice: "warm", languages: ["zh-HK"], approvedClaims: ["Family-run since 1998"] };

describe("ownerTypedAnswers (QA F-09 re-test, 2026-12-12)", () => {
  it("lists typed answers in the task's input order, with a profile field where one fits", () => {
    expect(ownerTypedAnswers({
      requiredInputs: ["brand_voice", "approved_claim", "cta_link"],
      provided: { cta_link: " https://example.test/book ", approved_claim: "Handmade noodles" },
      faqKeys: new Set(),
      brand,
    })).toEqual([
      { key: "approved_claim", saved: "Handmade noodles", profileFactKey: null },
      { key: "cta_link", saved: "https://example.test/book", profileFactKey: "booking_contact" },
    ]);
  });

  it("leaves out values a run copied from the brand profile", () => {
    expect(ownerTypedAnswers({
      requiredInputs: ["brand_voice", "language", "approved_claim"],
      provided: { brand_voice: "warm", language: "Traditional Chinese (Hong Kong)", approved_claim: "Family-run since 1998" },
      faqKeys: new Set(),
      brand,
    }).map((a) => a.key)).not.toContain("approved_claim");
    expect(ownerTypedAnswers({ requiredInputs: ["brand_voice"], provided: { brand_voice: "warm" }, faqKeys: new Set(), brand })).toEqual([]);
  });

  it("skips scan FAQ questions, scanned reviews, markers and empty values", () => {
    expect(ownerTypedAnswers({
      requiredInputs: ["owner_fact_1", "owner_fact_2", "reviews_without_response", "asset_or_text_only", "offer_id", "alt_text"],
      provided: { owner_fact_1: "Shown as a FAQ question", owner_fact_2: "Seats 40", reviews_without_response: "x", asset_or_text_only: "text_only", text_only: true, offer_id: "o1", alt_text: "  " },
      faqKeys: new Set(["owner_fact_1"]),
      brand,
    })).toEqual([{ key: "owner_fact_2", saved: "Seats 40", profileFactKey: null }]);
  });

  it("keeps FAQ answers when the scan gave no questions, even if not listed as required", () => {
    expect(ownerTypedAnswers({
      requiredInputs: [],
      provided: { owner_fact_2: "Book by WhatsApp", owner_fact_1: "Seats 40" },
      faqKeys: new Set(),
      brand,
    }).map((a) => a.key)).toEqual(["owner_fact_1", "owner_fact_2"]);
  });
});
