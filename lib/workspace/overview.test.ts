import { describe, expect, it } from "vitest";
import { copy } from "@/lib/copy";
import { buildActionOverview, displayPhaseKey, type ActionRow } from "./overview";
import { TEMPLATES } from "./templates";

const lt = (s: string) => ({ en: s, "zh-HK": s, "zh-TW": s });

const row: ActionRow = {
  id: "a1",
  workspace_id: "ws",
  location_id: "loc",
  template_key: "review-response",
  source: "finding",
  source_finding_keys: ["gbp.owner_response_low"],
  title: lt("Reply"),
  summary: lt("s"),
  evidence: { factType: "Observed", source: "Google Business Profile", value: "18%", detail: lt("d"), observedAt: "2026-09-01T00:00:00Z", freshness: lt("f") },
  priority: "urgent",
  priority_score: "61.5",
  priority_factors: [{ key: "impact", points: 30 }],
  effort_minutes: 10,
  required_inputs: ["brand_voice", "language"],
  provided_inputs: { brand_voice: "warm" },
  assignee_user_id: null,
  due_at: null,
  action_state: "needs_input",
  measurement_state: "not_eligible",
  capability: "Live",
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-02T00:00:00Z",
};

describe("saved finding evidence", () => {
  it("replaces legacy explanatory prose on read without altering the stored row or provenance", () => {
    const saved = { ...row, source_finding_keys: ["gbp.reviews_volume_low"], evidence: { factType: "Observed", source: "Google Business Profile", value: "1", observedAt: "2026-10-14T07:11:00Z", detail: lt("Too few reviews deter new customers and directly hurts your Google local ranking and click-through rate.") } };
    const original = structuredClone(saved);
    const result = buildActionOverview(saved, { location: null, latestRun: null, latestVersion: null });
    expect(result.evidence.detail).toEqual({ en: "The scan flagged: Review Count.", "zh-HK": "掃描記錄到：評論數量。", "zh-TW": "掃描記錄到：評論數量。" });
    expect(result.evidence).toMatchObject({ factType: "Observed", source: "Google Business Profile", value: "1", observedAt: "2026-10-14T07:11:00Z" });
    expect(saved).toEqual(original);
  });

  it("does not claim a known observation or echo raw keys when a legacy finding key is unavailable", () => {
    const result = buildActionOverview({ ...row, source_finding_keys: ["unsupported.unproven_causation"] }, { location: null, latestRun: null, latestVersion: null });
    expect(result.evidence.factType).toBe("Unknown");
    expect(result.evidence.detail.en).toBe("The recorded finding details are unavailable.");
    expect(JSON.stringify(result.evidence.detail)).not.toContain("unproven");
  });

  it("also protects an owner-objective task later refreshed with scan finding evidence", () => {
    const result = buildActionOverview({ ...row, source: "owner_objective", evidence: { ...row.evidence as object, detail: lt("Unproven customer and ranking impact") } }, { location: null, latestRun: null, latestVersion: null });
    expect(result.evidence.detail.en).toBe("The scan flagged: Owner Responses.");
    expect(result.evidence.factType).toBe("Observed");
  });

  it("preserves genuine owner objectives and integration-health tasks with no finding keys", () => {
    for (const source of ["owner_objective", "system"]) {
      const evidence = { ...row.evidence as object, factType: "Recommended", detail: lt("Owner requested a draft") };
      const result = buildActionOverview({ ...row, source, source_finding_keys: [], evidence }, { location: null, latestRun: null, latestVersion: null });
      expect(result.evidence.detail).toEqual(lt("Owner requested a draft"));
      expect(result.evidence.factType).toBe("Recommended");
    }
  });
});

describe("displayPhaseKey", () => {
  const b = { capability: "Live" as const, actionState: "recommended" as const, runState: null, approvalState: null, deliveryState: "not_requested" as const, measurementState: "not_eligible" as const, applied: false, verified: false };
  it("follows the 3.4 order", () => {
    expect(displayPhaseKey({ ...b, capability: "Requires connection" })).toBe("requires_connection");
    expect(displayPhaseKey({ ...b, actionState: "needs_input", runState: "running" })).toBe("needs_input");
    expect(displayPhaseKey({ ...b, runState: "queued" })).toBe("generating");
    expect(displayPhaseKey({ ...b, approvalState: "draft" })).toBe("draft_ready");
    expect(displayPhaseKey({ ...b, approvalState: "changes_requested" })).toBe("changes_requested");
    expect(displayPhaseKey({ ...b, approvalState: "approved", deliveryState: "export_ready" })).toBe("approved_export_ready");
    expect(displayPhaseKey({ ...b, approvalState: "approved", deliveryState: "exported" })).toBe("exported");
    expect(displayPhaseKey({ ...b, measurementState: "awaiting_comparable_scan" })).toBe("awaiting_comparable_scan");
    expect(displayPhaseKey({ ...b, measurementState: "measured" })).toBe("measured");
    expect(displayPhaseKey(b)).toBe("recommended");
  });

  it("tells the truth after the owner started (QA F-05)", () => {
    expect(displayPhaseKey({ ...b, runState: "failed" })).toBe("draft_failed");
    expect(displayPhaseKey({ ...b, runState: "timed_out", hasOwnerAnswers: true })).toBe("draft_failed");
    expect(displayPhaseKey({ ...b, hasOwnerAnswers: true })).toBe("answers_saved");
    expect(displayPhaseKey({ ...b, runState: "succeeded", hasOwnerAnswers: true })).toBe("answers_saved");
    // A saved draft still stands when a later attempt fails.
    expect(displayPhaseKey({ ...b, runState: "failed", approvalState: "draft" })).toBe("draft_ready");
    // Missing details and a running draft still win.
    expect(displayPhaseKey({ ...b, actionState: "needs_input", runState: "failed" })).toBe("needs_input");
    expect(displayPhaseKey({ ...b, runState: "running", hasOwnerAnswers: true })).toBe("generating");
    expect(displayPhaseKey({ ...b, applied: true, hasOwnerAnswers: true })).toBe("applied");
  });
});

describe("displayPhaseKey Google publishing (P4.6)", () => {
  const b = { capability: "Live" as const, actionState: "in_progress" as const, runState: null, approvalState: "approved" as const, deliveryState: "not_requested" as const, measurementState: "not_eligible" as const, applied: false, verified: false };

  it("an uncertain publish reads publishing_to_google, a verified one published_on_google, never recommended", () => {
    expect(displayPhaseKey({ ...b, deliveryState: "publishing" })).toBe("publishing_to_google");
    expect(displayPhaseKey({ ...b, deliveryState: "published" })).toBe("published_on_google");
    // Exported then published (export_output_version keeps 'published'): still the publish label.
    expect(displayPhaseKey({ ...b, deliveryState: "published", exported: true })).toBe("published_on_google");
  });

  it("sits where exported sits: applied and verified still outrank it, measured still wins", () => {
    expect(displayPhaseKey({ ...b, deliveryState: "published", applied: true })).toBe("applied");
    expect(displayPhaseKey({ ...b, deliveryState: "published", verified: true })).toBe("verified");
    expect(displayPhaseKey({ ...b, deliveryState: "published", measurementState: "awaiting_comparable_scan" })).toBe("published_on_google");
  });

  it("a cancelled (deleted) reply falls back to the export state", () => {
    expect(displayPhaseKey({ ...b, deliveryState: "cancelled", exported: true })).toBe("exported");
    expect(displayPhaseKey({ ...b, deliveryState: "cancelled", exported: false })).toBe("approved_export_ready");
    expect(displayPhaseKey({ ...b, deliveryState: "cancelled" })).toBe("approved_export_ready");
  });

  it("buildActionOverview recomputes the freshness label from observedAt at read time", () => {
    const stale = { ...row, evidence: { observedAt: "2026-10-10T12:55:00Z", freshness: { en: "Updated today", "zh-HK": "今日更新", "zh-TW": "今天更新" } } };
    const overview = buildActionOverview(stale, { location: null, latestRun: null, latestVersion: null, now: new Date("2026-10-13T12:00:00Z") });
    expect(overview.evidence.freshness.en).toBe("Updated 2 days ago");
    expect(overview.evidence.freshness["zh-HK"]).toBe("2 日前更新");
  });

  it("buildActionOverview passes the version's first_exported_at through", () => {
    const cancelled = (first_exported_at: string | null) =>
      buildActionOverview({ ...row, action_state: "in_progress", required_inputs: [], provided_inputs: {} }, {
        location: null,
        latestRun: null,
        latestVersion: { id: "v3", version_no: 3, approval_state: "approved", delivery_state: "cancelled", first_exported_at },
      });
    expect(cancelled("2026-10-04T01:00:00Z").displayPhaseKey).toBe("exported");
    expect(cancelled(null).displayPhaseKey).toBe("approved_export_ready");
    const published = buildActionOverview({ ...row, action_state: "in_progress", required_inputs: [], provided_inputs: {} }, {
      location: null,
      latestRun: null,
      latestVersion: { id: "v3", version_no: 3, approval_state: "approved", delivery_state: "published", first_exported_at: null },
    });
    expect(published.displayPhaseKey).toBe("published_on_google");
    expect(published.displayPhase.en).toBe("Published on Google");
    expect(published.displayPhase["zh-HK"]).toBe(copy["zh-HK"].workspace.phases.published_on_google);
    expect(published.displayPhase["zh-TW"]).toBe(copy["zh-TW"].workspace.phases.published_on_google);
  });
});

describe("displayPhaseKey applied", () => {
  const baseInput = {
    capability: "Live" as const,
    actionState: "completed" as const,
    runState: null,
    approvalState: null,
    deliveryState: "not_requested" as const,
    measurementState: "not_eligible" as const,
    applied: true,
    verified: false,
  };

  it("is applied when the owner asserted and no comparable scan has judged it", () => {
    expect(displayPhaseKey(baseInput)).toBe("applied");
  });

  it("measured still wins once a comparable scan has judged it", () => {
    expect(displayPhaseKey({ ...baseInput, measurementState: "measured" })).toBe("measured");
  });

  it("beats exported: an exported draft the owner then asserted reads applied", () => {
    expect(displayPhaseKey({ ...baseInput, deliveryState: "exported" })).toBe("applied");
  });

  it("is exported, not applied, when nothing was asserted", () => {
    expect(displayPhaseKey({ ...baseInput, applied: false, deliveryState: "exported" })).toBe("exported");
  });
});

describe("displayPhaseKey verified", () => {
  const base = {
    capability: "Live" as const, actionState: "completed" as const, runState: null,
    approvalState: null, deliveryState: "not_requested" as const,
    measurementState: "not_eligible" as const, applied: false, verified: true,
  };

  it("is verified when the site confirmed it and no scan has judged it", () => {
    expect(displayPhaseKey(base)).toBe("verified");
  });

  it("outranks applied, because a check beats a self-report", () => {
    expect(displayPhaseKey({ ...base, applied: true })).toBe("verified");
  });

  it("outranks exported", () => {
    expect(displayPhaseKey({ ...base, deliveryState: "exported" })).toBe("verified");
  });

  it("still defers to the scan's own verdict", () => {
    expect(displayPhaseKey({ ...base, measurementState: "measured" })).toBe("measured");
  });
});

describe("buildActionOverview", () => {
  it("rolls up the latest run and version and lists missing inputs", () => {
    const overview = buildActionOverview(row, {
      location: { id: "loc", slug: "yik-yam", name: lt("Yik Yam Street") },
      latestRun: { state: "succeeded" },
      latestVersion: { id: "v2", version_no: 2, approval_state: "draft", delivery_state: "not_requested" },
    });
    expect(overview.missingInputs).toEqual(["language"]);
    expect(overview.displayPhaseKey).toBe("needs_input");
    expect(overview.latestVersion).toEqual({ id: "v2", versionNo: 2, approvalState: "draft", deliveryState: "not_requested" });
    expect(overview.priorityFactors[0].label.en).toBe(copy.en.workspace.factors.impact);
    expect(overview.displayPhase["zh-HK"]).toBe(copy["zh-HK"].workspace.phases.needs_input);
  });

  it("stops reporting an input the scan already answers, without rewriting the persisted list", () => {
    // A row derived before the evidence-aware rule: required_inputs still lists
    // the review key and action_state is still needs_input, but the detail page
    // resolves the evidence live.
    const overview = buildActionOverview({ ...row, required_inputs: ["brand_voice", "reviews_without_response"], provided_inputs: {} }, {
      location: null,
      latestRun: null,
      latestVersion: null,
      scanSatisfiedInputs: ["reviews_without_response"],
    });
    expect(overview.missingInputs).toEqual(["brand_voice"]);
    expect(overview.requiredInputs).toContain("reviews_without_response");
    expect(overview.evidenceInputs).toEqual(["reviews_without_response"]);
    // The persisted state is unchanged, so the transitional row still reads as
    // needs_input until the next derivation rewrites it.
    expect(overview.displayPhaseKey).toBe("needs_input");
  });

  it("blockingInputs lists only confirmed facts", () => {
    const overview = buildActionOverview(
      { ...row, template_key: "ig-bio", required_inputs: ["brand_voice", "approved_claim", "cta_link"], provided_inputs: {} },
      { location: null, latestRun: null, latestVersion: null },
    );
    expect(overview.missingInputs).toEqual(["brand_voice", "approved_claim", "cta_link"]);
    expect(overview.blockingInputs).toEqual(["approved_claim", "cta_link"]);
  });

  it("does not read a missing run as generating and defaults location to all", () => {
    const overview = buildActionOverview({ ...row, action_state: "recommended", location_id: null }, { location: null, latestRun: null, latestVersion: null });
    expect(overview.displayPhaseKey).toBe("recommended");
    expect(overview.runState).toBe("queued");
    expect(overview.location.slug).toBe("all");
  });

  it("calls a task 'answers saved' only for answers the owner typed, never for brand-derived inputs", () => {
    const brandOnly = buildActionOverview({ ...row, action_state: "recommended", required_inputs: ["brand_voice", "language"], provided_inputs: { brand_voice: "warm", language: "en" } }, { location: null, latestRun: null, latestVersion: null });
    expect(brandOnly.displayPhaseKey).toBe("recommended");
    const answered = buildActionOverview({ ...row, action_state: "ready", required_inputs: ["owner_fact_1", "brand_voice"], provided_inputs: { owner_fact_1: "+852 2345 6789", brand_voice: "warm" } }, { location: null, latestRun: null, latestVersion: null });
    expect(answered.displayPhaseKey).toBe("answers_saved");
  });

  it("counts a typed booking link as saved answers, but not on a checklist task with nothing to draft (QA follow-up, 2026-12-12)", () => {
    const bio = buildActionOverview({ ...row, template_key: "ig-bio", action_state: "ready", required_inputs: ["brand_voice", "approved_claim", "cta_link"],
      provided_inputs: { brand_voice: "warm", cta_link: "https://example.test/book" } }, EMPTY_CTX_FOR_ANSWERS);
    expect(bio.displayPhaseKey).toBe("answers_saved");
    const profile = buildActionOverview({ ...row, template_key: "gbp-profile-fix", action_state: "ready", required_inputs: ["opening_hours", "categories"],
      provided_inputs: { opening_hours: "11:00-21:00 daily" } }, EMPTY_CTX_FOR_ANSWERS);
    expect(profile.displayPhaseKey).not.toBe("answers_saved");
  });

  it("does not count an approved claim a run may have copied from the brand profile, or a blank link", () => {
    const claimOnly = buildActionOverview({ ...row, template_key: "ig-bio", action_state: "recommended", required_inputs: ["brand_voice", "approved_claim", "cta_link"],
      provided_inputs: { brand_voice: "warm", approved_claim: "Family-run since 1998", cta_link: "  " } }, EMPTY_CTX_FOR_ANSWERS);
    expect(claimOnly.displayPhaseKey).toBe("recommended");
  });

  it("counts a typed approved claim only when it differs from the profile's claim", () => {
    const bio = (approved_claim: string, brandApprovedClaim: string | null | undefined) => buildActionOverview(
      { ...row, template_key: "ig-bio", action_state: "ready", required_inputs: ["brand_voice", "approved_claim", "cta_link"], provided_inputs: { brand_voice: "warm", approved_claim } },
      { ...EMPTY_CTX_FOR_ANSWERS, brandApprovedClaim }).displayPhaseKey;
    expect(bio("Handmade noodles since 1998", "Family-run since 1998")).toBe("answers_saved");
    expect(bio("Handmade noodles since 1998", null)).toBe("answers_saved");
    expect(bio("Family-run since 1998", " Family-run since 1998 ")).not.toBe("answers_saved");
    expect(bio("Handmade noodles since 1998", undefined)).not.toBe("answers_saved");
  });
});

const EMPTY_CTX_FOR_ANSWERS = { location: null, latestRun: null, latestVersion: null };

const EMPTY_CTX = { location: null, latestRun: null, latestVersion: null };

describe("delivery mode on the overview", () => {
  // P2.1 item 6 / P2.2 item 12: the page decides whether an agent can draft
  // this action from `delivery`. A wrong value here is what put a "Generate a
  // draft" button on a template whose only possible answer is 409.
  it.each(TEMPLATES.map((t) => [t.key, t.delivery] as const))("surfaces %s as %s", (key, delivery) => {
    const overview = buildActionOverview({ ...row, template_key: key }, EMPTY_CTX);
    expect(overview.delivery).toBe(delivery);
  });

  it("reports null for a template this build no longer declares", () => {
    // Fails closed: the detail page treats a null delivery as "no agent", so a
    // legacy row renders without a control that cannot succeed.
    const overview = buildActionOverview({ ...row, template_key: "retired-template" }, EMPTY_CTX);
    expect(overview.delivery).toBeNull();
  });

  it("agrees with the template registry on which templates have an agent", () => {
    for (const template of TEMPLATES) {
      const agentBacked = template.delivery === "export" || template.delivery === "export_copy";
      expect(agentBacked, `${template.key} delivery=${template.delivery}`).toBe(template.agentKey !== null);
    }
  });
});
