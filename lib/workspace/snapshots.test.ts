import type { SnapshotRepository } from "@/lib/repositories/snapshots";
import { completionId } from "./completion-id";
import type { ScanSnapshotRow, SnapshotJobRow } from "./snapshots";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildSnapshot, linkComparable, rowToSnapshot, websiteUrlOf, type ScanDiffRow } from "./snapshots";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  job: null as Row | null,
  locations: [] as Row[],
  findings: [] as Row[],
  aeo: [] as Row[],
  diffs: [] as ScanDiffRow[],
  snapshotsByJob: {} as Record<string, Row | undefined>,
  upserts: [] as Row[],
  audits: [] as Row[],
  auditError: false,
}));

/** Explicit domain ports; SQL scope and concurrency are covered by owned database suites. */
function client(): SnapshotRepository {
 return {
  async job(){if(state.job?.workspace_id && state.job.location_id && !state.locations.some(row=>row.id===state.job!.location_id && row.workspace_id===state.job!.workspace_id))throw new Error('snapshot_scope_mismatch');return state.job as unknown as SnapshotJobRow|null;},
  async findings(){return state.findings as Awaited<ReturnType<SnapshotRepository['findings']>>;},
  async aeo(){return state.aeo as Awaited<ReturnType<SnapshotRepository['aeo']>>;},
  async forJob(id){return (state.snapshotsByJob[id] ?? null) as ScanSnapshotRow|null;},
  async byId(id){return (Object.values(state.snapshotsByJob).find(row=>row?.id===id) ?? null) as ScanSnapshotRow|null;},
  async diff(id){return state.diffs.find(row=>row.head_job_id===id) ?? null;},
  async save(row){const existing=state.snapshotsByJob[row.job_id];const createdAt=typeof existing?.created_at==='string'?existing.created_at:'2026-09-03T00:00:00Z';const saved={id:typeof existing?.id==='string'?existing.id:`snap-${row.job_id}`,created_at:createdAt,...row};state.upserts.push(saved);state.snapshotsByJob[row.job_id]=saved;return saved;},
  async ensureAudit(snapshot){if(state.auditError)throw new Error('snapshot audit lookup failed');if(!state.audits.some(row=>row.entity_id===snapshot.id))state.audits.push({idempotency_key:completionId('snapshot.created',snapshot.id),workspace_id:snapshot.workspaceId,location_id:snapshot.locationId,actor_type:'scanner',actor_id:null,event:'snapshot.created',entity_type:'scan_snapshot',entity_id:snapshot.id,payload:{locale:null,coverage:snapshot.coverage,overall_score:snapshot.overallScore,job_id:snapshot.jobId}});},
 };
}

const job = {
  id: "job-head",
  workspace_id: "ws-1",
  location_id: "loc-1",
  region: "hk",
  status: "done",
  completed_at: "2026-09-01T10:00:00Z",
  created_at: "2026-09-01T09:00:00Z",
  scoring_version: "2026-08-16",
  overall_score: "62",
  score_coverage: "0.78",
  module_results: {
    gbp: { status: "measured", score: 71, confidence: "high", limitationCode: null },
    ig: { status: "unavailable", score: null, confidence: "none", limitationCode: "IG_HANDLE_NOT_PROVIDED" },
  },
  module_scores: null,
  raw_data: { gbp: { rating: 4.2, reviews_count: 3, reviews: [{ owner_response: null, time: "2026-08-30T00:00:00Z" }] } },
  input_snapshot: { websiteUrl: "https://example.test" },
  website_url: null,
};

const diffComparable: ScanDiffRow = {
  id: "diff-1",
  base_job_id: "job-base",
  head_job_id: "job-head",
  comparable: true,
  incomparable_reason: null,
  composite_withheld_reason: null,
  intersection_modules: ["gbp"],
  composite_base: 66,
  composite_head: 62,
  composite_delta: -4,
  resolved_findings: [],
  regressed_findings: ["gbp.owner_response_low"],
  decayed_findings: [],
  lost_coverage: [],
  gained_coverage: [],
  created_at: "2026-09-01T10:01:00Z",
};

const fetchWebsite = async () => ({ evaluated: 15, passed: 9, results: [{ key: "faq_schema" as const, pass: false }] });

beforeEach(() => {
  state.auditError = false;
  state.job = { ...job };
  state.locations = [{ id: "loc-1", workspace_id: "ws-1" }];
  state.findings = [];
  state.aeo = [];
  state.diffs = [];
  state.snapshotsByJob = {};
  state.upserts = [];
  state.audits = [];
});

describe("linkComparable", () => {
  it("copies diff_id always and comparable_to only when comparable", () => {
    expect(linkComparable(null, "snap-base")).toEqual({ comparableTo: null, diffId: null });
    expect(linkComparable({ ...diffComparable, comparable: false, incomparable_reason: "SCORING_VERSION_MISMATCH" }, "snap-base")).toEqual({
      comparableTo: null,
      diffId: "diff-1",
    });
    expect(linkComparable(diffComparable, "snap-base")).toEqual({ comparableTo: "snap-base", diffId: "diff-1" });
  });
});

describe("buildSnapshot", () => {
  it("refuses a foreign persisted location before replaying or repairing an audit", async () => {
    const repo = client();
    const saved = await buildSnapshot(repo, "job-head", { fetchWebsite });
    state.audits = [];
    state.locations = [{ id: "loc-1", workspace_id: "foreign" }];
    const website = vi.fn(fetchWebsite);
    await expect(buildSnapshot(repo, "job-head", { fetchWebsite: website })).rejects.toThrow("snapshot_scope_mismatch");
    expect(website).not.toHaveBeenCalled();
    expect(state.audits).toEqual([]);
    expect(saved.locationId).toBe("loc-1");
  });
  it("refuses a job that is not attached to a workspace", async () => {
    state.job = { ...job, workspace_id: null };
    await expect(buildSnapshot(client(), "job-head", { fetchWebsite })).rejects.toThrow("snapshot_requires_workspace");
    expect(state.upserts).toHaveLength(0);
  });

  it("stores states, metrics, website checks and links a comparable diff", async () => {
    state.diffs = [diffComparable];
    state.snapshotsByJob["job-base"] = { id: "snap-base", job_id: "job-base", workspace_id: "ws-1", location_id: "loc-1" };
    const snapshot = await buildSnapshot(client(), "job-head", { fetchWebsite, now: new Date("2026-09-03T00:00:00Z") });
    expect(snapshot.overallScore).toBe(62);
    expect(snapshot.coverage).toBe(0.78);
    expect(snapshot.moduleStates.instagram.status).toBe("unavailable");
    expect(snapshot.moduleStates.website.status).toBe("measured");
    expect(snapshot.metrics["gbp.rating"]).toBe(4.2);
    expect(snapshot.metrics["website.checks_passed"]).toBe(9);
    expect(snapshot.comparableTo).toBe("snap-base");
    expect(snapshot.diffId).toBe("diff-1");
    expect(state.audits).toHaveLength(1);
    expect(state.audits[0]).toMatchObject({ event: "snapshot.created", actor_type: "scanner", workspace_id: "ws-1" });
  });

  it("keeps diff_id but no comparable_to on a SCORING_VERSION_MISMATCH diff", async () => {
    state.diffs = [{ ...diffComparable, comparable: false, incomparable_reason: "SCORING_VERSION_MISMATCH" }];
    state.snapshotsByJob["job-base"] = { id: "snap-base", job_id: "job-base", workspace_id: "ws-1", location_id: "loc-1" };
    const snapshot = await buildSnapshot(client(), "job-head", { fetchWebsite });
    expect(snapshot.comparableTo).toBeNull();
    expect(snapshot.diffId).toBe("diff-1");
  });

  it("repairs only the missing comparison link while preserving prior observation time, metrics, states and checks", async () => {
    const checks = { evaluated: 15, passed: 9, results: [{ key: "faq_schema" as const, pass: false }] };
    const original = {
      id: "snap-existing", job_id: "job-head", workspace_id: "ws-1", location_id: "loc-1", market: "hk",
      observed_at: "2026-09-01T09:59:59Z", scoring_version: "2026-08-16", overall_score: "62", coverage: "0.78",
      module_states: { google_business: { status: "measured", confidence: "high", score: 71, limitationCode: null } },
      metrics: { "gbp.rating": 4.2, "website.checks_passed": 9 }, website_checks: checks,
      comparable_to: null, diff_id: null, created_at: "2026-09-01T10:00:01Z",
    };
    state.snapshotsByJob["job-head"] = original;
    state.diffs = [diffComparable];
    state.snapshotsByJob["job-base"] = { id: "snap-base", job_id: "job-base", workspace_id: "ws-1", location_id: "loc-1" };
    const fetch = vi.fn(fetchWebsite);

    const snapshot = await buildSnapshot(client(), "job-head", { persistedOnly: true, fetchWebsite: fetch });

    expect(fetch).not.toHaveBeenCalled();
    expect(snapshot).toMatchObject({
      id: "snap-existing", observedAt: "2026-09-01T09:59:59Z", metrics: original.metrics,
      websiteChecks: checks, diffId: "diff-1", comparableTo: "snap-base",
    });
    expect(state.upserts.at(-1)).toMatchObject({
      observed_at: "2026-09-01T09:59:59Z", metrics: original.metrics,
      website_checks: checks, diff_id: "diff-1", comparable_to: "snap-base",
    });
    expect(original).toMatchObject({ diff_id: null, comparable_to: null });
  });

  it("reuses persisted evidence on retry and records the audit event once", async () => {
    await buildSnapshot(client(), "job-head", { fetchWebsite });
    await buildSnapshot(client(), "job-head", { fetchWebsite });
    expect(state.upserts).toHaveLength(1);
    expect(state.audits).toHaveLength(1);
  });

  it("reports the website as unsupported when no url is known", async () => {
    state.job = { ...job, input_snapshot: {}, raw_data: {} };
    const snapshot = await buildSnapshot(client(), "job-head", { fetchWebsite });
    expect(snapshot.moduleStates.website.status).toBe("unsupported");
    expect(snapshot.websiteChecks).toBeNull();
  });

  it("caps coverage for a new snapshot of historically ambiguous Instagram evidence", async () => {
    state.findings = [{ finding_key: "ig.story_highlights_missing", evidence: { highlights_count: 0 } }];
    const snapshot = await buildSnapshot(client(), "job-head", { persistedOnly: true });
    expect(snapshot).toMatchObject({ coverage: 0.35, overallScore: null });
    expect(state.upserts[0]).toMatchObject({ coverage: 0.35 });
  });

  // The completion path holds row locks and may not fetch, so checks the caller
  // collected beforehand are the only website evidence a post-scan snapshot can
  // carry. Before this, every snapshot after the claim recorded the website as
  // unmeasured forever and `website.checks_passed` never had an after value.
  it("accepts website checks the caller already collected, without fetching, even in persisted-evidence mode", async () => {
    const website = vi.fn(fetchWebsite);
    const collected = { evaluated: 15, passed: 12, results: [{ key: "faq_schema" as const, pass: true }] };
    const snapshot = await buildSnapshot(client(), "job-head", { persistedOnly: true, websiteChecks: collected, fetchWebsite: website });
    expect(website).not.toHaveBeenCalled();
    expect(snapshot.websiteChecks).toEqual(collected);
    expect(snapshot.moduleStates.website).toMatchObject({ status: "measured", limitationCode: null });
    expect(snapshot.metrics["website.checks_passed"]).toBe(12);
    expect(snapshot.metrics["website.has_faq_schema"]).toBe(1);
  });

  it("separates a site we could not read from one we never looked at", async () => {
    const unreadable = await buildSnapshot(client(), "job-head", { persistedOnly: true, websiteChecks: { evaluated: 0, passed: 0, results: [] } });
    expect(unreadable.moduleStates.website).toMatchObject({ status: "unavailable", limitationCode: "WEBSITE_UNREACHABLE" });
    state.snapshotsByJob = {};
    state.upserts = [];
    const unlooked = await buildSnapshot(client(), "job-head", { persistedOnly: true, websiteChecks: null });
    expect(unlooked.moduleStates.website).toMatchObject({ status: "unavailable", limitationCode: "WEBSITE_CHECKS_NOT_RECORDED" });
    expect(unlooked.metrics["website.checks_passed"]).toBeUndefined();
  });
});

describe("rowToSnapshot / websiteUrlOf", () => {
  it("omits a historical unverified zero and its composite without changing the stored observation", () => {
    const metrics = { "ig.highlights_count": 0, "ig.followers": 100, "gbp.rating": 4.5 };
    const row = {
      id: "snapshot", job_id: "job", workspace_id: "workspace", location_id: "location", market: "hk",
      observed_at: job.created_at, scoring_version: job.scoring_version, overall_score: 70, coverage: 1,
      module_states: {
        instagram: { status: "measured", score: 70 },
        google_business: { status: "measured", score: 72 },
        search_ai: { status: "failed", score: null },
      }, metrics, website_checks: null,
      comparable_to: "base", diff_id: "old-diff", created_at: job.created_at,
    };
    expect(rowToSnapshot(row)).toMatchObject({
      moduleStates: { instagram: { status: "unavailable", score: null } },
      coverage: 0.35, overallScore: null, diffId: null, comparableTo: null,
    });
    expect(rowToSnapshot({ ...row, coverage: 0.2 }).coverage).toBe(0.2);
    expect(row.coverage).toBe(1);
    expect(rowToSnapshot(row).metrics).toEqual({ "gbp.rating": 4.5 });
    expect(row.metrics["ig.highlights_count"]).toBe(0);
  });
  it("parses numeric strings and tolerates missing json columns", () => {
    const record = rowToSnapshot({
      id: "s",
      job_id: "j",
      workspace_id: "w",
      location_id: null,
      market: "tw",
      observed_at: "2026-09-01T00:00:00Z",
      scoring_version: null,
      overall_score: null,
      coverage: "0.5",
      module_states: null,
      metrics: null,
      website_checks: null,
      comparable_to: null,
      diff_id: null,
      created_at: "2026-09-01T00:00:00Z",
    });
    expect(record.market).toBe("tw");
    expect(record.overallScore).toBeNull();
    expect(record.coverage).toBe(0.5);
    expect(record.moduleStates.google_business.status).toBe("unavailable");
    expect(record.metrics).toEqual({});
  });

  it("finds the website url in the column, the snapshot or the raw data", () => {
    expect(websiteUrlOf({ website_url: " https://a.test ", input_snapshot: null, raw_data: null })).toBe("https://a.test");
    expect(websiteUrlOf({ website_url: null, input_snapshot: { website_url: "https://b.test" }, raw_data: null })).toBe("https://b.test");
    expect(websiteUrlOf({ website_url: null, input_snapshot: null, raw_data: { aeo: { website: { url: "https://c.test" } } } })).toBe("https://c.test");
    expect(websiteUrlOf({ website_url: null, input_snapshot: null, raw_data: null })).toBeNull();
  });
});


it("repairs a missing snapshot audit after snapshot persistence without refetching evidence", async () => {
  const fetch = vi.fn(fetchWebsite);
  state.auditError = true;
  await expect(buildSnapshot(client(), "job-head", { fetchWebsite: fetch })).rejects.toThrow("snapshot audit lookup failed");
  expect(state.upserts).toHaveLength(1);
  state.auditError = false;
  await buildSnapshot(client(), "job-head", { fetchWebsite: fetch });
  await buildSnapshot(client(), "job-head", { fetchWebsite: fetch });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(state.audits).toHaveLength(1);
});
