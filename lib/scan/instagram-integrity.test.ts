import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectScanProviders, deriveTrustProvider, processScan,
  type ClaimedScanJob, type ScanPersistence,
} from "@sme-scanner/scan-engine";
import { deriveActions } from "@/lib/workspace/actions";
import { deriveMetrics } from "@/lib/workspace/metrics";
import { deriveModuleStates } from "@/lib/workspace/module-states";
import * as fixtures from "./fixtures";
import { resolveScanCollector } from "./run";

const job: ClaimedScanJob = {
  id: "scan", business_name: "Fixture café", ig_handle: "fixture",
  ig_match_provenance: "picker_confirmed", website_url: null,
  industry: "餐飲", district: null, region: "hk",
};
const now = new Date("2026-12-25T09:00:00Z");
type Scenario = "ok" | "503" | "429" | "timeout" | "malformed" | "empty" | "private";

async function scan(scenario: Scenario) {
  const peer = await fixtures.createFixtureCollector("kam-man-house", { now: () => now })(job, async () => {});
  vi.stubEnv("RAPIDAPI_INSTAGRAM_KEY", "fixture-only");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const responses = {
    "ig_get_fb_profile.php": { username: "fixture", follower_count: 5000, external_url: "https://example.invalid", is_private: scenario === "private" },
    "get_ig_user_highlights.php": scenario === "empty" ? [] : scenario === "malformed" ? [{ invalid: true }]
      : Array.from({ length: 8 }, (_, index) => ({ id: String(index), title: "Menu" })),
    "get_ig_user_posts.php": [{ id: "42", like_count: 300, media_type: 1 }],
    "get_ig_user_reels.php": [{ id: "45", like_count: 300 }],
    "get_ig_user_stories.php": [],
  };
  const requests = vi.fn(async (input: string) => {
    const endpoint = new URL(input).pathname.slice(1);
    if (!Object.hasOwn(responses, endpoint)) throw new Error("unexpected fixture endpoint");
    if (endpoint === "get_ig_user_highlights.php") {
      if (scenario === "timeout") throw new DOMException("fixture timeout", "TimeoutError");
      if (scenario === "503" || scenario === "429") return new Response(null, { status: Number(scenario) });
    }
    return Response.json(responses[endpoint as keyof typeof responses]);
  });
  vi.stubGlobal("fetch", requests);
  vi.spyOn(fixtures, "createFixtureCollector").mockReturnValueOnce(async (claimed, stage) => {
    const supplier = await collectScanProviders(claimed, stage);
    return {
      ...supplier, gbp: peer.gbp,
      trust: deriveTrustProvider(supplier.ig, peer.gbp, now.toISOString()),
      raw: { ...supplier.raw, gbp: peer.raw?.gbp },
    };
  });
  const persist = vi.fn(async (_result: ScanPersistence) => {});
  await processScan(job.id, {
    collect: resolveScanCollector({ NODE_ENV: "test", SCAN_SOURCES: "fixture" }),
    store: {
      claimJob: async () => job, persist, fail: async () => false,
      recordTerminal: async () => {}, setStage: async () => {},
    },
    persistEvidence: async () => {},
  });
  expect(requests).toHaveBeenCalledTimes(scenario === "private" ? 1 : 5);
  expect(persist).toHaveBeenCalledOnce();
  const saved = structuredClone(persist.mock.calls[0][0]);
  const findings = saved.findings.map(finding => ({
    ...finding, owner_message_en: finding.owner_message_en ?? null, evidence: finding.evidence ?? null,
  }));
  const metrics = deriveMetrics({ rawData: saved.rawData, findings, aeoRows: [], websiteChecks: null, now });
  const moduleStates = deriveModuleStates({ status: saved.status, module_results: saved.moduleResults, module_scores: null }, null, false);
  const tasks = deriveActions({
    findings, latestDiff: null, brandProfileExists: false, existingDrafts: new Set(),
    googleConnection: { status: "active" }, industry: job.industry, now,
    snapshot: {
      id: "snapshot", jobId: job.id, locationId: "branch", workspaceId: "workspace", market: "hk",
      observedAt: now.toISOString(), createdAt: now.toISOString(), scoringVersion: saved.scoringVersion,
      overallScore: saved.overall, coverage: saved.coverage, moduleStates, metrics,
      websiteChecks: null, comparableTo: null, diffId: null,
    },
  });
  return { saved, metrics, moduleStates, tasks };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Instagram evidence through the application collector and scan processor", () => {
  it.each(["503", "empty", "429", "timeout", "malformed", "private"] as const)("withholds %s without a missing-content deduction or task", async scenario => {
    const { saved, metrics, moduleStates, tasks } = await scan(scenario);
    expect(saved.findings.map(finding => finding.finding_key)).not.toContain("ig.story_highlights_missing");
    expect(saved.findings.some(finding => ["ig", "trust"].includes(finding.module))).toBe(false);
    expect(tasks.flatMap(task => task.sourceFindingKeys).some(key => /^(ig|trust)\./.test(key))).toBe(false);
    expect(moduleStates.instagram).toMatchObject({ status: "unavailable", score: null, limitationCode: "IG_EVIDENCE_INCOMPLETE" });
    expect(saved.moduleResults.trust.score).toBeNull();
    expect(saved.overall).toBeNull();
    expect(saved.status).toBe("partial");
    expect(moduleStates.google_business.status).toBe("measured");
    expect(metrics["gbp.rating"]).toBeGreaterThan(0);
    expect(Object.keys(metrics).some(key => key.startsWith("ig."))).toBe(false);
  });

  it("preserves eight observed Highlights and the measured peer", async () => {
    const { saved, metrics, moduleStates } = await scan("ok");
    expect(moduleStates.instagram.status).toBe("measured");
    expect(saved.overall).not.toBeNull();
    expect(metrics["ig.highlights_count"]).toBe(8);
    expect(saved.findings.map(finding => finding.finding_key)).not.toContain("ig.story_highlights_missing");
    expect(moduleStates.google_business.status).toBe("measured");
  });
});
