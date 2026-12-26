import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../scripts/neon/migrations";
import { rescanReminder } from "../../lib/repositories/rescan-reminders";
import { workspaceReadRepository } from "../../lib/repositories/workspace-read";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

const ports = vi.hoisted(() => ({ pool: undefined as Pool | undefined }));
vi.mock("../../lib/db/client", () => ({ getPool: () => ports.pool, getDatabase: () => drizzle(ports.pool!) }));
const snapshot = {
  version: 2, market: "TW", locale: "zh-TW", businessName: "Fixture salon",
  industry: "salon", district: "Taipei", objective: "more_leads", placeId: "fixture-place",
};

describe.runIf(process.env.NEON_INTEGRATION === "1")("owned reminder preferences", () => {
  let fixture: NeonDatabaseFixture, owner: Pool, runtime: Pool;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");
    await applyMigrations(owner);
    const url = new URL(fixture.databaseUrl);
    url.username = "fixture_runtime";
    url.password = "fixture-only";
    runtime = new Pool({ connectionString: url.href });
    ports.pool = runtime;
  });
  beforeEach(async () => {
    vi.stubGlobal("fetch", () => { throw new Error("transport forbidden"); });
    await runtime.query("DELETE FROM scan_schedules; DELETE FROM audit_jobs; DELETE FROM workspaces; DELETE FROM app_users");
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => { await Promise.all([owner?.end(), runtime?.end()]); fixture?.stop(); });

  async function setup(market: "hk" | "tw" = "tw") {
    const workspaceId = (await runtime.query("INSERT INTO workspaces(slug,market,tier) VALUES($1,$2,'paid') RETURNING id", [`reminder-${market}`, market])).rows[0].id;
    const locationId = (await runtime.query("INSERT INTO locations(workspace_id,slug,name,place_id,is_primary) VALUES($1,'main','Main','fixture-place',true) RETURNING id", [workspaceId])).rows[0].id;
    const userId = (await runtime.query("INSERT INTO app_users(email) VALUES('reminder@example.test') RETURNING id")).rows[0].id;
    await runtime.query("INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,'reminder@example.test','owner',now())", [workspaceId, userId]);
    await runtime.query("INSERT INTO audit_jobs(business_name,workspace_id,location_id,status,created_at,input_snapshot,place_id,region) VALUES('Fixture',$1,$2,'done','2026-11-30T16:30:00Z',$3,'fixture-place',$4)",
      [workspaceId, locationId, JSON.stringify({ ...snapshot, market: market.toUpperCase() }), market]);
    return { workspaceId, locationId, userId };
  }

  it("QA25 enables, retries and pauses without collecting evidence", async () => {
    const scope = await setup();
    const now = new Date("2026-12-01T00:30:00Z");
    expect(await rescanReminder(scope, undefined, now, runtime)).toMatchObject({ ok: true, enabled: false, revision: 0 });
    await runtime.query("UPDATE workspaces SET notify_monthly_digest=true WHERE id=$1", [scope.workspaceId]);
    expect(await workspaceReadRepository(runtime).schedules(scope.workspaceId, [scope.locationId], scope.userId)).toEqual([]);
    const enabled = await rescanReminder(scope, { enabled: true, expectedRevision: 0 }, now, runtime);
    expect(enabled).toMatchObject({ ok: true, enabled: true, revision: 1, nextDueAt: "2026-12-31T16:00:00.000Z", runnerAvailable: false });
    await runtime.query("UPDATE workspaces SET notify_monthly_digest=false WHERE id=$1", [scope.workspaceId]);
    expect(await rescanReminder(scope, undefined, now, runtime)).toEqual(enabled);
    expect(await workspaceReadRepository(runtime).schedules(scope.workspaceId, [scope.locationId], scope.userId)).toMatchObject([
      { place_id: "fixture-place", location_id: scope.locationId, cadence: "monthly" },
    ]);
    expect(await rescanReminder(scope, { enabled: true, expectedRevision: 1 }, now, runtime)).toEqual(enabled);
    expect(await rescanReminder(scope, { enabled: false, expectedRevision: 1 }, now, runtime)).toMatchObject({ ok: true, enabled: false, revision: 2, nextDueAt: null });
    expect(await rescanReminder(scope, { enabled: true, expectedRevision: 1 }, now, runtime)).toEqual({ ok: false, reason: "revision_conflict" });
    expect((await runtime.query("SELECT cadence FROM scan_schedules")).rows).toEqual([{ cadence: "paused" }]);
    expect(await workspaceReadRepository(runtime).schedules(scope.workspaceId, [scope.locationId], scope.userId)).toMatchObject([
      { cadence: "paused", next_run_at: null },
    ]);
    expect((await runtime.query("SELECT count(*)::int AS n FROM audit_jobs")).rows[0].n).toBe(1);
    expect((await runtime.query("SELECT count(*)::int AS n FROM audit_events WHERE payload->>'integration'='rescan_reminder'")).rows[0].n).toBe(2);
  });

  it("QA26 refuses a manual listing and a foreign place collision without exposing it", async () => {
    const scope = await setup();
    await runtime.query("UPDATE locations SET place_id=NULL WHERE id=$1", [scope.locationId]);
    expect(await rescanReminder(scope, { enabled: true, expectedRevision: 0 }, new Date(), runtime)).toEqual({ ok: false, reason: "no_place_id" });
    await runtime.query("UPDATE locations SET place_id='fixture-place' WHERE id=$1", [scope.locationId]);
    const foreign = (await runtime.query("INSERT INTO workspaces(slug,market,tier) VALUES('foreign','tw','paid') RETURNING id")).rows[0].id;
    await runtime.query("INSERT INTO scan_schedules(place_id,input_snapshot,anniversary_day,next_run_at,created_by,workspace_id) VALUES('fixture-place',$1,1,now(),$2,$3)",
      [snapshot, scope.userId, foreign]);
    expect(await rescanReminder(scope, { enabled: true, expectedRevision: 0 }, new Date(), runtime)).toEqual({ ok: false, reason: "location_conflict" });
    expect((await runtime.query("SELECT workspace_id FROM scan_schedules")).rows).toEqual([{ workspace_id: foreign }]);
  });

  it("QA26 refuses an incompatible snapshot and a legacy schedule without verified branch provenance", async () => {
    const scope = await setup("hk");
    await runtime.query("UPDATE audit_jobs SET input_snapshot='{}' WHERE location_id=$1", [scope.locationId]);
    expect(await rescanReminder(scope, { enabled: true, expectedRevision: 0 }, new Date(), runtime)).toEqual({ ok: false, reason: "snapshot_not_v2" });
    await runtime.query("UPDATE audit_jobs SET input_snapshot=$2 WHERE location_id=$1", [scope.locationId, { ...snapshot, market: "HK" }]);
    const at = "2027-01-02T00:00:00.000Z";
    await runtime.query("INSERT INTO scan_schedules(place_id,input_snapshot,anniversary_day,next_run_at,created_by,workspace_id) VALUES('fixture-place',$1,2,$2,$3,$4)",
      [{ ...snapshot, market: "HK" }, at, scope.userId, scope.workspaceId]);
    expect(await rescanReminder(scope, { enabled: true, expectedRevision: 0 }, new Date(), runtime)).toEqual({ ok: false, reason: "location_conflict" });
    expect((await runtime.query("SELECT next_run_at FROM scan_schedules")).rows[0].next_run_at.toISOString()).toBe(at);
    expect(await workspaceReadRepository(runtime).schedules(scope.workspaceId, [scope.locationId], scope.userId)).toEqual([]);
  });
});
