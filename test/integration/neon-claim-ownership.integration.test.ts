import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

const mocks = vi.hoisted(() => ({
  pool: undefined as Pool | undefined,
  user: null as { id: string; email: string; verified: true } | null,
  managed: [] as { placeId: string; locationName: string }[],
  exchangeCode: vi.fn(),
}));
vi.mock("../../lib/db/client", () => ({
  getPool: () => {
    if (!mocks.pool) throw new Error("default_database_forbidden");
    return mocks.pool;
  },
}));
vi.mock("../../lib/auth", () => ({ getUser: async () => mocks.user }));
vi.mock("../../lib/oauth/google-business-profile", () => ({
  listManagedPlaceIds: async () => mocks.managed,
}));
vi.mock("../../lib/oauth/google-connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../lib/oauth/google-connection")>();
  return { ...actual, exchangeCode: (...args: unknown[]) => mocks.exchangeCode(...args) };
});

import { GET as finishGoogleClaim } from "../../app/api/oauth/google/claim/callback/route";
import { GET as startGoogleClaim } from "../../app/api/oauth/google/claim/start/route";
import { signClaimState, verifyClaimState } from "../../lib/oauth/google-connection";
import { claimCompletionStore, claimsRepository } from "../../lib/repositories/claims";
import { claimDestination } from "../../lib/workspace/claim-destination";
import { completeWorkspaceClaim } from "../../lib/workspace/claim";

const ACCOUNT_REF = "locations/fixture-branch";
const GBP_SCOPE = "https://www.googleapis.com/auth/business.manage";
const REJECTABLE_TABLES = ["audit_jobs", "oauth_connections", "workspace_claim_events", "audit_events"] as const;
type RejectableTable = (typeof REJECTABLE_TABLES)[number];

interface SeedJob {
  id: string;
  slug: string;
  placeId: string | null;
  region: "hk" | "tw";
  businessName: string;
}

interface SeedWorkspace {
  workspaceId: string;
  locationId: string;
  connectionId: string | null;
}

type Counts = {
  workspaces: number;
  jobs: number;
  attached_jobs: number;
  locations: number;
  members: number;
  connections: number;
  active_connections: number;
  target_connections: number;
  target_active_connections: number;
  audit_events: number;
  claimed_audits: number;
  claim_events: number;
};

describe.runIf(process.env.NEON_INTEGRATION === "1")("Claim ownership destinations and rollback", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;
  let actor: { id: string; email: string; verified: true };
  let fixtureEmail: string;

  async function clearRejections() {
    if (!owner) return;
    for (const table of REJECTABLE_TABLES) {
      await owner.query(`DROP TRIGGER IF EXISTS fixture_reject_${table} ON ${table}`);
    }
    await owner.query("DROP FUNCTION IF EXISTS fixture_claim_skip_write() CASCADE");
    await owner.query("DROP FUNCTION IF EXISTS fixture_claim_raise_write() CASCADE");
  }

  async function rejectTable(table: RejectableTable, mode: "skip" | "raise") {
    const fn = mode === "skip" ? "fixture_claim_skip_write" : "fixture_claim_raise_write";
    if (mode === "skip") {
      await owner.query(`CREATE OR REPLACE FUNCTION fixture_claim_skip_write() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`);
    } else {
      await owner.query(`CREATE OR REPLACE FUNCTION fixture_claim_raise_write() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture_claim_write_failed'; RETURN NEW; END $$`);
    }
    await owner.query(`CREATE TRIGGER fixture_reject_${table} BEFORE INSERT OR UPDATE ON ${table}
      FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  }

  async function seedJob(options: {
    placeId?: string | null;
    region?: "hk" | "tw";
    status?: string;
    businessName?: string;
  } = {}): Promise<SeedJob> {
    const placeId = options.placeId === undefined ? `ChIJ_fixture_${randomUUID()}` : options.placeId;
    const slug = `claim-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const region = options.region ?? "hk";
    const businessName = options.businessName ?? "Fixture branch";
    const result = await owner.query<{ id: string }>(
      `INSERT INTO audit_jobs(business_name,share_slug,region,status,place_id,input_snapshot)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [businessName, slug, region, options.status ?? "done", placeId, JSON.stringify({ address: "Fixture Road" })],
    );
    return { id: result.rows[0].id, slug, placeId, region, businessName };
  }

  async function seedWorkspace(options: {
    placeId: string | null;
    market?: "hk" | "tw";
    tier?: "lite" | "paid";
    businessName?: string;
    connectionAccountRef?: string | null;
  }): Promise<SeedWorkspace> {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const workspace = await owner.query<{ id: string }>(
      `INSERT INTO workspaces(business_name,market,slug,tier,timezone)
       VALUES($1,$2,$3,$4,$5) RETURNING id`,
      [options.businessName ?? "Fixture workspace", options.market ?? "hk", `fixture-${suffix}`, options.tier ?? "paid", "Asia/Hong_Kong"],
    );
    const location = await owner.query<{ id: string }>(
      `INSERT INTO locations(workspace_id,slug,name,place_id,is_primary)
       VALUES($1,$2,$3,$4,true) RETURNING id`,
      [workspace.rows[0].id, `branch-${suffix}`, "Fixture branch", options.placeId],
    );
    await owner.query(
      "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,$3,'owner',now())",
      [workspace.rows[0].id, actor.id, fixtureEmail],
    );
    let connectionId: string | null = null;
    if (options.connectionAccountRef) {
      const connection = await owner.query<{ id: string }>(
        `INSERT INTO oauth_connections(workspace_id,provider,account_ref,access_token_encrypted,refresh_token_encrypted,scopes,status)
         VALUES($1,'google_gbp',$2,$3,$4,ARRAY[$5],'active') RETURNING id`,
        [workspace.rows[0].id, options.connectionAccountRef, randomUUID(), randomUUID(), GBP_SCOPE],
      );
      connectionId = connection.rows[0].id;
    }
    return { workspaceId: workspace.rows[0].id, locationId: location.rows[0].id, connectionId };
  }

  async function counts(jobId: string, workspaceId: string | null = null): Promise<Counts> {
    return (await owner.query<Counts>(
      `SELECT
        (SELECT count(*)::int FROM workspaces) AS workspaces,
        (SELECT count(*)::int FROM audit_jobs) AS jobs,
        (SELECT count(*)::int FROM audit_jobs WHERE workspace_id IS NOT NULL) AS attached_jobs,
        (SELECT count(*)::int FROM locations) AS locations,
        (SELECT count(*)::int FROM workspace_members WHERE role='owner' AND accepted_at IS NOT NULL) AS members,
        (SELECT count(*)::int FROM oauth_connections) AS connections,
        (SELECT count(*)::int FROM oauth_connections WHERE status='active') AS active_connections,
        (SELECT count(*)::int FROM oauth_connections WHERE workspace_id=$2::uuid) AS target_connections,
        (SELECT count(*)::int FROM oauth_connections WHERE workspace_id=$2::uuid AND status='active') AS target_active_connections,
        (SELECT count(*)::int FROM audit_events) AS audit_events,
        (SELECT count(*)::int FROM audit_events WHERE event='workspace.claimed' AND entity_id=$1::uuid) AS claimed_audits,
        (SELECT count(*)::int FROM workspace_claim_events WHERE job_id=$1::uuid) AS claim_events`,
      [jobId, workspaceId],
    )).rows[0];
  }

  async function jobState(jobId: string) {
    return (await owner.query<{ workspace_id: string | null; location_id: string | null }>(
      "SELECT workspace_id,location_id FROM audit_jobs WHERE id=$1", [jobId],
    )).rows[0];
  }

  async function startState(job: SeedJob): Promise<{ state: string; selection: { market: "hk" | "tw"; destination: string } }> {
    const stored = await claimsRepository.jobBySlug(job.slug);
    expect(stored?.id).toBe(job.id);
    const target = claimDestination(stored!, actor.id, await claimsRepository.claimMemberships(actor.id));
    expect(target).not.toBeNull();
    const response = await startGoogleClaim(new Request(
      `https://fixture.invalid/api/oauth/google/claim/start?slug=${job.slug}&locale=en&destination=${encodeURIComponent(target!.selection.destination)}`,
    ));
    expect(response.status).toBe(307);
    const consent = new URL(response.headers.get("location")!);
    expect(consent.origin).toBe("https://accounts.google.com");
    const state = consent.searchParams.get("state");
    expect(state).toBeTruthy();
    return { state: state!, selection: target!.selection };
  }

  async function finish(state: string, code = randomUUID()) {
    return finishGoogleClaim(new Request(
      `https://fixture.invalid/api/oauth/google/claim/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    ));
  }

  function redirect(response: Response): URL {
    expect(response.status).toBe(307);
    return new URL(response.headers.get("location")!);
  }

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await applyMigrations(owner);
    runtime = new Pool({ connectionString: fixture.databaseUrl, options: "-c role=sme_app_runtime", max: 10 });
    mocks.pool = runtime;
  });

  afterAll(async () => {
    await clearRejections();
    mocks.pool = undefined;
    await Promise.all([owner?.end(), runtime?.end()]);
    fixture?.stop();
  });

  beforeEach(async () => {
    mocks.exchangeCode.mockReset();
    mocks.exchangeCode.mockResolvedValue({
      accessToken: `fixture-access-${randomUUID()}`,
      refreshToken: `fixture-refresh-${randomUUID()}`,
      expiresAt: null,
      scopes: [GBP_SCOPE],
    });
    mocks.managed = [];
    vi.stubEnv("OAUTH_TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", `fixture-client-${randomUUID()}`);
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", randomBytes(16).toString("base64url"));
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "https://fixture.invalid/api/oauth/google/callback");
    vi.stubEnv("GOOGLE_OAUTH_CLAIM_REDIRECT_URI", "https://fixture.invalid/api/oauth/google/claim/callback");
    vi.stubEnv("WORKSPACE_CLAIM_VIA_OAUTH_ENABLED", "true");
    await owner.query(`TRUNCATE TABLE audit_events, workspace_claim_events, oauth_connections, workspace_members,
      locations, actions, audit_jobs, workspaces, app_users CASCADE`);
    fixtureEmail = `fixture-${randomUUID()}@fixture.invalid`;
    const inserted = await owner.query<{ id: string }>("INSERT INTO app_users(email) VALUES($1) RETURNING id", [fixtureEmail]);
    actor = { id: inserted.rows[0].id, email: fixtureEmail, verified: true };
    mocks.user = actor;
  });

  afterEach(async () => {
    await clearRejections();
    mocks.user = null;
    vi.unstubAllEnvs();
  });

  it("attaches an empty account's verified branch once and persists the complete state after reload", async () => {
    const job = await seedJob();
    const started = await startState(job);
    expect(started.selection.market).toBe("hk");
    expect(started.selection.destination).toMatch(/^new\.[\w-]{43}$/);
    expect(verifyClaimState(started.state)?.selection).toEqual(started.selection);
    mocks.managed = [{ placeId: job.placeId!, locationName: ACCOUNT_REF }];
    const before = await counts(job.id);
    const response = await finish(started.state);
    const landing = redirect(response);
    expect(landing.pathname).toBe("/en/owner/onboarding");
    expect(landing.searchParams.get("claim")).toBe(job.slug);
    expect(landing.searchParams.get("verification")).toBeNull();
    const after = await counts(job.id);
    expect(before).toMatchObject({
      workspaces: 0, jobs: 1, attached_jobs: 0, locations: 0, active_connections: 0,
      claimed_audits: 0, claim_events: 0,
    });
    expect(after).toMatchObject({
      workspaces: 1, jobs: 1, attached_jobs: 1, locations: 0, members: 1,
      connections: 1, active_connections: 1, claimed_audits: 1, claim_events: 1,
    });
    const attached = await jobState(job.id);
    expect(attached.workspace_id).toBeTruthy();
    expect(attached.location_id).toBeNull();
    const stored = await owner.query(
      "SELECT workspace_id,account_ref,status FROM oauth_connections WHERE workspace_id=$1",
      [attached.workspace_id],
    );
    expect(stored.rows).toEqual([{ workspace_id: attached.workspace_id, account_ref: ACCOUNT_REF, status: "active" }]);
    const events = await owner.query(
      "SELECT workspace_id,location_id,actor_id,event,entity_type,entity_id FROM audit_events WHERE entity_id=$1::uuid",
      [job.id],
    );
    expect(events.rows).toEqual([{
      workspace_id: attached.workspace_id, location_id: null, actor_id: actor.id,
      event: "workspace.claimed", entity_type: "audit_job", entity_id: job.id,
    }]);
  });

  it("selects the matching branch of two owned shops and replaces only its connection", async () => {
    const job = await seedJob();
    const first = await seedWorkspace({
      placeId: `ChIJ_other_${randomUUID()}`, businessName: "Fixture Café", connectionAccountRef: "locations/first-branch",
    });
    const second = await seedWorkspace({
      placeId: job.placeId!, businessName: "Fixture Salon", connectionAccountRef: ACCOUNT_REF,
    });
    const started = await startState(job);
    expect(started.selection.destination).toMatch(/^existing\./);
    mocks.managed = [{ placeId: job.placeId!, locationName: ACCOUNT_REF }];
    const before = await counts(job.id, second.workspaceId);
    expect(redirect(await finish(started.state)).searchParams.get("verification")).toBeNull();
    const after = await counts(job.id, second.workspaceId);
    expect(after).toMatchObject({
      workspaces: 2, jobs: 1, attached_jobs: 1, locations: 2, members: 2,
      connections: before.connections + 1, active_connections: 2,
      target_connections: 2, target_active_connections: 1, claimed_audits: 1, claim_events: 1,
    });
    expect(await jobState(job.id)).toEqual({ workspace_id: second.workspaceId, location_id: second.locationId });
    const replaced = await owner.query<{ id: string; status: string; account_ref: string }>(
      "SELECT id,status,account_ref FROM oauth_connections WHERE workspace_id=$1", [second.workspaceId],
    );
    expect(replaced.rows).toHaveLength(2);
    expect(replaced.rows.find(row => row.id === second.connectionId)).toMatchObject({ status: "revoked", account_ref: ACCOUNT_REF });
    expect(replaced.rows.find(row => row.status === "active")).toMatchObject({ account_ref: ACCOUNT_REF });
    expect(replaced.rows.find(row => row.status === "active")?.id).not.toBe(second.connectionId);
    const untouched = await owner.query<{ id: string; status: string }>(
      "SELECT id,status FROM oauth_connections WHERE workspace_id=$1", [first.workspaceId],
    );
    expect(untouched.rows).toEqual([{ id: first.connectionId, status: "active" }]);
  });

  it("refuses an unconfirmed cross-market destination and does not replace the HK connection", async () => {
    const hkJob = await seedJob();
    const owned = await seedWorkspace({
      placeId: hkJob.placeId, market: "hk", connectionAccountRef: ACCOUNT_REF,
    });
    const twJob = await seedJob({ region: "tw", businessName: "Fixture Taiwan branch" });
    expect((await startGoogleClaim(new Request(
      `https://fixture.invalid/api/oauth/google/claim/start?slug=${twJob.slug}&locale=en`,
    ))).status).toBe(409);
    const hkTarget = claimDestination(
      (await claimsRepository.jobBySlug(hkJob.slug))!, actor.id, await claimsRepository.claimMemberships(actor.id),
    )!;
    const forged = signClaimState(twJob.id, twJob.placeId!, twJob.slug, actor.id, {
      market: "tw", destination: hkTarget.selection.destination,
    }, undefined, "en");
    mocks.managed = [{ placeId: twJob.placeId!, locationName: ACCOUNT_REF }];
    const before = await counts(twJob.id, owned.workspaceId);
    const refused = redirect(await finish(forged));
    expect(refused.pathname).toBe("/en/owner/onboarding");
    expect(refused.searchParams.get("claim")).toBe(twJob.slug);
    expect(refused.searchParams.get("verification")).toBe("verification_required");
    expect(await counts(twJob.id, owned.workspaceId)).toEqual(before);
    expect(await jobState(twJob.id)).toEqual({ workspace_id: null, location_id: null });
    expect((await owner.query("SELECT id,status,account_ref FROM oauth_connections WHERE workspace_id=$1", [owned.workspaceId])).rows)
      .toEqual([{ id: owned.connectionId, status: "active", account_ref: ACCOUNT_REF }]);
  });

  it("treats two same-location owned shops as ambiguous and offers no signed destination", async () => {
    const job = await seedJob();
    const first = await seedWorkspace({ placeId: job.placeId!, connectionAccountRef: ACCOUNT_REF });
    const second = await seedWorkspace({ placeId: job.placeId!, connectionAccountRef: ACCOUNT_REF });
    const before = await counts(job.id);
    expect((await startGoogleClaim(new Request(
      `https://fixture.invalid/api/oauth/google/claim/start?slug=${job.slug}&locale=en`,
    ))).status).toBe(409);
    expect(await counts(job.id)).toEqual(before);
    expect((await owner.query("SELECT id,status FROM oauth_connections ORDER BY id")).rows).toHaveLength(2);
    expect(new Set([first.workspaceId, second.workspaceId]).size).toBe(2);
    expect(await jobState(job.id)).toEqual({ workspace_id: null, location_id: null });
  });

  it.each([
    { name: "role revocation", revoke: "UPDATE workspace_members SET role='viewer' WHERE workspace_id=$1 AND user_id=$2" },
    { name: "membership deletion", revoke: "DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2", bypassOwnerGuard: true },
    { name: "accepted owner revocation", revoke: "UPDATE workspace_members SET accepted_at=NULL WHERE workspace_id=$1 AND user_id=$2" },
  ])("refuses a stale callback after $name without creating a fallback workspace", async ({ revoke, bypassOwnerGuard }) => {
    const job = await seedJob();
    const owned = await seedWorkspace({ placeId: job.placeId!, connectionAccountRef: ACCOUNT_REF });
    const started = await startState(job);
    if (bypassOwnerGuard) {
      const other = await owner.query<{ id: string }>(
        "INSERT INTO app_users(email) VALUES($1) RETURNING id",
        [`fixture-${randomUUID()}@fixture.invalid`],
      );
      await owner.query(
        "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,$3,'viewer',now())",
        [owned.workspaceId, other.rows[0].id, `fixture-${randomUUID()}@fixture.invalid`],
      );
      await owner.query("ALTER TABLE workspace_members DISABLE TRIGGER workspace_members_prevent_owner_removal");
    }
    try {
      await owner.query(revoke, [owned.workspaceId, actor.id]);
    } finally {
      if (bypassOwnerGuard) {
        await owner.query("ALTER TABLE workspace_members ENABLE TRIGGER workspace_members_prevent_owner_removal");
      }
    }
    mocks.managed = [{ placeId: job.placeId!, locationName: ACCOUNT_REF }];
    const before = await counts(job.id, owned.workspaceId);
    const refused = redirect(await finish(started.state));
    expect(refused.pathname).toBe("/en/owner/onboarding");
    expect(refused.searchParams.get("verification")).toBe("verification_required");
    expect(await counts(job.id, owned.workspaceId)).toEqual(before);
    expect(await jobState(job.id)).toEqual({ workspace_id: null, location_id: null });
    expect((await owner.query("SELECT id,status,account_ref FROM oauth_connections WHERE workspace_id=$1", [owned.workspaceId])).rows)
      .toEqual([{ id: owned.connectionId, status: "active", account_ref: ACCOUNT_REF }]);
  });

  it("refuses a destination whose workspace changed market after the owner selected it", async () => {
    const job = await seedJob();
    const owned = await seedWorkspace({ placeId: job.placeId!, market: "hk", connectionAccountRef: ACCOUNT_REF });
    const started = await startState(job);
    await owner.query("UPDATE workspaces SET market='tw' WHERE id=$1", [owned.workspaceId]);
    mocks.managed = [{ placeId: job.placeId!, locationName: ACCOUNT_REF }];
    const before = await counts(job.id, owned.workspaceId);
    const refused = redirect(await finish(started.state));
    expect(refused.searchParams.get("verification")).toBe("verification_required");
    expect(await counts(job.id, owned.workspaceId)).toEqual(before);
    expect(await jobState(job.id)).toEqual({ workspace_id: null, location_id: null });
    expect((await owner.query("SELECT market FROM workspaces WHERE id=$1", [owned.workspaceId])).rows[0].market).toBe("tw");
  });

  it("refuses a stale selection after the branch set or active connection changes", async () => {
    const job = await seedJob();
    const owned = await seedWorkspace({ placeId: job.placeId!, connectionAccountRef: ACCOUNT_REF });
    const first = await startState(job);
    await owner.query(
      `INSERT INTO locations(workspace_id,slug,name,place_id,is_primary)
       VALUES($1,$2,'Fixture second branch',$3,false)`,
      [owned.workspaceId, `branch-${randomUUID()}`, `ChIJ_second_${randomUUID()}`],
    );
    mocks.managed = [{ placeId: job.placeId!, locationName: ACCOUNT_REF }];
    const before = await counts(job.id, owned.workspaceId);
    expect(redirect(await finish(first.state)).searchParams.get("verification")).toBe("verification_required");
    expect(await counts(job.id, owned.workspaceId)).toEqual(before);
    expect(await jobState(job.id)).toEqual({ workspace_id: null, location_id: null });

    await owner.query("DELETE FROM locations WHERE workspace_id=$1 AND id<>$2", [owned.workspaceId, owned.locationId]);
    const second = await startState(job);
    await owner.query("UPDATE oauth_connections SET status='revoked' WHERE id=$1", [owned.connectionId]);
    const beforeDisconnect = await counts(job.id, owned.workspaceId);
    expect(redirect(await finish(second.state)).searchParams.get("verification")).toBe("verification_required");
    expect(await counts(job.id, owned.workspaceId)).toEqual(beforeDisconnect);
    expect(await jobState(job.id)).toEqual({ workspace_id: null, location_id: null });
    expect((await owner.query("SELECT status FROM oauth_connections WHERE id=$1", [owned.connectionId])).rows[0].status).toBe("revoked");
  });

  it("rolls back workspace creation when attachment reports no attached row", async () => {
    const job = await seedJob();
    const started = await startState(job);
    mocks.managed = [{ placeId: job.placeId!, locationName: ACCOUNT_REF }];
    const before = await counts(job.id);
    await rejectTable("audit_jobs", "skip");
    try {
      const refused = redirect(await finish(started.state));
      expect(refused.searchParams.get("verification")).toBe("already_claimed");
      expect(await counts(job.id)).toEqual(before);
      expect(await jobState(job.id)).toEqual({ workspace_id: null, location_id: null });
    } finally {
      await clearRejections();
    }
  });

  it.each(["oauth_connections", "workspace_claim_events", "audit_events"] as const)(
    "rolls back attachment, connection replacement and audit when %s fails", async table => {
      const job = await seedJob();
      const owned = await seedWorkspace({ placeId: job.placeId!, connectionAccountRef: ACCOUNT_REF });
      const started = await startState(job);
      mocks.managed = [{ placeId: job.placeId!, locationName: ACCOUNT_REF }];
      const before = await counts(job.id, owned.workspaceId);
      await rejectTable(table, "raise");
      try {
        const refused = redirect(await finish(started.state));
        expect(refused.pathname).toBe("/en/owner/onboarding");
        expect(refused.searchParams.get("verification")).toBe("storage_failed");
        expect(await counts(job.id, owned.workspaceId)).toEqual(before);
        expect(await jobState(job.id)).toEqual({ workspace_id: null, location_id: null });
        expect((await owner.query("SELECT id,status,account_ref FROM oauth_connections WHERE workspace_id=$1", [owned.workspaceId])).rows)
          .toEqual([{ id: owned.connectionId, status: "active", account_ref: ACCOUNT_REF }]);
      } finally {
        await clearRejections();
      }
    },
  );

  it("completes exactly once under concurrent duplicate callbacks and ignores a replay", async () => {
    const job = await seedJob();
    const started = await startState(job);
    mocks.managed = [{ placeId: job.placeId!, locationName: ACCOUNT_REF }];
    const before = await counts(job.id);
    const responses = await Promise.all([finish(started.state), finish(started.state)]);
    const landings = responses.map(redirect);
    expect(landings.every(url => url.pathname === "/en/owner/onboarding" && url.searchParams.get("claim") === job.slug))
      .toBe(true);
    const verifications = landings.map(url => url.searchParams.get("verification"));
    expect(verifications.filter(value => value === null)).toHaveLength(1);
    expect(verifications.filter(value => value === "already_claimed")).toHaveLength(1);
    const after = await counts(job.id);
    expect(before).toMatchObject({ workspaces: 0, attached_jobs: 0, active_connections: 0, claimed_audits: 0, claim_events: 0 });
    expect(after).toMatchObject({
      workspaces: 1, jobs: 1, attached_jobs: 1, members: 1, connections: 1,
      active_connections: 1, claimed_audits: 1, claim_events: 1,
    });
    const replay = redirect(await finish(started.state));
    expect(replay.searchParams.get("verification")).toBe("already_claimed");
    expect(await counts(job.id)).toEqual(after);
    expect(await jobState(job.id)).toEqual({
      workspace_id: (await owner.query("SELECT id FROM workspaces")).rows[0].id, location_id: null,
    });
  });

  it("keeps manual listings on the separate staff-assigned completion path", async () => {
    const job = await seedJob({ placeId: null });
    expect((await startGoogleClaim(new Request(
      `https://fixture.invalid/api/oauth/google/claim/start?slug=${job.slug}&locale=en`,
    ))).status).toBe(422);
    mocks.managed = [{ placeId: "fixture-manual-place", locationName: ACCOUNT_REF }];
    const forged = signClaimState(job.id, "fixture-manual-place", job.slug, actor.id, {
      market: "hk", destination: `new.${"a".repeat(43)}`,
    });
    expect(redirect(await finish(forged)).searchParams.get("verification")).toBe("verification_required");
    expect(await jobState(job.id)).toEqual({ workspace_id: null, location_id: null });
    const created = await claimsRepository.createWorkspaceWithOwner({
      ownerUserId: actor.id, ownerEmail: actor.email, businessName: job.businessName,
      industry: null, district: null, market: "hk",
    });
    expect(await claimsRepository.attachJob(job.id, created.id)).toBe(true);
    const completed = await completeWorkspaceClaim(claimCompletionStore, {
      claimSlug: job.slug, workspaceName: "Fixture manual shop",
      primaryLocation: { name: "Fixture manual branch", address: "Fixture Road" },
      market: "hk", userId: actor.id, locale: "en",
    });
    expect(completed).toMatchObject({ kind: "completed", workspaceId: created.id });
    const locations = await owner.query<{ name: string; place_id: string | null; ig_handle: string | null }>(
      "SELECT name,place_id,ig_handle FROM locations WHERE workspace_id=$1", [created.id],
    );
    expect(locations.rows).toEqual([{ name: "Fixture manual branch", place_id: null, ig_handle: null }]);
    expect((await counts(job.id, created.id))).toMatchObject({ locations: 1, claimed_audits: 1, claim_events: 0 });
  });
});
