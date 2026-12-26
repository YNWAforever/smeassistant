import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaimCompletionStore } from "@/lib/repositories/claims";

vi.mock("@/lib/workspace/entitlement", () => ({
  deliveryAllowanceForTier: (tier: string) => (tier === "paid" ? null : 3),
}));
vi.mock("@/lib/workspace/slug", () => ({
  slugify: (input: string) => input.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "workspace",
}));

import { claimPeriod, completeWorkspaceClaim, isValidTimezone } from "./claim";

/**
 * A minimal query-builder fake: every call is recorded as
 * `{ table, op, payload, filters }` and answered by the test's `respond`
 * function, so a test can both script reads and assert exactly which writes
 * happened (or that none did).
 */
interface Call {
  table: string;
  op: "select" | "insert" | "update" | "upsert";
  payload?: unknown;
  options?: unknown;
  filters: Array<[string, string, unknown]>;
}

type Responder = (call: Call) => { data?: unknown; error?: unknown } | undefined;

function fakeDb(respond: Responder) {
 const calls: Call[] = [];
 async function call(table:string,op:Call["op"],payload?:unknown,filters:Call["filters"]=[],options?:unknown) {
  const invocation={table,op,payload,filters,options}; calls.push(invocation);
  const result=respond(invocation)??{}; if(result.error) throw new Error(`${table === "audit_jobs" ? "job lookup" : table} failed`);
  return result.data??null;
 }
 const eq=(key:string,value:unknown):Call["filters"]=>[["eq",key,value]];
 const db={
  transaction: async (run: (writer: ClaimCompletionStore) => Promise<unknown>) => run(db),
  hasOtherLocation: async () => false,
  job: (slug:string)=>call("audit_jobs","select",undefined,eq("share_slug",slug)),
  membership: (user:string,ws:string)=>call("workspace_members","select",undefined,[["eq","workspace_id",ws],["eq","user_id",user],["not","accepted_at","is null"]]),
  workspace: (id:string)=>call("workspaces","select",undefined,eq("id",id)),
  workspaceSlug: async (base:string)=>`${base}-2`, locationSlug:async (_ws:string,base:string)=>base,
  updateWorkspace:(id:string,payload:unknown)=>call("workspaces","update",payload,eq("id",id)),
  primaryLocation:(ws:string)=>call("locations","select",undefined,[["eq","workspace_id",ws],["eq","is_primary",true]]),
  location:(ws:string,id:string)=>call("locations","select",undefined,[["eq","id",id],["eq","workspace_id",ws]]),
  updateLocation:(id:string,payload:unknown)=>call("locations","update",payload,eq("id",id)),
  insertLocation:(payload:unknown)=>call("locations","insert",payload),
  attachLocation:(job:string,id:string)=>call("audit_jobs","update",{location_id:id},eq("id",job)),
  ensureBrand:(ws:string)=>call("brand_profiles","upsert",{workspace_id:ws},[],{onConflict:"workspace_id",ignoreDuplicates:true}),
  ensureUsage:(payload:unknown)=>call("workspace_usage","upsert",payload,[],{onConflict:"workspace_id,period",ignoreDuplicates:true}),
  hasClaimEvent:async (job:string)=>Boolean((await call("audit_events","select",undefined,eq("entity_id",job)) as unknown[])?.length),
  auditEvent:(payload:unknown)=>call("audit_events","insert",payload),
 } as unknown as ClaimCompletionStore;
 return {calls,db};
}

const JOB = {
  id: "job-1",
  workspace_id: "ws-1",
  business_name: "Kam Man House",
  district: "Tin Hau",
  place_id: "ChIJ_kmh",
  ig_handle: null,
  website_url: null,
  input_snapshot: {
    version: 2,
    address: "12 Electric Road",
    instagramHandle: "@kammanhouse.hk",
    websiteUrl: "https://kammanhouse.example.invalid",
  },
  module_results: {},
  region: "hk",
  status: "done",
};

const WORKSPACE = { id: "ws-1", slug: null, tier: "lite", timezone: "Asia/Hong_Kong", market: "hk" };

const INPUT = {
  claimSlug: "abc123",
  workspaceName: "Kam Man House",
  primaryLocation: { name: "Tin Hau", address: null },
  market: "hk" as const,
  userId: "user-1",
  locale: "zh-HK",
};

function writes(calls: Call[]): Call[] {
  return calls.filter((call) => call.op !== "select");
}

interface FakeLocation {
  id: string;
  place_id: string | null;
  is_primary: boolean;
  district?: string | null;
  ig_handle?: string | null;
  website_url?: string | null;
}

/**
 * Scripted reads for the happy path; `state` lets a second call see the first
 * call's rows. It models the two facts the location resolution now depends on:
 * `attachLocation` writing `audit_jobs.location_id`, and an inserted location
 * carrying the `place_id` it was created with. Without those, "the same job,
 * claimed twice" and "a different shop" are indistinguishable -- which is the
 * confusion the fix exists to remove.
 */
function happyResponder(state: {
  location: FakeLocation | null;
  workspaceSlug: string | null;
  events: number;
  role?: string;
  job?: Record<string, unknown> | null;
  jobLocationId?: string | null;
  added?: FakeLocation[];
}): Responder {
  return (call) => {
    if (call.table === "audit_jobs" && call.op === "select")
      return { data: state.job === undefined ? { ...JOB, location_id: state.jobLocationId ?? null } : state.job };
    if (call.table === "workspace_members") return { data: state.role === "" ? null : { role: state.role ?? "owner", location_scope: null } };
    if (call.table === "workspaces" && call.op === "select") return { data: { ...WORKSPACE, slug: state.workspaceSlug } };
    if (call.table === "workspaces" && call.op === "update") {
      const slug = (call.payload as { slug?: string }).slug;
      if (slug) state.workspaceSlug = slug;
      return {};
    }
    if (call.table === "locations" && call.op === "select") {
      const byId = call.filters.find(([, key]) => key === "id")?.[2];
      if (byId === undefined) return { data: state.location };
      const rows = [...(state.location ? [state.location] : []), ...(state.added ?? [])];
      return { data: rows.find((row) => row.id === byId) ?? null };
    }
    if (call.table === "locations" && call.op === "insert") {
      const payload = call.payload as { place_id: string | null; is_primary: boolean };
      const row: FakeLocation = {
        id: payload.is_primary ? "loc-1" : `loc-${(state.added?.length ?? 0) + 2}`,
        place_id: payload.place_id,
        is_primary: payload.is_primary,
      };
      if (payload.is_primary) state.location = row;
      else (state.added ??= []).push(row);
      return { data: { id: row.id } };
    }
    if (call.table === "audit_jobs" && call.op === "update") {
      state.jobLocationId = (call.payload as { location_id: string }).location_id;
      return {};
    }
    if (call.table === "audit_events" && call.op === "select") return { data: state.events ? [{ id: 1 }] : [] };
    if (call.table === "audit_events" && call.op === "insert") {
      state.events += 1;
      return {};
    }
    return {};
  };
}

describe("completeWorkspaceClaim", () => {
  it("QA16 refuses the wrong workspace market before writing even when the submitted market matches the job", async () => {
    const read = happyResponder({ location: null, workspaceSlug: "existing", events: 0 });
    const { db, calls } = fakeDb(call => call.table === "workspaces" && call.op === "select"
      ? { data: { ...WORKSPACE, market: "tw" } } : read(call));
    expect((await completeWorkspaceClaim(db, INPUT)).kind).toBe("forbidden");
    expect(writes(calls)).toHaveLength(0);
  });

  it("QA16 refuses a stale listing rather than changing its identity", async () => {
    const { db, calls } = fakeDb(happyResponder({
      job: { ...JOB, location_id: "assigned" },
      location: { id: "assigned", place_id: "other", is_primary: true },
      workspaceSlug: "existing", events: 0,
    }));
    expect((await completeWorkspaceClaim(db, INPUT)).kind).toBe("forbidden");
    expect(writes(calls)).toHaveLength(0);
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns not_attached without any write when the job carries no workspace_id (guardrail 15)", async () => {
    const { db, calls } = fakeDb((call) => (call.table === "audit_jobs" ? { data: { ...JOB, workspace_id: null } } : {}));

    const result = await completeWorkspaceClaim(db, INPUT);

    expect(result).toEqual({ kind: "not_attached" });
    expect(writes(calls)).toEqual([]);
    // It never even looks at memberships: there is no workspace to be a member of.
    expect(calls.map((call) => call.table)).toEqual(["audit_jobs"]);
  });

  it("refuses a market that disagrees with the scan, without writing anything", async () => {
    // workspaces.market selects the Stripe price, and this route is idempotent,
    // so a trusted body field let an owner re-POST later and move a live HK
    // workspace to the cheaper TW price.
    const { db, calls } = fakeDb(happyResponder({ location: null, workspaceSlug: null, events: 0 }));

    expect(await completeWorkspaceClaim(db, { ...INPUT, market: "tw" })).toEqual({ kind: "market_mismatch", expected: "hk" });
    expect(writes(calls)).toEqual([]);
  });

  it("writes the scan's own market even when the body agrees", async () => {
    const { db, calls } = fakeDb(happyResponder({ location: null, workspaceSlug: null, events: 0 }));

    expect((await completeWorkspaceClaim(db, INPUT)).kind).toBe("completed");
    const update = calls.find((call) => call.table === "workspaces" && call.op === "update");
    expect(update?.payload).toMatchObject({ market: "hk" });
  });

  it("returns not_found without any write for an unknown slug", async () => {
    const { db, calls } = fakeDb(() => ({ data: null }));

    expect(await completeWorkspaceClaim(db, INPUT)).toEqual({ kind: "not_found" });
    expect(writes(calls)).toEqual([]);
  });

  it("returns forbidden without any write when the caller is only a viewer on the attached workspace", async () => {
    const { db, calls } = fakeDb(happyResponder({ location: null, workspaceSlug: null, events: 0, role: "viewer" }));

    expect(await completeWorkspaceClaim(db, INPUT)).toEqual({ kind: "forbidden" });
    expect(writes(calls)).toEqual([]);
    const membershipLookup = calls.find((call) => call.table === "workspace_members")!;
    expect(membershipLookup.filters).toEqual(
      expect.arrayContaining([
        ["eq", "workspace_id", "ws-1"],
        ["eq", "user_id", "user-1"],
        ["not", "accepted_at", "is null"],
      ]),
    );
  });

  it("returns forbidden for a manager and for a stranger", async () => {
    const manager = fakeDb(happyResponder({ location: null, workspaceSlug: null, events: 0, role: "manager" }));
    expect(await completeWorkspaceClaim(manager.db, INPUT)).toEqual({ kind: "forbidden" });
    expect(writes(manager.calls)).toEqual([]);

    const stranger = fakeDb(happyResponder({ location: null, workspaceSlug: null, events: 0, role: "" }));
    expect(await completeWorkspaceClaim(stranger.db, INPUT)).toEqual({ kind: "forbidden" });
    expect(writes(stranger.calls)).toEqual([]);
  });

  it("completes an owner's claim: workspace, primary location from the job, brand profile, usage row, job link and audit event", async () => {
    const state = { location: null, workspaceSlug: null, events: 0 };
    const { db, calls } = fakeDb(happyResponder(state));
    const buildSnapshot = vi.fn(async () => {});
    const deriveActions = vi.fn(async () => {});

    const result = await completeWorkspaceClaim(db, INPUT, {
      buildSnapshot,
      deriveActions,
      now: () => new Date("2026-09-03T18:30:00Z"),
    });

    expect(result).toEqual({ kind: "completed", workspaceId: "ws-1", workspaceSlug: "kam-man-house-2", locationId: "loc-1" });

    const workspaceUpdate = calls.find((call) => call.table === "workspaces" && call.op === "update")!;
    expect(workspaceUpdate.payload).toEqual({
      business_name: "Kam Man House",
      timezone: "Asia/Hong_Kong",
      market: "hk",
      slug: "kam-man-house-2",
    });

    const locationInsert = calls.find((call) => call.table === "locations" && call.op === "insert")!;
    expect(locationInsert.payload).toEqual({
      workspace_id: "ws-1",
      slug: "tin-hau",
      is_primary: true,
      name: "Tin Hau",
      address: "12 Electric Road",
      district: "Tin Hau",
      place_id: "ChIJ_kmh",
      ig_handle: "kammanhouse.hk",
      website_url: "https://kammanhouse.example.invalid",
    });

    const jobUpdate = calls.find((call) => call.table === "audit_jobs" && call.op === "update")!;
    expect(jobUpdate.payload).toEqual({ location_id: "loc-1" });
    expect(jobUpdate.filters).toEqual([["eq", "id", "job-1"]]);

    const brand = calls.find((call) => call.table === "brand_profiles")!;
    expect(brand.op).toBe("upsert");
    expect(brand.payload).toEqual({ workspace_id: "ws-1" });
    expect(brand.options).toEqual({ onConflict: "workspace_id", ignoreDuplicates: true });

    const usage = calls.find((call) => call.table === "workspace_usage")!;
    expect(usage.op).toBe("upsert");
    // 18:30 UTC on the 3rd is already the 4th in Hong Kong, still 2026-09.
    expect(usage.payload).toEqual({ workspace_id: "ws-1", period: "2026-09" });
    expect(usage.options).toEqual({ onConflict: "workspace_id,period", ignoreDuplicates: true });

    expect(buildSnapshot).toHaveBeenCalledWith("job-1", "ws-1", "loc-1");
    expect(deriveActions).toHaveBeenCalledWith("job-1", "ws-1", "loc-1");

    const event = calls.find((call) => call.table === "audit_events" && call.op === "insert")!;
    expect(event.payload).toEqual({
      workspace_id: "ws-1",
      location_id: "loc-1",
      actor_type: "user",
      actor_id: "user-1",
      event: "workspace.claimed",
      entity_type: "audit_job",
      entity_id: "job-1",
      payload: { locale: "zh-HK" },
    });
  });

  it("is idempotent: a second call updates the same location, mints no new slug and adds no second audit event", async () => {
    const state = { location: null as FakeLocation | null, workspaceSlug: null as string | null, events: 0 };
    const first = fakeDb(happyResponder(state));
    const firstResult = await completeWorkspaceClaim(first.db, INPUT);

    const second = fakeDb(happyResponder(state));
    const secondResult = await completeWorkspaceClaim(second.db, { ...INPUT, primaryLocation: { name: "Tin Hau", address: "New address" } });

    expect(secondResult).toEqual(firstResult);

    const workspaceUpdate = second.calls.find((call) => call.table === "workspaces" && call.op === "update")!;
    expect(workspaceUpdate.payload).not.toHaveProperty("slug");

    expect(second.calls.filter((call) => call.table === "locations" && call.op === "insert")).toEqual([]);
    const locationUpdate = second.calls.find((call) => call.table === "locations" && call.op === "update")!;
    expect(locationUpdate.filters).toEqual([["eq", "id", "loc-1"]]);
    expect(locationUpdate.payload).toEqual(expect.objectContaining({ name: "Tin Hau", address: "New address" }));

    expect(second.calls.filter((call) => call.table === "audit_events" && call.op === "insert")).toEqual([]);
    expect(state.events).toBe(1);
  });

  it("does not restore scan handle or website over a later owner edit", async () => {
    const state = {
      location: { id: "loc-1", place_id: "ChIJ_kmh", is_primary: true, district: "Edited", ig_handle: "owner.edited", website_url: "https://owner.example" } as FakeLocation,
      workspaceSlug: "kam-man-house",
      events: 1,
      jobLocationId: "loc-1",
    };
    const { db, calls } = fakeDb(happyResponder(state));
    await completeWorkspaceClaim(db, INPUT);
    const locationUpdate = calls.find((call) => call.table === "locations" && call.op === "update")!;
    expect(locationUpdate.payload).toEqual(expect.objectContaining({
      ig_handle: "owner.edited",
      website_url: "https://owner.example",
      district: "Edited",
    }));
  });

  /**
   * A merchant's second shop must not overwrite their first. The old code took
   * whatever primary location existed and rewrote its place_id, ig_handle,
   * website_url and district from the newly claimed job, so shop A's snapshots,
   * actions and measurements stayed attached to a row that now identified shop
   * B -- and "Rescan now" queued a paid scan of the wrong shop, with no
   * in-product way back.
   */
  it("adds a second location for a different listing instead of re-identifying the first", async () => {
    const state = {
      location: { id: "loc-1", place_id: "ChIJ_kmh", is_primary: true } as FakeLocation | null,
      workspaceSlug: "kam-man-house",
      events: 1,
      job: { ...JOB, id: "job-2", place_id: "ChIJ_second", business_name: "Kam Man House Central", location_id: null },
    };
    const { db, calls } = fakeDb(happyResponder(state));

    const result = await completeWorkspaceClaim(db, INPUT);

    expect(result).toMatchObject({ kind: "completed", locationId: "loc-2" });
    expect(calls.filter((call) => call.table === "locations" && call.op === "update")).toEqual([]);

    const insert = calls.find((call) => call.table === "locations" && call.op === "insert")!;
    expect(insert.payload).toEqual(
      expect.objectContaining({
        is_primary: false,
        place_id: "ChIJ_second",
        // Not "Tin Hau": onboarding resumes at step 4 for a second claim and
        // re-sends the FIRST shop's prefilled name, so the client's
        // `primaryLocation` is not an answer about this location at all.
        name: "Kam Man House Central",
      }),
    );
    expect(calls.find((call) => call.table === "audit_jobs" && call.op === "update")!.payload).toEqual({ location_id: "loc-2" });
  });

  it("refreshes the primary location when the same Google listing is scanned again", async () => {
    const state = {
      location: { id: "loc-1", place_id: "ChIJ_kmh", is_primary: true } as FakeLocation | null,
      workspaceSlug: "kam-man-house",
      events: 1,
      job: { ...JOB, id: "job-2", website_url: "https://moved.example", location_id: null },
    };
    const { db, calls } = fakeDb(happyResponder(state));

    expect(await completeWorkspaceClaim(db, INPUT)).toMatchObject({ locationId: "loc-1" });
    expect(calls.filter((call) => call.table === "locations" && call.op === "insert")).toEqual([]);
    expect(calls.find((call) => call.table === "locations" && call.op === "update")!.payload).toEqual(
      expect.objectContaining({ place_id: "ChIJ_kmh", website_url: "https://moved.example", name: "Tin Hau" }),
    );
  });

  /**
   * The trap in the obvious fix: manual-entry scans carry no place_id, so
   * matching on place_id alone would treat null as equal to null and re-point
   * one manual-entry shop at another -- the same defect wearing a comparison.
   */
  it("never treats two place_id-less scans as the same shop", async () => {
    const state = {
      location: { id: "loc-1", place_id: null, is_primary: true } as FakeLocation | null,
      workspaceSlug: "kam-man-house",
      events: 1,
      job: { ...JOB, id: "job-2", place_id: null, business_name: "Second Manual Shop", input_snapshot: {}, location_id: null },
    };
    const { db, calls } = fakeDb(happyResponder(state));

    expect(await completeWorkspaceClaim(db, INPUT)).toMatchObject({ locationId: "loc-2" });
    expect(calls.filter((call) => call.table === "locations" && call.op === "update")).toEqual([]);
    expect(calls.find((call) => call.table === "locations" && call.op === "insert")!.payload).toEqual(
      expect.objectContaining({ is_primary: false, place_id: null, name: "Second Manual Shop" }),
    );
  });

  it("re-claims an already attached second location without adding another", async () => {
    const state = {
      location: { id: "loc-1", place_id: "ChIJ_kmh", is_primary: true } as FakeLocation | null,
      added: [{ id: "loc-2", place_id: null, is_primary: false }],
      workspaceSlug: "kam-man-house",
      events: 1,
      job: { ...JOB, id: "job-2", place_id: null, business_name: "Second Manual Shop", input_snapshot: {}, location_id: "loc-2" },
    };
    const { db, calls } = fakeDb(happyResponder(state));

    expect(await completeWorkspaceClaim(db, INPUT)).toMatchObject({ locationId: "loc-2" });
    expect(calls.filter((call) => call.table === "locations" && call.op === "insert")).toEqual([]);
    const update = calls.find((call) => call.table === "locations" && call.op === "update")!;
    expect(update.filters).toEqual([["eq", "id", "loc-2"]]);
    // Still the job's own name, never the primary location's prefill.
    expect(update.payload).toEqual(expect.objectContaining({ name: "Second Manual Shop" }));
  });

  it("refuses a location_id that belongs to another workspace", async () => {
    const state = {
      location: { id: "loc-1", place_id: "ChIJ_kmh", is_primary: true } as FakeLocation | null,
      workspaceSlug: "kam-man-house",
      events: 1,
      job: { ...JOB, id: "job-2", place_id: "ChIJ_second", business_name: "Elsewhere", location_id: "loc-foreign" },
    };
    const { db, calls } = fakeDb(happyResponder(state));

    expect(await completeWorkspaceClaim(db, INPUT)).toEqual({ kind: "forbidden" });
    expect(writes(calls)).toHaveLength(0);
    const lookup = calls.find((call) => call.table === "locations" && call.op === "select" && call.filters.some(([, key]) => key === "id"))!;
    expect(lookup.filters).toEqual([["eq", "id", "loc-foreign"], ["eq", "workspace_id", "ws-1"]]);
    expect(calls.filter((call) => call.table === "locations" && call.op === "update")).toEqual([]);
  });

  it("prefers the audit_jobs columns over the snapshot and reads legacy snapshot spellings", async () => {
    const job = {
      ...JOB,
      ig_handle: "columnhandle",
      website_url: "https://column.example",
      district: null,
      input_snapshot: { ig: { handle: "@nested" }, website_url: "https://snake.example", district: "Wan Chai" },
    };
    const { db, calls } = fakeDb(happyResponder({ location: null, workspaceSlug: "kam-man-house", events: 1, job }));

    await completeWorkspaceClaim(db, INPUT);

    const locationInsert = calls.find((call) => call.table === "locations" && call.op === "insert")!;
    expect(locationInsert.payload).toEqual(
      expect.objectContaining({ ig_handle: "columnhandle", website_url: "https://column.example", district: "Wan Chai" }),
    );

    const nested = fakeDb(happyResponder({ location: null, workspaceSlug: "kam-man-house", events: 1, job: { ...job, ig_handle: null } }));
    await completeWorkspaceClaim(nested.db, INPUT);
    expect(nested.calls.find((call) => call.table === "locations" && call.op === "insert")!.payload).toEqual(
      expect.objectContaining({ ig_handle: "nested" }),
    );
  });

  it("uses a paid workspace's unlimited allowance and a valid requested timezone", async () => {
    const { db, calls } = fakeDb((call) => {
      if (call.table === "workspaces" && call.op === "select") return { data: { ...WORKSPACE, slug: "kmh", tier: "paid" } };
      return happyResponder({ location: null, workspaceSlug: "kmh", events: 1 })(call);
    });

    await completeWorkspaceClaim(db, { ...INPUT, timezone: "Asia/Taipei" }, { now: () => new Date("2026-08-31T20:00:00Z") });

    const usage = calls.find((call) => call.table === "workspace_usage")!;
    // 20:00 UTC on 31 Aug is 04:00 on 1 Sep in Taipei.
    expect(usage.payload).toEqual({ workspace_id: "ws-1", period: "2026-09" });
    const workspaceUpdate = calls.find((call) => call.table === "workspaces" && call.op === "update")!;
    expect(workspaceUpdate.payload).toEqual(expect.objectContaining({ timezone: "Asia/Taipei" }));
  });

  it("falls back to the workspace timezone when the requested one is invalid", async () => {
    const { db, calls } = fakeDb(happyResponder({ location: null, workspaceSlug: "kmh", events: 1 }));

    await completeWorkspaceClaim(db, { ...INPUT, timezone: "Mars/Olympus" });

    const workspaceUpdate = calls.find((call) => call.table === "workspaces" && call.op === "update")!;
    expect(workspaceUpdate.payload).toEqual(expect.objectContaining({ timezone: "Asia/Hong_Kong" }));
  });

  it("throws (for the route to map to 503) when a read fails, and writes nothing", async () => {
    const { db, calls } = fakeDb((call) => (call.table === "audit_jobs" ? { error: { message: "connection refused" } } : {}));

    await expect(completeWorkspaceClaim(db, INPUT)).rejects.toThrow("job lookup failed");
    expect(writes(calls)).toEqual([]);
  });
});

describe("claimPeriod / isValidTimezone", () => {
  it("formats the period in the given zone", () => {
    expect(claimPeriod("Asia/Hong_Kong", new Date("2026-01-31T17:00:00Z"))).toBe("2026-02");
    expect(claimPeriod("UTC", new Date("2026-01-31T17:00:00Z"))).toBe("2026-01");
  });

  it("accepts IANA zones and rejects garbage", () => {
    expect(isValidTimezone("Asia/Taipei")).toBe(true);
    expect(isValidTimezone("Mars/Olympus")).toBe(false);
    expect(isValidTimezone("")).toBe(false);
    expect(isValidTimezone(null)).toBe(false);
  });
});
