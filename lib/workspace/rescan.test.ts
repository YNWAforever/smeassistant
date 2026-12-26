import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RescanRepository } from "@/lib/repositories/rescan";
import type { ScanConsentRecord } from "@/lib/scan/consent";

// The route parses and version-checks this before calling enqueueRescan. The
// module no longer synthesises one, so every caller has to supply it -- which
// is the point of the fix: a consent record can only exist if something
// actually collected a consent.
const CONSENT: ScanConsentRecord = { consentType: "public_evidence", granted: true, policyVersion: "2026-07-28", locale: "en" };
vi.mock("@/lib/workspace/audit", () => ({ recordNeonEvent: vi.fn(async (input) => { state.inserted.audit_events.push({ workspace_id: input.workspaceId, location_id: input.locationId, actor_type: input.actorType, actor_id: input.actorId, event: input.event, entity_id: input.entityId, payload: { locale: input.locale ?? null, ...input.payload } }); }) }));
vi.mock("@/lib/repositories/jobs", () => ({ jobsRepository: { insert: vi.fn(async (row, consent, started) => { if(state.jobInsertError) throw state.jobInsertError; const saved={id: `job-${state.inserted.audit_jobs.length+1}`, ...row}; state.inserted.audit_jobs.push(saved); state.inserted.consent_records.push({ job_id: saved.id, ...consent }); state.inserted.scan_events.push({ job_id: saved.id, ...started }); return {id:saved.id}; }) } }));
import { LEGAL_POLICY_VERSION } from "@/lib/legal/policy";
import { ScanBudgetRefusal } from "@/lib/budgets/scan";
import { jobsRepository } from "@/lib/repositories/jobs";
import { enqueueRescan, ensureMonthlySchedule, scanInputFromSnapshot } from "./rescan";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  jobs: [] as Row[],
  jobInsertError: null as { message: string } | null,
  schedules: [] as Row[],
  scheduleInsertError: null as { code?: string } | null,
  inserted: { audit_jobs: [] as Row[], scan_schedules: [] as Row[], audit_events: [] as Row[], consent_records: [] as Row[], scan_events: [] as Row[] } as Record<string, Row[]>,
}));

function client(): RescanRepository {
 return {
  tier: async () => "paid",
  latestFinishedJob: async (ws, loc) => state.jobs.find(j => j.workspace_id===ws && j.location_id===loc) as never ?? null,
  scheduleExists: async place => state.schedules.some(s => s.place_id===place),
  insertSchedule: async row => { if(state.scheduleInsertError) throw state.scheduleInsertError; state.inserted.scan_schedules.push({...row}); state.schedules.push({...row}); },
  inFlightJob: async () => null,
 };
}

const SNAPSHOT = {
  version: 2,
  locale: "zh-HK",
  market: "HK",
  businessName: "Kam Man House",
  provider: "serpapi",
  manualEntry: false,
  placeId: "place-1",
  dataId: null,
  dataCid: null,
  placeMatchConfidence: "high",
  continueWithoutPlace: false,
  alternateNames: ["錦汶館"],
  address: "1 Yik Yam Street",
  mapsUrl: "",
  facebookUrl: "",
  websiteUrl: "https://kamman.example",
  instagramHandle: "kammanhouse",
  instagramMatchProvenance: "picker_confirmed",
  industry: "fnb",
  district: "happy-valley",
  objective: "more_leads",
};

const sourceJob = {
  id: "job-src",
  status: "done",
  place_id: "place-1",
  created_at: "2026-08-15T10:00:00.000Z",
  input_snapshot: SNAPSHOT,
  workspace_id: "ws-1",
  location_id: "loc-1",
  location_place_id: "place-1",
  market: "hk",
  instagram: { state: "confirmed", handle: "kammanhouse", revision: 0 } as const,
};

beforeEach(() => {
  state.jobs = [{ ...sourceJob }];
  state.jobInsertError = null;
  state.schedules = [];
  state.scheduleInsertError = null;
  state.inserted = { audit_jobs: [], scan_schedules: [], audit_events: [], consent_records: [], scan_events: [] };
});

describe("scanInputFromSnapshot", () => {
  it("rebuilds the funnel input from a v2 snapshot with the parent job attached", () => {
    const input = scanInputFromSnapshot(SNAPSHOT, "job-src", sourceJob.instagram);
    expect(input).toMatchObject({
      businessName: "Kam Man House",
      instagramHandle: "kammanhouse",
      instagramMatchProvenance: "picker_confirmed",
      websiteUrl: "https://kamman.example",
      market: "HK",
      locale: "zh-HK",
      objective: "more_leads",
      placeId: "place-1",
      placeMatchConfidence: "high",
      provider: "serpapi",
      manualEntry: false,
      alternateNames: ["錦汶館"],
      parentJobId: "job-src",
      userRole: null,
    });
  });

  it("treats a snapshot without a provider identity as manual entry", () => {
    const input = scanInputFromSnapshot({ ...SNAPSHOT, placeId: null, placeMatchConfidence: null, provider: null, manualEntry: true, continueWithoutPlace: true }, "job-src", sourceJob.instagram);
    expect(input).toMatchObject({ placeId: null, provider: null, manualEntry: true, placeMatchConfidence: null });
  });

  it("refuses a v1 envelope, which carries no confirmed identity", () => {
    expect(() => scanInputFromSnapshot({ version: 1, businessName: "x" }, "job-src", sourceJob.instagram)).toThrow(/v2/);
    expect(() => scanInputFromSnapshot(null, "job-src", sourceJob.instagram)).toThrow(/v2/);
  });
});

describe("enqueueRescan", () => {
  const admission = { workspaceId: "ws-1", locationId: "loc-1", actorId: "user-1", anonymousSessionId: "session-1", consent: CONSENT };

  it("QA28 admits the branch correction and revision, not the parent picker choice", async () => {
    const instagram = { state: "confirmed", handle: "corrected.branch", revision: 3 };
    state.jobs = [{ ...sourceJob, instagram }];
    expect(await enqueueRescan(client(), admission)).toMatchObject({ ok: true });
    expect(state.inserted.audit_jobs[0]?.ig_handle === instagram.handle).toBe(true);
    expect(state.inserted.audit_jobs[0]?.input_snapshot).toMatchObject({
      instagramHandle: instagram.handle, instagramMatchProvenance: "manual_typed",
      instagramInputRevision: 3, instagramInputState: "confirmed", instagramIdentityChanged: true,
    });
    expect(jobsRepository.insert).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(),
      expect.objectContaining({ workspaceId: "ws-1", locationId: "loc-1", actorId: "user-1", instagram }));
    expect(SNAPSHOT.instagramHandle).toBe("kammanhouse");
    expect(SNAPSHOT.instagramMatchProvenance).toBe("picker_confirmed");
  });

  it.each([["cleared", 4], ["never_supplied", 0]] as const)("QA28 keeps %s distinct and never restores a handle from history", async (inputState, revision) => {
    state.jobs = [{ ...sourceJob, instagram: { state: inputState, handle: null, revision } }];
    expect(await enqueueRescan(client(), admission)).toMatchObject({ ok: true });
    expect(state.inserted.audit_jobs[0]?.ig_handle === null).toBe(true);
    expect(state.inserted.audit_jobs[0]?.input_snapshot).toMatchObject({
      instagramHandle: "", instagramMatchProvenance: null, instagramInputRevision: revision,
      instagramInputState: inputState, instagramIdentityChanged: true,
    });
  });

  it("QA28 refuses an unsynchronised branch before a job, consent or audit write", async () => {
    state.jobs = [{ ...sourceJob, instagram: { state: "conflict", handle: null, revision: 3 } }];
    const result = await enqueueRescan(client(), admission);
    expect(result.ok).toBe(false);
    expect(result).toEqual({ ok: false, reason: "scan_input_conflict" });
    expect(state.inserted.audit_jobs).toHaveLength(0);
    expect(state.inserted.consent_records).toHaveLength(0);
    expect(state.inserted.audit_events).toHaveLength(0);
  });

  it("inserts a queued job attributed to the workspace and location with parent_job_id = the last finished job", async () => {
    const result = await enqueueRescan(client(), { workspaceId: "ws-1", locationId: "loc-1", actorId: "user-1", anonymousSessionId: "session-1", locale: "en", consent: CONSENT });
    expect(result).toMatchObject({ ok: true, jobId: "job-1" });
    const inserted = state.inserted.audit_jobs[0]!;
    expect(inserted).toMatchObject({
      status: "queued",
      parent_job_id: "job-src",
      workspace_id: "ws-1",
      location_id: "loc-1",
      place_id: "place-1",
      business_name: "Kam Man House",
      ig_handle: "kammanhouse",
      region: "hk",
      business_objective: "more_leads",
    });
    expect(typeof inserted.share_slug).toBe("string");
    expect((inserted.input_snapshot as Row).version).toBe(2);
    expect(state.inserted.audit_events[0]).toMatchObject({
      workspace_id: "ws-1",
      location_id: "loc-1",
      actor_type: "user",
      actor_id: "user-1",
      event: "scan.queued",
      entity_id: "job-1",
      payload: { locale: "en", parent_job_id: "job-src", trigger: "rescan" },
    });
    // A rescan is the second writer of audit_jobs and must not become a consent
    // hole: it records a fresh row stamped with the currently published version,
    // and the owner sees the consenting act in their Activity feed.
    expect(state.inserted.consent_records).toEqual([
      { job_id: "job-1", consent_type: "public_evidence", granted: true, policy_version: LEGAL_POLICY_VERSION, locale: "en" },
    ]);
    // The event's market and locale come from the SOURCE JOB's snapshot
    // (SNAPSHOT: market "HK", locale "zh-HK"), not from the request's "en",
    // which only labels the consent and the audit row.
    expect(state.inserted.scan_events).toEqual([
      { job_id: "job-1", anonymousSessionId: "session-1", event: { name: "scan_started", properties: { market: "HK", locale: "zh-HK" } } },
    ]);
    expect(state.inserted.audit_events[1]).toMatchObject({
      event: "consent.public_evidence",
      entity_id: "job-1",
      payload: { locale: "en", policy_version: LEGAL_POLICY_VERSION, trigger: "rescan" },
    });
  });

  it("404s (no_finished_job) when the location has never finished a scan", async () => {
    state.jobs = [];
    expect(await enqueueRescan(client(), { workspaceId: "ws-1", locationId: "loc-1", actorId: "user-1", anonymousSessionId: "session-1", consent: CONSENT })).toEqual({ ok: false, reason: "no_finished_job" });
    expect(state.inserted.audit_jobs).toEqual([]);
  });

  it("never reads across workspaces: a job on another workspace's location is invisible", async () => {
    state.jobs = [{ ...sourceJob, workspace_id: "ws-2" }];
    expect(await enqueueRescan(client(), { workspaceId: "ws-1", locationId: "loc-1", actorId: "user-1", anonymousSessionId: "session-1", consent: CONSENT })).toEqual({ ok: false, reason: "no_finished_job" });
  });

  it("refuses a v1 snapshot rather than re-scanning an unconfirmed identity", async () => {
    state.jobs = [{ ...sourceJob, input_snapshot: { version: 1 } }];
    expect(await enqueueRescan(client(), { workspaceId: "ws-1", locationId: "loc-1", actorId: "user-1", anonymousSessionId: "session-1", consent: CONSENT })).toEqual({ ok: false, reason: "snapshot_not_v2" });
  });

  it("reports an insert failure without an audit event", async () => {
    state.jobInsertError = { message: "boom" };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await enqueueRescan(client(), { workspaceId: "ws-1", locationId: "loc-1", actorId: "user-1", anonymousSessionId: "session-1", consent: CONSENT })).toEqual({ ok: false, reason: "insert_failed" });
    expect(state.inserted.audit_events).toEqual([]);
    spy.mockRestore();
  });

  it.each([
    ["scan_global", "at_capacity"],
    ["scan_workspace", "workspace_scan_budget_reached"],
    ["scan_paused", "paused"],
  ] as const)("reports a %s budget refusal as %s, with no audit event and no failure log", async (scope, reason) => {
    state.jobInsertError = new ScanBudgetRefusal(scope);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await enqueueRescan(client(), { workspaceId: "ws-1", locationId: "loc-1", actorId: "user-1", anonymousSessionId: "session-1", consent: CONSENT })).toEqual({ ok: false, reason });
    expect(state.inserted.audit_events).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("ensureMonthlySchedule", () => {
  const input = { job: sourceJob, workspaceId: "ws-1", actorId: "user-1", nowIso: "2026-09-04T09:00:00.000Z" };

  it("inserts the schedule once, keyed on the snapshot placeId, created by the acting owner", async () => {
    const db = client();
    expect(await ensureMonthlySchedule(db, input)).toEqual({ created: true });
    expect(state.inserted.scan_schedules).toHaveLength(1);
    expect(state.inserted.scan_schedules[0]).toMatchObject({
      place_id: "place-1",
      cadence: "monthly",
      anniversary_day: 15,
      last_job_id: "job-src",
      next_run_at: "2026-09-15T00:00:00.000Z",
      created_by: "user-1",
      workspace_id: "ws-1",
    });
    expect(await ensureMonthlySchedule(db, input)).toEqual({ created: false, reason: "exists" });
    expect(state.inserted.scan_schedules).toHaveLength(1);
  });

  it("treats a unique-violation race as already existing", async () => {
    state.scheduleInsertError = { code: "23505" };
    expect(await ensureMonthlySchedule(client(), input)).toEqual({ created: false, reason: "exists" });
  });

  it("returns the builder's refusal for a manual-entry job", async () => {
    const job = { ...sourceJob, place_id: null, input_snapshot: { ...SNAPSHOT, placeId: null } };
    expect(await ensureMonthlySchedule(client(), { ...input, job })).toEqual({ created: false, reason: "no_place_id" });
    expect(state.inserted.scan_schedules).toEqual([]);
  });
});
