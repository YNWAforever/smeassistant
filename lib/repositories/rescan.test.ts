import { describe, expect, it, vi } from "vitest";
import type { PoolClient } from "pg";
import { currentScanConsentPolicyVersion } from "../scan/consent";
import { buildScanJobInsert } from "../scan/start-job";
import { locationInstagram, ScanInputConflict, type LocationInstagramRow } from "../workspace/location-instagram";
import { scanInputFromSnapshot } from "../workspace/rescan";
import { checkRescanAdmission, rescanRepository } from "./rescan";
import { snapshotRepository } from "./snapshots";
import { workspaceReadRepository } from "./workspace-read";

const empty: LocationInstagramRow = {
  location_handle: null, workspace_handle: null, is_primary: true,
  revision: null, recorded_handle: null, recorded_in_scope: null,
};
const confirmed = {
  ...empty, location_handle: "east.branch", workspace_handle: "east.branch",
  revision: 1, recorded_handle: "east.branch", recorded_in_scope: true,
};

describe("QA28 location handle resolution", () => {
  it("keeps the original location choice when the legacy claim never set a workspace default", () => {
    expect(locationInstagram({ ...empty, location_handle: "@East.Branch" })).toEqual({ state: "confirmed", handle: "east.branch", revision: 0 });
  });

  it("does not inherit a primary default for a second location with or without a clear", () => {
    const row = { ...empty, workspace_handle: "main", is_primary: false };
    expect(locationInstagram(row)).toEqual({ state: "never_supplied", handle: null, revision: 0 });
    expect(locationInstagram({ ...row, revision: 2, recorded_in_scope: true })).toEqual({ state: "cleared", handle: null, revision: 2 });
    expect(locationInstagram({ ...row, location_handle: "another" })).toEqual({ state: "confirmed", handle: "another", revision: 0 });
  });

  it.each([
    { ...empty, workspace_handle: "not.synced" },
    { ...empty, workspace_handle: "changed", location_handle: "prior" },
    { ...empty, location_handle: "not valid" },
    { ...confirmed, workspace_handle: null },
    { ...confirmed, workspace_handle: "stale" },
    { ...confirmed, recorded_handle: "stale" },
    { ...confirmed, recorded_handle: null },
    { ...confirmed, location_handle: null, workspace_handle: null },
    { ...confirmed, is_primary: false, recorded_in_scope: false },
    { ...confirmed, is_primary: false, recorded_handle: null },
  ])("withholds an invalid, unsynchronised or wrong-workspace input %#", row => {
    expect(locationInstagram(row)).toMatchObject({ state: "conflict", handle: null });
  });
});

const snapshot = {
  version: 2, market: "TW", locale: "en", businessName: "Fixture", industry: "fnb", district: "taipei",
  objective: "more_leads", placeId: "east", instagramHandle: "east.branch", instagramMatchProvenance: "manual_typed",
  instagramInputRevision: 1, instagramInputState: "confirmed",
};
const live = {
  ...confirmed, id: "live", parent_job_id: "parent", same_market: true, same_place: true, input_snapshot: snapshot,
  granted: true, policy_version: currentScanConsentPolicyVersion(), ig_handle: "east.branch",
};

describe("QA29 retry eligibility", () => {
  function findJob(row: unknown) {
    const query = vi.fn().mockResolvedValue({ rows: row ? [row] : [] });
    return rescanRepository({ query }).inFlightJob("workspace", "location");
  }

  it("accepts only the same active input and current consent", async () => {
    expect(await findJob(live)).toBe("live");
    expect(await findJob(null)).toBeNull();
    expect(await findJob({ ...empty, id: null })).toBeNull();
    await expect(findJob({ ...empty, workspace_handle: "mismatch", id: null })).rejects.toBeInstanceOf(ScanInputConflict);
  });

  it.each([
    { granted: false }, { granted: null }, { policy_version: "old" }, { same_place: false }, { same_market: false },
    { parent_job_id: null }, { revision: 3 }, { ig_handle: null }, { input_snapshot: null },
    { input_snapshot: { ...snapshot, instagramHandle: "other" } },
    { input_snapshot: { ...snapshot, instagramInputRevision: 0 } },
    { input_snapshot: { ...snapshot, instagramInputState: "cleared" } },
  ])("rejects a different input, scope, or revoked agreement %#", async overrides => {
    await expect(findJob({ ...live, ...overrides })).rejects.toBeInstanceOf(ScanInputConflict);
  });

  it("rechecks the locked revision before consulting a live job, including an ABA edit", async () => {
    const guard = {
      workspaceId: "workspace", locationId: "location", actorId: "actor",
      instagram: { state: "confirmed", revision: 1, handle: "east.branch" } as const,
    };
    const row = buildScanJobInsert(scanInputFromSnapshot(snapshot, "parent", guard.instagram), {
      workspaceId: "workspace", locationId: "location",
      instagramInput: { state: "confirmed", revision: 1, identityChanged: false },
    });
    const query = vi.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ tier: "paid", role: "owner", in_scope: true }] })
      .mockResolvedValueOnce({ rows: [{ in_scope: true }] })
      .mockResolvedValueOnce({ rows: [{
        ...confirmed, revision: 3, id: "parent", input_snapshot: snapshot, market: "tw", location_place_id: "east", place_id: "east",
      }] });
    await expect(checkRescanAdmission({ query } as unknown as PoolClient, guard, row)).rejects.toBeInstanceOf(ScanInputConflict);
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[0][0]).toContain("FOR SHARE");
    expect(query.mock.calls[1][0]).toContain("FOR SHARE");
  });
});

describe("QA28 account identity in stored comparison reads", () => {
  const diff = {
    id: "pair", base_job_id: "parent", head_job_id: "child", comparable: true,
    instagram_changed: true, intersection_modules: ["ig", "gbp", "trust"],
    composite_base: 65, composite_head: 75, composite_delta: 10,
    resolved_findings: ["ig.profile_clarity", "gbp.rating_low"], regressed_findings: ["trust.social_proof"],
    decayed_findings: ["ig.content_consistency", "gbp.review_freshness"],
  };

  it("withholds cross-account Instagram and composite changes both in Results and at measurement time", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [diff] });
    const results = await workspaceReadRepository({ query }).diff("pair", "workspace", "child");
    const measurement = await snapshotRepository({ query }).diff("child");
    for (const projection of [results, measurement]) {
      expect(projection?.intersection_modules).toEqual(["gbp"]);
      expect(projection).toMatchObject({
        comparable: true, composite_delta: null, composite_base: null, composite_head: null,
        composite_withheld_reason: "INSTAGRAM_IDENTITY_CHANGED", resolved_findings: ["gbp.rating_low"],
        regressed_findings: [], decayed_findings: ["gbp.review_freshness"],
      });
    }
    expect(diff.intersection_modules).toEqual(["ig", "gbp", "trust"]);
  });

  it("refuses an Instagram-only pair but retains a valid same-account result", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ ...diff, intersection_modules: ["ig"] }] })
      .mockResolvedValueOnce({ rows: [{ ...diff, instagram_changed: false }] });
    const repo = snapshotRepository({ query });
    expect(await repo.diff("child")).toMatchObject({ comparable: false, incomparable_reason: "INSTAGRAM_IDENTITY_CHANGED", composite_delta: null });
    expect(await repo.diff("child")).toMatchObject({ comparable: true, composite_delta: 10, intersection_modules: ["ig", "gbp", "trust"] });
  });
});
