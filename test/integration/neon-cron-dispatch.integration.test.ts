import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";
import { schedulerRepository } from "../../lib/repositories/scheduler";
import { notifyDueSchedules } from "../../lib/scan/notify-due-schedules";
import { createExecutionBudget, withExecutionBudget } from "../../lib/jobs/execution-budget";

const ports = vi.hoisted(() => ({ pool: undefined as Pool | undefined }));
vi.mock("../../lib/db/client", () => ({ getPool: () => ports.pool, getDatabase: () => drizzle(ports.pool!) }));

describe.runIf(process.env.NEON_INTEGRATION === "1")("Neon cron dispatch: due schedules and claimable jobs", () => {
  let fixture: NeonDatabaseFixture, owner: Pool, runtime: Pool;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query(
      "CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime",
    );
    await applyMigrations(owner);
    const url = new URL(fixture.databaseUrl);
    url.username = "fixture_runtime";
    url.password = "fixture-only";
    runtime = new Pool({ connectionString: url.href });
    ports.pool = runtime;
  });

  beforeEach(async () => {
    vi.stubGlobal("fetch", () => {
      throw new Error("transport forbidden");
    });
    await runtime.query("DELETE FROM scan_schedules; DELETE FROM audit_jobs; DELETE FROM workspaces; DELETE FROM app_users");
  });

  afterEach(() => vi.unstubAllGlobals());

  afterAll(async () => {
    await Promise.all([owner?.end(), runtime?.end()]);
    fixture?.stop();
  });

  async function workspace(overrides: { tier?: string; notify_monthly_digest?: boolean } = {}) {
    return (
      await runtime.query(
        "INSERT INTO workspaces(slug,market,tier,notify_monthly_digest) VALUES($1,'hk',$2,$3) RETURNING id",
        [`ws-${crypto.randomUUID()}`, overrides.tier ?? "paid", overrides.notify_monthly_digest ?? true],
      )
    ).rows[0].id;
  }

  async function member(workspaceId: string) {
    const user = (await runtime.query("INSERT INTO app_users(email) VALUES($1) RETURNING id", [`${crypto.randomUUID()}@example.test`])).rows[0].id;
    await runtime.query(
      "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,$3,'owner',now())",
      [workspaceId, user, `${user}@example.test`],
    );
    return user;
  }

  // `created_by` only needs a valid app_users row (scan_schedules_created_by_fkey
  // references app_users, not workspace_members); it deliberately does NOT reuse
  // member() here. workspace_members_one_owner_idx allows at most one
  // role='owner' row per workspace, and every caller below that wants a
  // notification recipient already calls member(ws) itself before scheduling --
  // routing created_by through member() too would insert a second owner row for
  // the same workspace and fail that unique index.
  async function schedule(workspaceId: string | null, nextRunAt: string) {
    const createdBy = (
      await runtime.query("INSERT INTO app_users(email) VALUES($1) RETURNING id", [`${crypto.randomUUID()}@example.test`])
    ).rows[0].id;
    return (
      await runtime.query(
        "INSERT INTO scan_schedules(place_id,input_snapshot,cadence,anniversary_day,next_run_at,created_by,workspace_id) VALUES($1,'{}'::jsonb,'monthly',15,$2,$3,$4) RETURNING id",
        [`place-${crypto.randomUUID()}`, nextRunAt, createdBy, workspaceId],
      )
    ).rows[0].id;
  }

  async function optedIn(workspaceId: string, userId: string, scheduleId: string) {
    const locationId = (await runtime.query(
      "INSERT INTO locations(workspace_id,slug,name,place_id,is_primary) VALUES($1,'main','Main',$2,true) RETURNING id",
      [workspaceId, `place-${scheduleId}`],
    )).rows[0].id;
    await runtime.query("UPDATE scan_schedules SET place_id=$2 WHERE id=$1", [scheduleId, `place-${scheduleId}`]);
    await runtime.query(
      "INSERT INTO rescan_reminders(location_id,workspace_id,user_id,schedule_id,calendar,enabled) VALUES($1,$2,$3,$4,'legacy_utc',true)",
      [locationId, workspaceId, userId, scheduleId],
    );
    return locationId;
  }

  it("finds a due schedule, notifies its paid opted-in workspace, and advances next_run_at", async () => {
    const ws = await workspace();
    const ownerId = await member(ws);
    const scheduleId = await schedule(ws, "2026-09-01T00:00:00Z");
    const { rows: [{ slug }] } = await runtime.query("SELECT slug FROM workspaces WHERE id=$1", [ws]);

    await optedIn(ws, ownerId, scheduleId);
    const result = await notifyDueSchedules("2026-09-13T00:00:00Z");
    expect(result).toMatchObject({ due: 1, notified: 1, failed: 0 });
    // anniversary_day=15 is still ahead of "now" (the 13th) within the same
    // month, so nextRunAfter lands on 2026-09-15, not next month -- see
    // lib/scheduler/next-run.ts and its "still ahead" test case.
    expect((await runtime.query("SELECT next_run_at FROM scan_schedules WHERE id=$1", [scheduleId])).rows[0].next_run_at.toISOString()).toBe(
      "2026-09-15T00:00:00.000Z",
    );
    // Asserting user_id and href too (not just kind/workspace_id) proves the
    // real acceptedMemberIds fan-out and the real workspaceHref lookup both
    // ran against this row, not just that some row landed.
    expect((await runtime.query("SELECT kind,workspace_id,user_id,href FROM workspace_notifications WHERE workspace_id=$1", [ws])).rows).toEqual([
      { kind: "schedule.due", workspace_id: ws, user_id: ownerId, href: `/owner/${slug}` },
    ]);
  });

  it("locks a due schedule so a concurrent tick's dueSchedules call excludes it, per FOR UPDATE OF s SKIP LOCKED", async () => {
    const ws = await workspace();
    await member(ws);
    await schedule(ws, "2026-09-01T00:00:00Z");
    const nowIso = "2026-09-13T00:00:00Z";

    // Two separate physical connections, simulating two overlapping cron
    // ticks. clientA opens a real transaction and locks the due row via
    // dueSchedules' own FOR UPDATE OF s -- without committing or rolling
    // back, so the lock stays held exactly like it would mid-tick.
    const clientA = await runtime.connect();
    const clientB = await runtime.connect();
    try {
      await clientA.query("BEGIN");
      const ownerId = (await runtime.query("SELECT user_id FROM workspace_members WHERE workspace_id=$1", [ws])).rows[0].user_id;
      const scheduleId = (await runtime.query("SELECT id FROM scan_schedules WHERE workspace_id=$1", [ws])).rows[0].id;
      await optedIn(ws, ownerId, scheduleId);
      const firstTick = await schedulerRepository(clientA).dueSchedules(nowIso);
      expect(firstTick).toHaveLength(1);

      // clientB's identical query, from its own transaction, must SKIP the
      // row clientA is still holding -- not block, not error, not see it.
      await clientB.query("BEGIN");
      const secondTick = await schedulerRepository(clientB).dueSchedules(nowIso);
      expect(secondTick).toEqual([]);

      await clientB.query("ROLLBACK");
      await clientA.query("ROLLBACK");
    } finally {
      clientA.release();
      clientB.release();
    }
  });

  it("advances a lite-tier workspace's schedule without creating a notification", async () => {
    const ws = await workspace({ tier: "lite" });
    await member(ws);
    const scheduleId = await schedule(ws, "2026-09-01T00:00:00Z");

    const ownerId = (await runtime.query("SELECT user_id FROM workspace_members WHERE workspace_id=$1", [ws])).rows[0].user_id;
    await optedIn(ws, ownerId, scheduleId);
    const result = await notifyDueSchedules("2026-09-13T00:00:00Z");
    expect(result).toMatchObject({ due: 1, notified: 0, skipped: 1 });
    expect((await runtime.query("SELECT next_run_at FROM scan_schedules WHERE id=$1", [scheduleId])).rows[0].next_run_at).not.toBeNull();
    expect((await runtime.query("SELECT id FROM workspace_notifications WHERE workspace_id=$1", [ws])).rows).toEqual([]);
  });

  it("ignores a schedule that is not yet due", async () => {
    const ws = await workspace();
    await schedule(ws, "2026-12-01T00:00:00Z");

    expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 0, notified: 0 });
  });

  it("finds a fresh queued job and a stale mid-collection job, but not a fresh in-flight one", async () => {
    const queued = (await runtime.query("INSERT INTO audit_jobs(business_name,status) VALUES('Queued','queued') RETURNING id")).rows[0].id;
    const stale = (
      await runtime.query(
        "INSERT INTO audit_jobs(business_name,status,attempt_count,last_attempt_at) VALUES('Stale','collecting',1,now()-interval '31 minutes') RETURNING id",
      )
    ).rows[0].id;
    await runtime.query(
      "INSERT INTO audit_jobs(business_name,status,attempt_count,last_attempt_at) VALUES('Fresh in-flight','collecting',1,now())",
    );
    await runtime.query(
      "INSERT INTO audit_jobs(business_name,status,attempt_count,last_attempt_at) VALUES('Exhausted','collecting',3,now()-interval '31 minutes')",
    );

    const ids = await schedulerRepository(runtime).claimableJobIds(20);

    expect(new Set(ids)).toEqual(new Set([queued, stale]));
  });

  it("offers first attempts before retries, oldest first, so refused retries cannot fill the batch", async () => {
    // The order the batch must come back in: the queued first attempt, then
    // retries by attempt_count and then age (oldest first).
    const retries = Array.from({ length: 21 }, (_, i) => ({ attempts: i < 10 ? 1 : 2, hoursOld: 30 - i }));
    // Inserted in exactly the reverse of that order, so heap order without
    // an ORDER BY can never match it.
    const ids = new Map<number, string>();
    for (let i = retries.length - 1; i >= 0; i--) {
      ids.set(
        i,
        (
          await runtime.query(
            "INSERT INTO audit_jobs(business_name,status,attempt_count,last_attempt_at,created_at) VALUES('Refused retry','collecting',$1,now()-interval '31 minutes',now()-make_interval(hours=>$2)) RETURNING id",
            [retries[i].attempts, retries[i].hoursOld],
          )
        ).rows[0].id,
      );
    }
    const queued = (await runtime.query("INSERT INTO audit_jobs(business_name,status) VALUES('Admitted','queued') RETURNING id")).rows[0].id;

    const batch = await schedulerRepository(runtime).claimableJobIds(20);

    expect(batch).toContain(queued);
    expect(batch).toEqual([queued, ...Array.from({ length: 19 }, (_, i) => ids.get(i))]);
  });

  it("QA30 two workers deliver one notice per recipient and leave the rest recoverable", async () => {
    const ws = await workspace();
    const ownerId = await member(ws);
    const scheduleId = await schedule(ws, "2026-09-01T00:00:00Z");
    await optedIn(ws, ownerId, scheduleId);
    const [first, second] = await Promise.all([
      notifyDueSchedules("2026-09-13T00:00:00Z"),
      notifyDueSchedules("2026-09-13T00:00:00Z"),
    ]);
    expect(first.notified + second.notified).toBe(1);
    expect((await runtime.query("SELECT user_id FROM workspace_notifications WHERE workspace_id=$1", [ws])).rows).toEqual([{ user_id: ownerId }]);
    expect((await runtime.query("SELECT count(*)::int AS n FROM audit_jobs")).rows[0].n).toBe(0);
    expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 0, notified: 0 });
    expect((await runtime.query("SELECT id FROM workspace_notifications WHERE workspace_id=$1", [ws])).rows).toHaveLength(1);
  });

  it("QA30 a deadline on the second page keeps the first committed page and the rest due", async () => {
    const ids: string[] = [];
    for (let index = 0; index < 21; index += 1) {
      const ws = await workspace();
      const ownerId = await member(ws);
      const scheduleId = await schedule(ws, `2026-09-01T00:00:${String(index).padStart(2, "0")}Z`);
      await optedIn(ws, ownerId, scheduleId);
      ids.push(scheduleId);
    }
    let checks = 0;
    const budget = createExecutionBudget({
      durationMs: 55_000,
      reserveMs: 5_000,
      now: () => {
        checks += 1;
        return checks <= 23 ? 0 : 55_000;
      },
    });
    try {
      const result = await withExecutionBudget(budget, () => notifyDueSchedules("2026-09-13T00:00:00Z"));
      expect(result.deferred).toBe(true);
      expect(result.due).toBe(20);
      expect(result.notified).toBe(20);
    } finally {
      budget.dispose();
    }
    expect((await runtime.query("SELECT count(*)::int AS n FROM workspace_notifications")).rows[0].n).toBe(20);
    expect((await runtime.query("SELECT count(*)::int AS n FROM scan_schedules WHERE next_run_at <= $1", ["2026-09-13T00:00:00Z"])).rows[0].n).toBe(1);
    expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 1, notified: 1, deferred: false });
    expect((await runtime.query("SELECT count(*)::int AS n FROM workspace_notifications")).rows[0].n).toBe(21);
    expect((await runtime.query("SELECT count(*)::int AS n FROM audit_jobs")).rows[0].n).toBe(0);
  });

  it("QA31 distinguishes skip, failure, duplicate and delivered, and a retry cannot notify a revoked recipient", async () => {
    const empty = await workspace();
    const emptyOwner = await member(empty);
    const emptySchedule = await schedule(empty, "2026-09-01T00:00:00Z");
    await optedIn(empty, emptyOwner, emptySchedule);
    await runtime.query("UPDATE workspace_members SET accepted_at=NULL WHERE user_id=$1", [emptyOwner]);
    expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 1, notified: 0, skipped: 1, failed: 0 });
    expect((await runtime.query("SELECT id FROM workspace_notifications WHERE workspace_id=$1", [empty])).rows).toEqual([]);

    const ws = await workspace();
    const ownerId = await member(ws);
    const scheduleId = await schedule(ws, "2026-09-01T00:00:00Z");
    await optedIn(ws, ownerId, scheduleId);
    await owner.query(`CREATE FUNCTION fixture_fail_reminder() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture_transient'; END; $$`);
    try {
      await owner.query("CREATE TRIGGER fixture_fail_reminder BEFORE INSERT ON workspace_notifications FOR EACH ROW EXECUTE FUNCTION fixture_fail_reminder()");
      expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 1, notified: 0, failed: 1, skipped: 0 });
      expect((await runtime.query("SELECT outcome,last_error FROM reminder_occurrences WHERE schedule_id=$1", [scheduleId])).rows)
        .toEqual([{ outcome: "failed", last_error: "notification_failed" }]);
    } finally {
      await owner.query("DROP TRIGGER IF EXISTS fixture_fail_reminder ON workspace_notifications");
      await owner.query("DROP FUNCTION IF EXISTS fixture_fail_reminder()");
    }
    await runtime.query("UPDATE workspace_members SET accepted_at=NULL WHERE user_id=$1", [ownerId]);
    expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 0, notified: 0, skipped: 1, failed: 0 });
    expect((await runtime.query("SELECT id FROM workspace_notifications WHERE workspace_id=$1", [ws])).rows).toEqual([]);
    expect((await runtime.query("SELECT outcome FROM reminder_occurrences WHERE schedule_id=$1", [scheduleId])).rows).toEqual([{ outcome: "skipped" }]);
    expect((await runtime.query("SELECT count(*)::int AS n FROM audit_jobs")).rows[0].n).toBe(0);
  });

  it("QA31 a repeated occurrence is a duplicate and a transient insert succeeds on the next tick", async () => {
    const ws = await workspace();
    const ownerId = await member(ws);
    const scheduleId = await schedule(ws, "2026-09-01T00:00:00Z");
    await optedIn(ws, ownerId, scheduleId);
    await owner.query(`CREATE FUNCTION fixture_fail_once() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture_transient'; END; $$`);
    try {
      await owner.query("CREATE TRIGGER fixture_fail_once BEFORE INSERT ON workspace_notifications FOR EACH ROW EXECUTE FUNCTION fixture_fail_once()");
      expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 1, failed: 1, notified: 0 });
    } finally {
      await owner.query("DROP TRIGGER IF EXISTS fixture_fail_once ON workspace_notifications");
      await owner.query("DROP FUNCTION IF EXISTS fixture_fail_once()");
    }
    expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 0, notified: 1, failed: 0, skipped: 0 });
    expect((await runtime.query("SELECT user_id FROM workspace_notifications WHERE workspace_id=$1", [ws])).rows).toEqual([{ user_id: ownerId }]);
    await runtime.query("UPDATE scan_schedules SET next_run_at=$2 WHERE id=$1", [scheduleId, "2026-09-01T00:00:00Z"]);
    expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 1, notified: 0, duplicate: 1, failed: 0 });
    expect((await runtime.query("SELECT id FROM workspace_notifications WHERE workspace_id=$1", [ws])).rows).toHaveLength(1);
    expect((await runtime.query("SELECT count(*)::int AS n FROM audit_jobs")).rows[0].n).toBe(0);
  });

  it("pauses an unresolved legacy schedule so a later tick does not select it again", async () => {
    const ws = await workspace();
    const ownerId = await member(ws);
    const scheduleId = await schedule(ws, "2026-09-01T00:00:00Z");
    const locationId = await optedIn(ws, ownerId, scheduleId);
    await runtime.query("UPDATE locations SET place_id='other-place' WHERE id=$1", [locationId]);
    expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 1, notified: 0, skipped: 1 });
    expect((await runtime.query("SELECT cadence FROM scan_schedules WHERE id=$1", [scheduleId])).rows).toEqual([{ cadence: "paused" }]);
    expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 0, notified: 0 });
    expect((await runtime.query("SELECT id FROM workspace_notifications WHERE workspace_id=$1", [ws])).rows).toEqual([]);
  });

  it("QA32 reads lease and terminal state separately from claim eligibility", async () => {
    const queued = (await runtime.query("INSERT INTO audit_jobs(business_name,status) VALUES('Queued','queued') RETURNING id")).rows[0].id;
    const leased = (await runtime.query("INSERT INTO audit_jobs(business_name,status,attempt_count,last_attempt_at) VALUES('Leased','collecting',1,now()) RETURNING id")).rows[0].id;
    const done = (await runtime.query("INSERT INTO audit_jobs(business_name,status,attempt_count,completed_at) VALUES('Done','done',1,now()) RETURNING id")).rows[0].id;
    const repo = schedulerRepository(runtime);
    expect(await repo.jobDispatchState(queued)).toMatchObject({ status: "queued", claimable: true, deadLettered: false });
    expect(await repo.jobDispatchState(leased)).toMatchObject({ status: "collecting", claimable: false, deadLettered: false });
    expect(await repo.jobDispatchState(done)).toMatchObject({ status: "done", claimable: false });
    expect(await repo.jobDispatchState("00000000-0000-4000-8000-000000000099")).toBeNull();
    expect(await repo.claimableJobIds(20)).toEqual([queued]);
  });

  it("reports zero reclaim candidates when no job is claimable", async () => {
    await runtime.query("INSERT INTO audit_jobs(business_name,status,attempt_count,last_attempt_at) VALUES('Fresh','collecting',1,now())");
    expect(await schedulerRepository(runtime).claimableJobIds(20)).toEqual([]);
    expect(await notifyDueSchedules("2026-09-13T00:00:00Z")).toMatchObject({ due: 0, notified: 0 });
  });
});
