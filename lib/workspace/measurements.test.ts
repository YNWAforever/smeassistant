import type { MeasurementRepository } from "@/lib/repositories/measurements";
import { completionId } from "./completion-id";
import { rowToSnapshot, type ScanSnapshotRow } from "./snapshots";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ScanDiffRow, SnapshotRecord } from "./snapshots";
import { buildMeasurement, recordMeasurements, TEMPLATE_METRIC, windowDaysBetween } from "./measurements";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  snapshots: {} as Record<string, Row>,
  headJob: { created_at: "2026-09-01T09:00:00Z" } as Row | null,
  actions: [] as Row[],
  measurements: [] as Row[],
  versions: [] as Row[],
  applications: [] as Row[],
  inserted: [] as Row[],
  updateError: false,
  latestSnapshotId: "snap-head",
  updates: [] as { patch: Row; ids: unknown }[],
}));

function client(): MeasurementRepository {
 return {
  async base(head){const row=state.snapshots[head.comparableTo!];return row?rowToSnapshot(row as unknown as ScanSnapshotRow):null;},
  async headJob(){return state.headJob as {created_at:string}|null;},
  async actions(){return state.actions as unknown as Awaited<ReturnType<MeasurementRepository['actions']>>;},
  async existing(head){return state.measurements.filter(m=>m.after_snapshot_id===head.id) as unknown as Awaited<ReturnType<MeasurementRepository['existing']>>;},
  async exports(){return state.versions as unknown as Awaited<ReturnType<MeasurementRepository['exports']>>;},
  async applications(){return state.applications.filter(row=>!row.retracted_at) as unknown as Awaited<ReturnType<MeasurementRepository['applications']>>;},
  async insert(rows,head){const fresh=rows.map(row=>({...row,id:completionId('measurement',row.action_id,head.id)})).filter(row=>!state.measurements.some(existing=>existing.id===row.id));state.inserted.push(...fresh);state.measurements.push(...fresh);return fresh.length;},
  async latest(){return {id:state.latestSnapshotId};},
  async updateState(_head,ids,value,now){if(state.updateError)throw new Error('measurement state update failed');state.updates.push({patch:{measurement_state:value,updated_at:now},ids});},
 };
}

const measured = { status: "measured", confidence: "high", score: null, limitationCode: null } as const;
const moduleStates = { google_business: measured, instagram: measured, search_ai: measured, website: measured };
const scope = { workspace_id: "ws-1", location_id: "loc-1" };
const review = { ...scope, id: "a-review", template_key: "review-response", action_state: "recommended" };
const social = { ...scope, id: "a-social", template_key: "social-post", action_state: "recommended" };
const version = (action = review, overrides: Row = {}) => ({
  ...scope,
  id: `version-${action.id}`,
  action_id: action.id,
  approval_state: "approved",
  approved_at: "2026-08-01T00:00:00Z",
  first_exported_at: null,
  first_published_at: null,
  verified_at: null,
  ...overrides,
});
const application = (action = review, overrides: Row = {}) => ({
  ...scope,
  id: `application-${action.id}`,
  action_id: action.id,
  output_version_id: version(action).id,
  source: "owner_asserted",
  asserted_at: "2026-08-25T00:00:00Z",
  retracted_at: null,
  ...overrides,
});
const publish = (at: string, exportedAt: string | null = null) =>
  version(review, { first_exported_at: exportedAt, first_published_at: at, verified_at: at });

const snapshotRow = (over: Row): Row => ({
  id: "snap-head",
  job_id: "job-head",
  workspace_id: "ws-1",
  location_id: "loc-1",
  market: "hk",
  observed_at: "2026-09-01T10:00:00Z",
  scoring_version: "2026-08-16",
  overall_score: 62,
  coverage: 0.78,
  module_states: moduleStates,
  metrics: {},
  website_checks: null,
  comparable_to: null,
  diff_id: null,
  created_at: "2026-09-01T10:00:00Z",
  ...over,
});

function snapshot(over: Partial<SnapshotRecord>): SnapshotRecord {
  return {
    id: "snap-head",
    jobId: "job-head",
    workspaceId: "ws-1",
    locationId: "loc-1",
    market: "hk",
    observedAt: "2026-09-01T10:00:00Z",
    scoringVersion: "2026-08-16",
    overallScore: 62,
    coverage: 0.78,
    moduleStates,
    metrics: { "gbp.response_rate_pct": 60, "ig.days_since_last_post": 3 },
    websiteChecks: null,
    comparableTo: "snap-base",
    diffId: "diff-1",
    createdAt: "2026-09-01T10:00:00Z",
    ...over,
  };
}

const diff: ScanDiffRow = {
  id: "diff-1",
  base_job_id: "job-base",
  head_job_id: "job-head",
  comparable: true,
  incomparable_reason: null,
  composite_withheld_reason: null,
  intersection_modules: ["gbp", "ig"],
  composite_base: 55,
  composite_head: 62,
  composite_delta: 7,
  resolved_findings: [],
  regressed_findings: [],
  decayed_findings: [],
  lost_coverage: [],
  gained_coverage: [],
  created_at: "2026-09-01T10:01:00Z",
};

beforeEach(() => {
  state.updateError = false;
  state.latestSnapshotId = "snap-head";
  state.snapshots = {
    "snap-base": snapshotRow({ id: "snap-base", job_id: "job-base", observed_at: "2026-08-02T10:00:00Z", metrics: { "gbp.response_rate_pct": 20, "ig.days_since_last_post": 14 } }),
  };
  state.headJob = { created_at: "2026-09-01T09:00:00Z" };
  state.actions = [review, social];
  state.measurements = [];
  state.versions = [];
  state.applications = [];
  state.inserted = [];
  state.updates = [];
});

describe("TEMPLATE_METRIC", () => {
  it("maps every measurable template to a snapshot metric, and leaves the reconnect template out", () => {
    expect(TEMPLATE_METRIC["review-response"]).toBe("gbp.response_rate_pct");
    expect(TEMPLATE_METRIC["social-post"]).toBe("ig.days_since_last_post");
    expect(TEMPLATE_METRIC["visibility-content"]).toBe("website.has_faq_schema");
    expect(TEMPLATE_METRIC["website-basics"]).toBe("website.checks_passed");
    expect(TEMPLATE_METRIC["google-reconnect"]).toBeUndefined();
  });
});

describe("buildMeasurement / windowDaysBetween", () => {
  it("rounds the window to whole days and the delta to one decimal", () => {
    expect(windowDaysBetween("2026-08-02T10:00:00Z", "2026-09-01T10:00:00Z")).toBe(30);
    const row = buildMeasurement({
      action: review,
      base: snapshot({ id: "snap-base", metrics: { "gbp.response_rate_pct": 20.04 } }),
      head: snapshot({ metrics: { "gbp.response_rate_pct": 60.55 } }),
      intersectionModules: diff.intersection_modules,
      basis: null,
    });
    expect(row).toMatchObject({ before_value: 20.04, after_value: 60.55, delta: 40.5, fact_type: "Observed" });
  });
});

describe("recordMeasurements", () => {
  it("QA09: ignores a Dec 1 Google post export without suppressing the Dec 10–20 raw change", async () => {
    state.actions = [{ ...review, template_key: "gbp-post" }];
    state.versions = [version(review, { first_exported_at: "2026-12-01T00:00:00Z" })];
    state.snapshots["snap-base"].observed_at = "2026-12-10T00:00:00Z";
    state.snapshots["snap-base"].metrics = { "gbp.days_since_last_review": 12 };
    state.headJob = { created_at: "2026-12-20T00:00:00Z" };
    const headSnapshot = snapshot({ observedAt: "2026-12-20T01:00:00Z", metrics: { "gbp.days_since_last_review": 2 } });

    const result = await recordMeasurements(client(), { headSnapshot, diff });
    expect(result).toEqual({ comparable: true, recorded: 0, skipped: 0 });
    expect(state.measurements).toEqual([]);
    expect(state.updates).toEqual([]);
    expect(state.snapshots["snap-base"].metrics).toEqual({ "gbp.days_since_last_review": 12 });
    expect(headSnapshot.metrics).toEqual({ "gbp.days_since_last_review": 2 });
  });

  it("QA10: distinguishes a measured zero from a missing baseline without attribution", async () => {
    state.snapshots["snap-base"].metrics = { "gbp.response_rate_pct": 0 };
    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
    expect(state.measurements).toEqual([
      expect.objectContaining({ action_id: review.id, before_value: 0, after_value: 60, delta: 60, fact_type: "Observed", attribution_basis: null }),
      expect.objectContaining({ action_id: social.id, before_value: null, after_value: 3, delta: null, fact_type: "Unknown", attribution_basis: null }),
    ]);
    expect(state.updates).toEqual([]);
  });

  it("QA10: withholds a metric outside the shared modules even when old numeric fields remain", async () => {
    state.actions = [review];
    state.applications = [application()];
    state.versions = [version()];
    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff: { ...diff, intersection_modules: ["ig"] } });
    expect(state.inserted[0]).toMatchObject({ fact_type: "Unknown", delta: null, attribution_basis: null });
  });

  it("QA10: an unavailable source cannot contribute a stale numeric observation", async () => {
    state.actions = [review];
    state.snapshots["snap-base"].module_states = { google_business: { ...measured, status: "unavailable" } };
    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
    expect(state.inserted[0]).toMatchObject({ fact_type: "Unknown", before_value: null, after_value: 60, delta: null, attribution_basis: null });
  });

  it.each([null, { created_at: null }, { created_at: "not-a-date" }, { created_at: "2026-09-02T00:00:00Z" }])(
    "QA11: never substitutes scan completion for a missing or invalid start %o", async (headJob) => {
      state.actions = [review];
      state.headJob = headJob;
      state.versions = [version()];
      state.applications = [application()];
      await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
      expect(state.inserted[0]).toMatchObject({ fact_type: "Observed", attribution_basis: null });
      expect(state.updates).toEqual([]);
    },
  );

  it.each(["2026-08-01T23:59:59Z", "2026-08-02T10:00:00Z", "2026-09-01T09:00:00Z"])(
    "QA11: checks both strict bounds for applications and publications at %s", async (at) => {
      state.versions = [publish(at), version(social)];
      state.applications = [application(social, { asserted_at: at })];
      await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
      expect(state.inserted).toHaveLength(2);
      for (const row of state.inserted) expect(row).toMatchObject({ fact_type: "Observed", attribution_basis: null });
      expect(state.updates).toEqual([]);
    },
  );

  it("QA11: neither an unbound legacy assertion nor a retracted one earns credit", async () => {
    state.versions = [version(), version(social)];
    state.applications = [
      application(review, { output_version_id: null }),
      application(social, { retracted_at: "2026-08-26T00:00:00Z" }),
    ];
    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
    expect(state.inserted).toHaveLength(2);
    for (const row of state.inserted) expect(row).toMatchObject({ fact_type: "Observed", attribution_basis: null });
    expect(state.updates).toEqual([]);
  });

  it.each([{ workspace_id: "ws-2" }, { location_id: "loc-2" }, { location_id: null }])(
    "QA11: refuses an unrelated or unscoped action %o", async (scopeChange) => {
      state.actions = [{ ...review, ...scopeChange }];
      state.versions = [publish("2026-08-20T00:00:00Z")];
      await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
      expect(state.inserted).toEqual([]);
      expect(state.updates).toEqual([]);
    },
  );

  it.each([{ market: "tw" }, { scoring_version: null }, { scoring_version: "different" }, { id: "another" }, { location_id: "loc-2" }])(
    "QA11: rejects an incompatible snapshot %o", async (overrides) => {
      Object.assign(state.snapshots["snap-base"], overrides);
      const result = await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
      expect(result.comparable).toBe(false);
      expect(state.inserted).toEqual([]);
    },
  );

  it("is Attributed for a verified application before the head scan started, Observed otherwise", async () => {
    state.versions = [publish("2026-08-20T00:00:00Z")];

    const outcome = await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });

    expect(outcome).toEqual({ comparable: true, recorded: 2, skipped: 0 });
    const byAction = Object.fromEntries(state.inserted.map((row) => [row.action_id, row]));
    expect(byAction["a-review"]).toMatchObject({
      workspace_id: "ws-1",
      before_snapshot_id: "snap-base",
      after_snapshot_id: "snap-head",
      metric_key: "gbp.response_rate_pct",
      before_value: 20,
      after_value: 60,
      delta: 40,
      fact_type: "Attributed",
      window_days: 30,
    });
    // a-social's measurement row is still recorded -- it is honest Observed
    // evidence and Insights shows it.
    expect(byAction["a-social"]).toMatchObject({ metric_key: "ig.days_since_last_post", before_value: 14, after_value: 3, delta: -11, fact_type: "Observed" });
    expect(state.updates).toEqual([{ patch: expect.objectContaining({ measurement_state: "measured" }), ids: ["a-review"] }]);
  });

  it("labels an action the owner completed without ever exporting", async () => {
    // Completion is the other way into the loop: PATCH /api/actions/[id] lets an
    // owner mark an action done with no version at all, and that is real work.
    state.actions = [{ ...social, action_state: "completed" }];
    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
    expect(state.inserted[0]).toMatchObject({ fact_type: "Observed", attribution_basis: null });
    expect(state.updates).toEqual([{ patch: expect.objectContaining({ measurement_state: "measured" }), ids: ["a-social"] }]);
  });

  it("an export after the head scan started does not attribute the change", async () => {
    state.versions = [version(review, { first_exported_at: "2026-09-01T09:30:00Z" })];
    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
    expect(state.inserted.find((row) => row.action_id === "a-review")?.fact_type).toBe("Observed");
  });

  it("is Unknown with a null delta when either value is missing, and marks the action insufficient_coverage", async () => {
    state.actions = [review];
    state.versions = [publish("2026-08-20T00:00:00Z")];

    await recordMeasurements(client(), { headSnapshot: snapshot({ metrics: {} }), diff });

    expect(state.inserted[0]).toMatchObject({ before_value: 20, after_value: null, delta: null, fact_type: "Unknown", attribution_basis: null });
    expect(state.updates).toEqual([{ patch: expect.objectContaining({ measurement_state: "insufficient_coverage" }), ids: ["a-review"] }]);
  });

  it("is idempotent per (action, head snapshot)", async () => {
    const db = client();
    expect(await recordMeasurements(db, { headSnapshot: snapshot({}), diff })).toEqual({ comparable: true, recorded: 2, skipped: 0 });
    expect(await recordMeasurements(db, { headSnapshot: snapshot({}), diff })).toEqual({ comparable: true, recorded: 0, skipped: 2 });
    expect(state.inserted).toHaveLength(2);
  });

  it("does nothing when the pair is not comparable or the base snapshot is gone", async () => {
    expect(await recordMeasurements(client(), { headSnapshot: snapshot({}), diff: { ...diff, comparable: false } })).toEqual({ comparable: false, recorded: 0, skipped: 0 });
    expect(await recordMeasurements(client(), { headSnapshot: snapshot({ comparableTo: null }), diff })).toEqual({ comparable: false, recorded: 0, skipped: 0 });
    state.snapshots = {};
    expect(await recordMeasurements(client(), { headSnapshot: snapshot({}), diff })).toEqual({ comparable: false, recorded: 0, skipped: 0 });
    expect(state.inserted).toEqual([]);
  });

  it("skips templates without a metric", async () => {
    state.actions = [{ ...review, id: "a-reconnect", template_key: "google-reconnect" }];
    expect(await recordMeasurements(client(), { headSnapshot: snapshot({}), diff })).toEqual({ comparable: true, recorded: 0, skipped: 0 });
  });
});


it("repairs action state after measurements persisted but state update failed", async () => {
  // The repair path only runs when there is a label to write, so this needs an
  // action that actually entered the loop.
  state.versions = [publish("2026-08-20T00:00:00Z")];
  state.updateError = true;
  await expect(recordMeasurements(client(), { headSnapshot: snapshot({}), diff })).rejects.toThrow("measurement state update failed");
  expect(state.measurements).toHaveLength(2);
  state.updateError = false;
  expect(await recordMeasurements(client(), { headSnapshot: snapshot({}), diff })).toEqual({ comparable: true, recorded: 0, skipped: 2 });
  expect(state.measurements).toHaveLength(2);
  expect(state.updates).toEqual([{ patch: expect.objectContaining({ measurement_state: "measured" }), ids: ["a-review"] }]);
});


it("records historical measurements without overwriting newer action measurement state", async () => {
  state.latestSnapshotId = "snap-newer";
  await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
  expect(state.measurements).toHaveLength(2);
  expect(state.updates).toEqual([]);
  await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
  expect(state.measurements).toHaveLength(2);
  expect(state.updates).toEqual([]);
});


describe("buildMeasurement attribution basis", () => {
  const base = snapshot({ id: "snap-base", observedAt: "2026-09-01T00:00:00Z", metrics: { "gbp.response_rate_pct": 20 } });
  const head = snapshot({ id: "snap-head", observedAt: "2026-09-10T00:00:00Z", metrics: { "gbp.response_rate_pct": 60 } });
  const pair = { action: review, base, head, intersectionModules: diff.intersection_modules };

  it("records owner_asserted and reaches Attributed without any export", () => {
    const row = buildMeasurement({ ...pair, basis: "owner_asserted" })!;
    expect(row.fact_type).toBe("Attributed");
    expect(row.attribution_basis).toBe("owner_asserted");
  });

  it("stays Observed with no basis at all", () => {
    const row = buildMeasurement({ ...pair, basis: null })!;
    expect(row.fact_type).toBe("Observed");
    expect(row.attribution_basis).toBeNull();
  });

  it("stays Unknown when a metric is missing, whatever the basis", () => {
    const thin = snapshot({ id: "snap-head", observedAt: "2026-09-10T00:00:00Z", metrics: {} });
    const row = buildMeasurement({ ...pair, head: thin, basis: "verified" })!;
    expect(row.fact_type).toBe("Unknown");
    expect(row.attribution_basis).toBeNull();
  });
});

describe("recordMeasurements attribution basis", () => {
  it("attributes and labels an owner-asserted action that was never exported", async () => {
    state.versions = [version(social)];
    state.applications = [application(social)];

    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });

    const row = state.inserted.find((r) => r.action_id === "a-social");
    expect(row).toMatchObject({ fact_type: "Attributed", attribution_basis: "owner_asserted" });
    expect(state.updates).toEqual([{ patch: expect.objectContaining({ measurement_state: "measured" }), ids: ["a-social"] }]);
  });

  it("lets a verified row outrank an export on the same action", async () => {
    state.versions = [version(review, { first_exported_at: "2026-08-20T00:00:00Z" })];
    state.applications = [application(review, { source: "verified" })];

    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });

    expect(state.inserted.find((r) => r.action_id === "a-review")).toMatchObject({ fact_type: "Attributed", attribution_basis: "verified" });
  });

  it("ignores an assertion made after the head scan started", async () => {
    state.versions = [version(social)];
    state.applications = [application(social, { asserted_at: "2026-09-01T09:30:00Z" })];

    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });

    expect(state.inserted.find((r) => r.action_id === "a-social")).toMatchObject({ fact_type: "Observed", attribution_basis: null });
    // Nothing entered the loop, so nothing is labelled.
    expect(state.updates).toEqual([]);
  });

  it("QA11: keeps an in-window export as a receipt only", async () => {
    state.versions = [version(review, { first_exported_at: "2026-08-20T00:00:00Z" })];

    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });

    expect(state.inserted.find((r) => r.action_id === "a-review")).toMatchObject({ fact_type: "Observed", attribution_basis: null });
    expect(state.updates).toEqual([]);
  });

  it("attributes and labels a reply published to Google before the head scan, never exported", async () => {
    state.versions = [publish("2026-08-20T00:00:00Z")];

    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });

    expect(state.inserted.find((r) => r.action_id === "a-review")).toMatchObject({ fact_type: "Attributed", attribution_basis: "verified" });
    expect(state.updates).toEqual([{ patch: expect.objectContaining({ measurement_state: "measured" }), ids: ["a-review"] }]);
  });

  it("a publish confirmed after the head scan started does not attribute the change", async () => {
    state.versions = [publish("2026-09-01T09:30:00Z")];

    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });

    expect(state.inserted.find((r) => r.action_id === "a-review")).toMatchObject({ fact_type: "Observed", attribution_basis: null });
    expect(state.updates).toEqual([]);
  });

  it.each(["2026-08-01T12:00:00Z", "2026-09-01T09:30:00Z"])("QA11: considers publication independently of the copy at %s", async (copyAt) => {
    state.versions = [publish("2026-08-20T00:00:00Z", copyAt)];
    state.applications = [application()];
    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
    expect(state.inserted.find((r) => r.action_id === "a-review")).toMatchObject({ fact_type: "Attributed", attribution_basis: "verified" });
  });

  it("does not rewrite a stored basis when a later replay sees a retraction", async () => {
    state.versions = [version(social)];
    state.applications = [application(social)];
    await recordMeasurements(client(), { headSnapshot: snapshot({}), diff });
    const stored = { ...state.inserted.find((r) => r.action_id === "a-social") };

    // The owner withdraws the claim; history must stand.
    state.applications = [{ ...state.applications[0], retracted_at: "2026-09-05T00:00:00Z" }];
    state.inserted = [];
    expect(await recordMeasurements(client(), { headSnapshot: snapshot({}), diff })).toEqual({ comparable: true, recorded: 0, skipped: 2 });
    expect(state.inserted).toEqual([]);
    expect(state.measurements.find((r) => r.action_id === "a-social")).toMatchObject({ attribution_basis: stored.attribution_basis, fact_type: "Attributed" });
  });
});
