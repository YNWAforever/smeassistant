import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { claimDestination, type ClaimMembership } from "./claim-destination";
import type { ClaimJob } from "@/lib/repositories/claims";

const JOB: ClaimJob = {
  id: "job-1", workspace_id: null, location_id: null, share_slug: "report_a", business_name: "Fixture",
  industry: null, district: "Central", region: "hk", place_id: "place-a", ig_handle: null,
  website_url: null, input_snapshot: { address: "Fixture Road" }, module_results: null, status: "done",
};
const OWNED: ClaimMembership = {
  id: "membership-1", workspace_id: "ws-1", accepted_at: "now", role: "owner", location_scope: null,
  market: "hk", tier: "paid", business_name: "Fixture", is_demo: false, is_internal: false,
  locations: [{ id: "loc-1", name: "Central", place_id: "place-a", is_primary: true }],
  connection: { id: "conn-1", account_ref: "locations/aaa" },
};

describe("claimDestination", () => {
  it("selects an explicit new workspace only for a verified finished listing on an empty account", () => {
    const target = claimDestination(JOB, "user-1", []);
    expect(target).toMatchObject({ workspaceId: null, locationId: null, accountRef: null });
    expect(target?.selection.destination).toMatch(/^new\.[\w-]{43}$/);
  });

  it("selects the unique matching single-location branch among two owned shops", () => {
    const other = {
      ...OWNED, id: "membership-2", workspace_id: "ws-2",
      locations: [{ ...OWNED.locations[0], id: "loc-2", place_id: "place-b" }],
    };
    expect(claimDestination(JOB, "user-1", [other, OWNED])).toMatchObject({
      workspaceId: "ws-1", locationId: "loc-1", accountRef: "locations/aaa", name: "Fixture · Central",
    });
  });

  const refused: Array<{ label: string; job: ClaimJob; user: string; memberships: ClaimMembership[] }> = [
    { label: "manual listing", job: { ...JOB, place_id: null }, user: "user-1", memberships: [] },
    { label: "unfinished listing", job: { ...JOB, status: "queued" }, user: "user-1", memberships: [] },
    { label: "attached listing", job: { ...JOB, workspace_id: "ws-1" }, user: "user-1", memberships: [] },
    { label: "unknown market", job: { ...JOB, region: "sg" }, user: "user-1", memberships: [] },
    { label: "missing account", job: JOB, user: "", memberships: [] },
    { label: "cross-market owner", job: { ...JOB, region: "tw" }, user: "user-1", memberships: [OWNED] },
    { label: "wrong branch", job: JOB, user: "user-1", memberships: [{ ...OWNED, locations: [{ ...OWNED.locations[0], place_id: "other" }] }] },
    { label: "ambiguous owners", job: JOB, user: "user-1", memberships: [OWNED, { ...OWNED, workspace_id: "ws-2" }] },
    { label: "revoked owner", job: JOB, user: "user-1", memberships: [{ ...OWNED, role: "viewer" }] },
    { label: "unaccepted owner", job: JOB, user: "user-1", memberships: [{ ...OWNED, accepted_at: null }] },
    { label: "scoped owner", job: JOB, user: "user-1", memberships: [{ ...OWNED, location_scope: [] }] },
    { label: "multiple branches", job: JOB, user: "user-1", memberships: [{ ...OWNED, locations: [...OWNED.locations, { ...OWNED.locations[0], id: "loc-2", place_id: "place-b" }] }] },
    { label: "non-primary branch", job: JOB, user: "user-1", memberships: [{ ...OWNED, locations: [{ ...OWNED.locations[0], is_primary: false }] }] },
    { label: "profile without an account reference", job: JOB, user: "user-1", memberships: [{ ...OWNED, connection: { id: "conn-1", account_ref: null } }] },
    { label: "demo workspace", job: JOB, user: "user-1", memberships: [{ ...OWNED, is_demo: true }] },
    { label: "manager membership", job: JOB, user: "user-1", memberships: [{ ...OWNED, role: "manager" }] },
  ];
  it.each(refused)("routes $label to assisted setup without a destination", ({ job, user, memberships }) => {
    expect(claimDestination(job, user, memberships)).toBeNull();
  });

  it("invalidates the signed selection after membership, branch or connection changes", () => {
    const initial = claimDestination(JOB, "user-1", [OWNED])!.selection;
    for (const changed of [
      { ...OWNED, id: "membership-new" },
      { ...OWNED, locations: [{ ...OWNED.locations[0], name: "Renamed" }] },
      { ...OWNED, connection: null },
      { ...OWNED, tier: "lite" as const },
    ]) {
      expect(claimDestination(JOB, "user-1", [changed])?.selection).not.toEqual(initial);
    }
    expect(claimDestination({ ...JOB, input_snapshot: { address: "Other Road" } }, "user-1", [OWNED])?.selection)
      .not.toEqual(initial);
  });
});
