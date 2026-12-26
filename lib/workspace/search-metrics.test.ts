import { describe, expect, it } from "vitest";
import { deriveSearchMetrics } from "@/lib/report/scan-metrics/search";
import { comparableSearchMetric, deriveMetrics } from "./metrics";

const settings = { gl: "hk", hl: "en", device: "mobile", location: "Central", ll: "@22.2,114.1,14z" };
const identity = { workspaceId: "workspace", locationId: "branch", placeId: "listing", market: "hk", scoringVersion: "current" };
const link = "https://fixture.invalid/merchant";
const mention = {
  id: "ai", query: "fixture cafe", query_type: "discovery", engine: "google_ai_mode", settings,
  serpapi: { status: "Success" }, merchant_presence: { ai_mentioned: true, ai_cited: false, ai_citation_urls: [] },
  raw_refs: { ai_mode_markdown: "Fixture Cafe", ai_references: [{ link: "https://other.invalid" }] },
};
const maps = { ...mention, id: "map", engine: "google_maps", merchant_presence: { maps_rank: 3 }, raw_refs: {} };
const cited = {
  ...mention,
  merchant_presence: { ai_mentioned: true, ai_cited: true, ai_citation_urls: [link, link] },
  raw_refs: { ...mention.raw_refs, ai_references: [{ link }, { link }] },
};

function metrics(runs: unknown[], scope = identity) {
  return deriveMetrics({
    rawData: { aeo: { merchant_performance: { runs }, serpapi_runs: [{ ...mention, available: true, brand_organic_rank: 1 }] } },
    findings: [], aeoRows: [], websiteChecks: null, now: new Date("2026-12-12T01:00:00Z"), identity: scope,
  });
}

describe("versioned, scoped search evidence", () => {
  it("QA05 separates a mention from a verified absence of citations and a Maps rank", () => {
    const unknown = metrics([mention, maps]);
    expect(unknown["aeo.v2.ai_mentions"]).toBe(1);
    expect(unknown["aeo.v2.ai_answers"]).toBe(1);
    expect(unknown["aeo.v2.ai_cited_answers"]).toBeUndefined();
    expect(unknown["aeo.v2.maps_rank"]).toBe(3);
    expect(unknown["aeo.v2.organic_rank"]).toBeUndefined();
    const complete = metrics([{ ...mention, raw_refs: { ...mention.raw_refs, ai_references_complete: true } }, maps]);
    expect(complete["aeo.v2.ai_cited_answers"]).toBe(0);
    expect(complete["aeo.v2.citation_answers"]).toBe(1);
    expect(complete["aeo.ai_citation_count"]).toBeUndefined();
  });

  it("QA06 measures only organic rank for a search with no answer", () => {
    const result = metrics([{ ...mention, engine: "google", raw_refs: {}, merchant_presence: { organic_rank: 4 } }]);
    expect(result["aeo.v2.organic_rank"]).toBe(4);
    expect(result["aeo.v2.ai_answers"]).toBeUndefined();
    expect(result["aeo.v2.ai_cited_answers"]).toBeUndefined();
  });

  it("QA07 excludes contradictions, failed and unsupported inputs, and withholds truncated trends", () => {
    const runs = [mention, cited, { ...mention, id: "err", serpapi: { status: "Error" } }, { ...mention, id: "old", unsupported: true }];
    const group = deriveSearchMetrics({ merchant_performance: { runs } }).groups[0];
    expect(group.coverage.excluded).toMatchObject({ failed: 1, conflict: 1, unsupported: 1 });
    expect(metrics(runs)["aeo.v2.ai_mentions"]).toBeUndefined();
    const long = metrics(Array.from({ length: 1001 }, (_, index) => ({ ...mention, id: String(index), query: `query ${index}` })));
    expect(comparableSearchMetric("aeo.v2.ai_mentions", long, long)).toBe(false);
  });

  it("QA08 counts an explicit citation once, never infers above from prose, and separates request scopes", () => {
    const current = metrics([{ ...cited, competitors_mentioned: ["Other"] }, cited, maps]);
    expect(current["aeo.v2.ai_cited_answers"]).toBe(1);
    expect(current["aeo.v2.citation_answers"]).toBe(1);
    expect(current["aeo.competitors_above"]).toBeUndefined();
    expect(comparableSearchMetric("aeo.v2.ai_cited_answers", current, metrics([cited]))).toBe(true);
    expect(comparableSearchMetric("aeo.v2.ai_cited_answers", current, metrics([{ ...cited, settings: { ...settings, device: "desktop" } }]))).toBe(false);
    expect(comparableSearchMetric("aeo.v2.maps_rank", current, metrics([{ ...maps, settings: { ...settings, ll: null } }]))).toBe(false);
    for (const field of Object.keys(identity)) {
      expect(comparableSearchMetric("aeo.v2.maps_rank", current, metrics([maps], { ...identity, [field]: "other" }))).toBe(false);
    }
    expect(JSON.stringify(current)).not.toMatch(/fixture cafe|fixture\.invalid|Central|@22\.2/);
    expect(metrics([{ ...cited, raw_refs: mention.raw_refs }])["aeo.v2.ai_cited_answers"]).toBeUndefined();
  });
});
