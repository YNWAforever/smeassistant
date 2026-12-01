import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { importEnrollments, parseCsv, parseEnrollmentRows, PILOT_ENROLLMENT_HEADERS } from "../../scripts/report/pilot-enroll";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";
import { collectPilotReport, summarizePilotRows, type PilotOwnerRow } from "../../scripts/report/pilot-queries";
import { formatPilotText } from "../../scripts/report/pilot-format";
import { renderPack, writePilotPack } from "../../scripts/report/pack";
import { parseIsoWeek } from "../../scripts/report/week";
import { weeklyTaskRepository } from "../../lib/repositories/weekly-tasks";
import { actionMutationRepository } from "../../lib/repositories/action-mutations";
import { objectiveDedupeKey } from "../../lib/workspace/objective-key";

// All enrolments are 2026-01-01. The 30-day window closes at 2026-01-31T00:00Z;
// the gate is read at 2026-03-01 so every January owner is matured. These are
// past instants, so now()-based writes from other tests cannot drift in.
const ENROLLED = "2026-01-01T00:00:00Z";
const AS_OF = "2026-03-01T00:00:00Z";
const NO_MAIL = { sent: 0, held: 0, dead: 0, expired: 0 };
const NO_TIMED_MAIL = { ...NO_MAIL, heldByReason: {} };
const WEEK = parseIsoWeek("2026-W09");

describe.runIf(process.env.NEON_INTEGRATION === "1")("owner pilot cohort report", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;
  let alternateDates: Pool;
  let runtimeUrl: string;

  const one = async <T = Record<string, unknown>>(sql: string, values: unknown[] = []) =>
    (await runtime.query(sql, values)).rows[0] as T;
  const workspace = async (demo = false) =>
    (await one<{ id: string }>("INSERT INTO workspaces(slug,market,is_demo,is_internal) VALUES($1,'hk',$2,false) RETURNING id", [`pilot-${randomUUID()}`, demo])).id;
  const user = async (code: string) =>
    (await one<{ id: string }>("INSERT INTO app_users(email,created_at) VALUES($1,$2) RETURNING id", [`pilot-${code}-${randomUUID()}@example.test`, ENROLLED])).id;
  const member = async (ws: string, userId: string, role: "owner" | "manager" | "viewer", acceptedAt = ENROLLED) =>
    (await one<{ id: string }>(
      "INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at) VALUES($1,$2,$3,$4,$5) RETURNING id",
      [ws, userId, `pilot-${randomUUID()}@example.test`, role, acceptedAt],
    )).id;
  const setRole = async (memberId: string, role: "owner" | "manager" | "viewer") =>
    runtime.query("UPDATE workspace_members SET role=$2 WHERE id=$1", [memberId, role]);
  const enroll = async (code: string, userId: string, overrides: Partial<{
    market: "hk" | "tw";
    status: "active" | "withdrawn";
    onboarding: "none" | "operator" | "unknown";
    claim: "oauth_verified" | "staff_assigned" | "contact_preference" | "email_consent" | "unknown";
    enrolledAt: string;
  }> = {}) => {
    await runtime.query(`
      INSERT INTO owner_pilot_enrollments (
        cohort, owner_code, owner_user_id, market, enrolled_at, status,
        acquisition_source, onboarding_help, ownership_claim, contact_channel, experiment_order
      ) VALUES ('pilot-bounds',$1,$2,$3,$4,$5,'direct',$6,$7,'whatsapp','ordinary_first')`, [
      `owner-${code}`, userId, overrides.market ?? "hk", overrides.enrolledAt ?? ENROLLED, overrides.status ?? "active",
      overrides.onboarding ?? "none", overrides.claim ?? "oauth_verified",
    ]);
    return (await one<{ id: string }>("SELECT id FROM owner_pilot_enrollments WHERE cohort='pilot-bounds' AND owner_code=$1", [`owner-${code}`])).id;
  };
  const action = async (ws: string, template = "review-response") =>
    (await one<{ id: string }>(
      `INSERT INTO actions(workspace_id,location_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,action_state)
       VALUES($1,null,$2,'{}','{}','{}','low',1,'[]',5,'Live',gen_random_uuid()::text,'in_progress') RETURNING id`, [ws, template],
    )).id;
  const delivery = async (ws: string, actionId: string, createdBy: string, at: string) => {
    const versionId = (await one<{ id: string }>(
      "INSERT INTO output_versions(workspace_id,action_id,version_no,body,author_type,approval_state,created_at) VALUES($1,$2,(SELECT coalesce(max(version_no),0)+1 FROM output_versions WHERE action_id=$2),'Fixture','user','approved',$3) RETURNING id",
      [ws, actionId, at],
    )).id;
    return (await one<{ id: string }>(
      "INSERT INTO deliveries(workspace_id,version_id,mode,state,counted,idempotency_key,created_by,created_at) VALUES($1,$2,'export','exported',true,gen_random_uuid()::text,$3,$4) RETURNING id",
      [ws, versionId, createdBy, at],
    )).id;
  };
  const exported = async (ws: string, createdBy: string, at: string) => delivery(ws, await action(ws), createdBy, at);
  const draftAttempt = (ws: string, actionId: string, actorId: string, at: string, input: Record<string, unknown> = {}) => runtime.query(
    `INSERT INTO action_runs(workspace_id,action_id,agent_key,state,input,requested_by,created_at)
     VALUES($1,$2,'review_reply_agent','failed',$3::jsonb,$4,$5)`, [ws, actionId, JSON.stringify(input), actorId, at],
  );

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");
    await applyMigrations(owner);
    const url = new URL(fixture.databaseUrl);
    url.username = "fixture_runtime";
    url.password = "fixture-only";
    runtimeUrl = url.href;
    runtime = new Pool({ connectionString: runtimeUrl });
    alternateDates = new Pool({ connectionString: runtimeUrl, options: "-c timezone=America/Los_Angeles -c datestyle=German,DMY" });

    // A: first 2026-01-10, second exactly 7 days later -> success.
    {
      const ws = await workspace(); const u = await user("a");
      await member(ws, u, "owner"); await enroll("a", u);
      await exported(ws, u, "2026-01-10T00:00:00Z");
      const secondShop = await workspace();
      await member(secondShop, u, "owner");
      await exported(secondShop, u, "2026-01-17T00:00:00Z");
    }
    // B: second one second before 7 days -> not a gate success.
    {
      const ws = await workspace(); const u = await user("b");
      await member(ws, u, "owner"); await enroll("b", u);
      await exported(ws, u, "2026-01-10T00:00:00Z");
      await exported(ws, u, "2026-01-16T23:59:59Z");
      // Delivering another version of the first task also fails the repeat criterion.
      const first = (await one<{ action_id: string }>("SELECT action_id FROM output_versions WHERE workspace_id=$1 ORDER BY created_at LIMIT 1", [ws])).action_id;
      await delivery(ws, first, u, "2026-01-22T00:00:00Z");
    }
    // C: second at exactly 30 days -> outside the 30-day window.
    {
      const ws = await workspace(); const u = await user("c");
      await member(ws, u, "owner"); await enroll("c", u);
      await exported(ws, u, "2026-01-10T00:00:00Z");
      await exported(ws, u, "2026-01-31T00:00:00Z");
    }
    // D: manager on the first delivery, owner later. The manager delivery never
    // blocks the first known owner completion, which is 2026-01-20. A third
    // owner delivery on 2026-01-27 supplies the second qualifying delivery.
    {
      const ws = await workspace(); const u = await user("d");
      const membership = await member(ws, u, "manager");
      await enroll("d", u);
      await exported(ws, u, "2026-01-10T00:00:00Z");
      await setRole(membership, "owner");
      await exported(ws, u, "2026-01-20T00:00:00Z");
      await exported(ws, u, "2026-01-27T00:00:00Z");
    }
    // E: historical delivery inserted before enrolment -> no evidence row.
    {
      const ws = await workspace(); const u = await user("e");
      await member(ws, u, "owner");
      await exported(ws, u, "2026-01-05T00:00:00Z");
      await enroll("e", u);
    }
    // F: an evidence row that exists and says viewer -> not an owner completion.
    {
      const ws = await workspace(); const u = await user("f");
      const membership = await member(ws, u, "viewer");
      await enroll("f", u);
      await draftAttempt(ws, await action(ws), u, "2026-01-06T00:00:00Z");
      await exported(ws, u, "2026-01-10T00:00:00Z");
      await setRole(membership, "owner");
    }
    // G: demo workspace evidence is excluded from pilot measurement.
    {
      const ws = await workspace(true); const u = await user("g");
      await member(ws, u, "owner"); await enroll("g", u);
      await draftAttempt(ws, await action(ws), u, "2026-01-06T00:00:00Z");
      await exported(ws, u, "2026-01-10T00:00:00Z");
    }
    // H: both deliveries are outside the 30-day window, so neither is a
    // qualifying completion even though one is before the as-of instant.
    {
      const ws = await workspace(); const u = await user("h");
      const membership = await member(ws, u, "owner");
      await enroll("h", u);
      const actionId = await action(ws);
      await draftAttempt(ws, actionId, u, "2026-01-02T00:00:00Z", { source: "assistant" });
      await draftAttempt(ws, actionId, u, "2026-01-03T00:00:00Z");
      await draftAttempt(ws, actionId, u, "2026-01-04T00:00:00Z");
      await setRole(membership, "manager");
      await exported(ws, u, "2026-02-20T00:00:00Z");
      await exported(ws, u, "2026-02-27T00:00:00Z");
    }
    // I: withdrawn owner stays in the fixed gate denominator.
    {
      const ws = await workspace(); const u = await user("i");
      await member(ws, u, "owner");
      await enroll("i", u);
      await draftAttempt(ws, await action(ws), u, "2026-01-31T00:00:00Z");
      await runtime.query("UPDATE owner_pilot_enrollments SET status='withdrawn' WHERE owner_user_id=$1", [u]);
    }
    // J/K: assisted and contact-claimed owners are excluded from the gate.
    {
      const ws = await workspace(); const u = await user("j");
      await member(ws, u, "owner"); await enroll("j", u, { onboarding: "operator" });
      await enroll("k", await user("k"), { claim: "contact_preference" });
    }
    // L: a young non-HK owner counts only under the market exclusion.
    {
      await enroll("l", await user("l"), { market: "tw", enrolledAt: "2026-02-15T00:00:00Z" });
    }
    // M: enrolled after the as-of cut-off, so not matured at this as-of; its
    // post-as-of delivery must also be invisible to the bounded fact query.
    {
      const ws = await workspace(); const u = await user("m");
      await member(ws, u, "owner"); await enroll("m", u, { enrolledAt: "2026-02-15T00:00:00Z" });
      await draftAttempt(ws, await action(ws), u, "2026-03-02T00:00:00Z");
      await exported(ws, u, "2026-03-02T00:00:00Z");
    }
  }, 90_000);

  afterAll(async () => {
    await Promise.all([runtime?.end(), alternateDates?.end(), owner?.end()]);
    fixture?.stop();
  });

  const report = async (cohort = "pilot-bounds", asOf = AS_OF, week = WEEK, pool = runtime) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      return await collectPilotReport(client, { cohort, asOf, week });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  };

  it("only records a publish when the provider confirms delivery and the owner has scope", async () => {
    const ws = await workspace();
    const u = await user("publisher");
    await member(ws, u, "owner");
    const enrollment = await one<{ id: string }>(`INSERT INTO owner_pilot_enrollments
      (cohort,owner_code,owner_user_id,market,enrolled_at,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order)
      VALUES ('publish-test','publisher',$1,'hk',$2,'direct','none','staff_assigned','unknown','not_run') RETURNING id`, [u, ENROLLED]);
    const actionId = await action(ws);
    await runtime.query("INSERT INTO action_runs(workspace_id,action_id,agent_key,requested_by,created_at) VALUES ($1,$2,'review_reply_agent',$3,$4)", [ws, actionId, u, ENROLLED]);
    const version = await one<{ id: string }>(`INSERT INTO output_versions(workspace_id,action_id,version_no,body,author_type,approval_state)
      VALUES ($1,$2,1,'Thanks','user','approved') RETURNING id`, [ws, actionId]);
    const pending = await one<{ id: string }>(`INSERT INTO deliveries(workspace_id,version_id,mode,target_ref,state,counted,idempotency_key,created_by,created_at)
      VALUES ($1,$2,'publish','unique-review','publishing',false,gen_random_uuid()::text,$3,$4) RETURNING id`, [ws, version.id, u, ENROLLED]);
    const captured = () => runtime.query("SELECT event,action_id,actor_role_at_time,occurred_at FROM owner_pilot_actor_evidence WHERE enrollment_id=$1 ORDER BY occurred_at", [enrollment.id]);
    expect((await captured()).rows.map(row => row.event)).toEqual(["task_started"]);
    const confirmed = "2026-01-03T10:00:00.000Z";
    await runtime.query("UPDATE deliveries SET state='published',counted=true,verified_at=$2 WHERE id=$1", [pending.id, confirmed]);
    await runtime.query("UPDATE deliveries SET counted=true WHERE id=$1", [pending.id]);
    const events = (await captured()).rows;
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ event: "completion", action_id: actionId, actor_role_at_time: "owner", occurred_at: new Date(confirmed) });
    await expect(runtime.query("UPDATE owner_pilot_actor_evidence SET actor_role_at_time='manager' WHERE enrollment_id=$1", [enrollment.id])).rejects.toMatchObject({ code: "42501" });
  });

  it("keeps in-market delivery evidence after a replacement approval and excludes work in another market", async () => {
    const cohort = "pilot-market-and-approval";
    const hk = await workspace();
    const tw = await workspace();
    await runtime.query("UPDATE workspaces SET market='tw' WHERE id=$1", [tw]);
    const actor = await user("market-and-approval");
    await member(hk, actor, "owner");
    await member(tw, actor, "owner");

    const legacyAction = await action(hk);
    const legacy = await delivery(hk, legacyAction, actor, "2026-01-03T00:00:00Z");
    await runtime.query(`UPDATE output_versions SET approved_at='2026-01-02T16:00:00Z'
      WHERE id=(SELECT version_id FROM deliveries WHERE id=$1)`, [legacy]);
    const enrollment = await one<{ id: string }>(`INSERT INTO owner_pilot_enrollments
      (cohort,owner_code,owner_user_id,market,enrolled_at,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order)
      VALUES ($1,'market-owner',$2,'hk',$3,'direct','none','staff_assigned','unknown','not_run') RETURNING id`, [cohort, actor, ENROLLED]);
    const foreignAction = await action(tw);
    await draftAttempt(tw, foreignAction, actor, "2026-01-02T00:00:00Z");
    await delivery(tw, foreignAction, actor, "2026-01-03T00:00:00Z");
    await exported(tw, actor, "2026-01-18T00:00:00Z");
    const firstAction = await action(hk);
    await draftAttempt(hk, firstAction, actor, "2026-01-09T00:00:00Z");
    const first = await delivery(hk, firstAction, actor, "2026-01-10T00:00:00Z");
    const second = await exported(hk, actor, "2026-01-17T00:00:00Z");
    expect((await runtime.query(`SELECT workspace_id, event, delivery_id FROM owner_pilot_actor_evidence
      WHERE enrollment_id=$1 ORDER BY occurred_at`, [enrollment.id])).rows).toEqual([
      { workspace_id: hk, event: "task_started", delivery_id: null },
      { workspace_id: hk, event: "completion", delivery_id: first },
      { workspace_id: hk, event: "completion", delivery_id: second },
    ]);

    const snapshot = () => collectPilotReport(runtime, { cohort, asOf: new Date(AS_OF), week: WEEK });
    const baseline = await snapshot();
    expect(baseline.gate).toMatchObject({ selected: 1, numerator: 1, missingHistory: 1 });
    expect(baseline.owners[0]).toMatchObject({
      firstOwnerTaskStartedAt: "2026-01-09T00:00:00.000Z", firstCompletionAt: "2026-01-10T00:00:00.000Z",
      secondCompletionAt: "2026-01-17T00:00:00.000Z", knownOwnerCompletionCount: 2,
      otherRoleCompletionCount: 0, unknownQualifyingDeliveryCount: 1,
    });
    for (const actionId of [firstAction, legacyAction]) {
      const replacement = await one<{ id: string }>(`INSERT INTO output_versions
        (workspace_id,action_id,version_no,body,author_type,approval_state)
        VALUES ($1,$2,2,'Revised later','user','draft') RETURNING id`, [hk, actionId]);
      await runtime.query("SELECT approve_output_version($1,$2,null)", [replacement.id, actor]);
    }
    expect((await runtime.query(`SELECT v.approval_state FROM deliveries d JOIN output_versions v ON v.id=d.version_id
      WHERE d.id=ANY($1::uuid[])`, [[first, legacy]])).rows).toEqual([
      { approval_state: "superseded" }, { approval_state: "superseded" },
    ]);
    expect(await snapshot()).toEqual(baseline);
  });

  it("counts a later task with the same photo and a new objective, while revisions stay on the original task", async () => {
    const cohort = "pilot-photo-repeat";
    const ws = await workspace();
    const actor = await user("photo-repeat");
    await member(ws, actor, "owner");
    await importEnrollments(runtime, [{
      cohort, ownerCode: "photo-repeat", ownerUserId: actor, market: "hk", enrolledAt: "2026-01-01T00:00:00.000Z",
      status: null, acquisitionSource: "direct", onboardingHelp: "none", ownershipClaim: "staff_assigned",
      contactChannel: "in_person", experimentOrder: "not_run", emailArm: null, importBatch: null,
    }], true);
    const { id: photo } = await one<{ id: string }>(`INSERT INTO assets
      (workspace_id, kind, filename, storage_path, rights_status, created_at, rights_confirmed_at, uploaded_by)
      VALUES ($1,'image','lunch.jpg',$2,'approved',$3,$3,$4) RETURNING id`,
    [ws, `pilot/${randomUUID()}/lunch.jpg`, "2026-01-09T00:00:00Z", actor]);
    const tasks = actionMutationRepository(runtime);
    const createCaption = (objective: string) => tasks.createObjective({
      workspace_id: ws, location_id: null, template_key: "social-post", source: "owner_objective", source_finding_keys: [],
      title: { en: "Write an Instagram caption" }, summary: {}, evidence: { factType: "Recommended", detail: { en: objective } },
      priority: "medium", priority_score: 50, priority_factors: [], effort_minutes: 8,
      required_inputs: ["asset_or_text_only", "alt_text"], provided_inputs: {}, action_state: "needs_input",
      measurement_state: "not_eligible", capability: "Live", dedupe_key: objectiveDedupeKey(ws, null, "social-post", objective, photo),
    });
    const first = await createCaption("Share today's lunch");
    expect(first.created).toBe(true);
    await delivery(ws, first.id, actor, "2026-01-10T00:00:00Z");
    const replay = await createCaption("Share today's lunch");
    expect(replay).toEqual({ id: first.id, created: false });
    await delivery(ws, replay.id, actor, "2026-01-17T00:00:00Z");
    const snapshot = () => collectPilotReport(runtime, { cohort, asOf: new Date(AS_OF), week: WEEK });
    const revised = await snapshot();
    expect(revised.gate).toMatchObject({
      selected: 1, numerator: 0,
      withoutQualifyingRepeat: { firstDeliveryOnly: 0, sameTaskOnly: 1, differentTaskTooSoon: 0, taskHistoryUnavailable: 0 },
    });
    expect(revised.owners[0]).toMatchObject({ knownOwnerCompletionCount: 2, knownOwnerTaskCount: 1, secondCompletionAt: null, twoQualifyingDeliveries: false });

    const second = await createCaption("Invite people to try the lunch dish next week");
    expect(second.created).toBe(true);
    expect(second.id).not.toBe(first.id);
    await delivery(ws, second.id, actor, "2026-01-17T00:00:00Z");
    const repeated = await snapshot();
    expect(repeated.gate).toMatchObject({ selected: 1, numerator: 1 });
    expect(repeated.owners[0]).toMatchObject({ knownOwnerCompletionCount: 3, knownOwnerTaskCount: 2, secondCompletionAt: "2026-01-17T00:00:00.000Z", twoQualifyingDeliveries: true });
  });

  it("validates a CSV without writing, applies once, keeps the baseline and permits withdrawal", async () => {
    const ws = await workspace();
    const u = await user("import");
    await member(ws, u, "owner");
    const csv = `owner_code,owner_user_id,market,enrolled_at,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order\nshop01,${u},hk,${ENROLLED},partner,none,staff_assigned,in_person,not_run`;
    const rows = parseEnrollmentRows(parseCsv(csv).rows, { cohort: "csv-verified" });
    const saved = () => runtime.query("SELECT enrolled_at,status,email_arm,email_arm_assigned_at,updated_at FROM owner_pilot_enrollments WHERE cohort='csv-verified'");
    await importEnrollments(runtime, rows, false);
    expect((await saved()).rowCount).toBe(0);
    const imports = await Promise.all([importEnrollments(runtime, rows, true), importEnrollments(runtime, rows, true)]);
    expect(imports).toEqual(expect.arrayContaining([
      { cohort: "csv-verified", created: 1, updated: 0, unchanged: 0 },
      { cohort: "csv-verified", created: 0, updated: 0, unchanged: 1 },
    ]));
    expect((await saved()).rows[0]).toMatchObject({ email_arm: "not_run", email_arm_assigned_at: null });
    const assignment = [{ ...rows[0]!, emailArm: "control" as const }];
    expect(await importEnrollments(runtime, assignment, false, { preview: true })).toMatchObject({
      updated: 1, rows: [{ ownerCode: "shop01", outcome: "updated", status: "active", previousEmailArm: "not_run", emailArm: "control" }],
    });
    expect((await saved()).rows[0]).toMatchObject({ email_arm: "not_run", email_arm_assigned_at: null });
    expect(await importEnrollments(runtime, assignment, true)).toMatchObject({ updated: 1 });
    const baseline = (await saved()).rows[0];
    expect(baseline).toMatchObject({ email_arm: "control", email_arm_assigned_at: expect.any(Date) });
    expect(await importEnrollments(runtime, rows, false, { preview: true })).toMatchObject({
      unchanged: 1, rows: [{ ownerCode: "shop01", outcome: "unchanged", status: "active", previousEmailArm: "control", emailArm: "control" }],
    });
    expect(await importEnrollments(runtime, rows, true)).toMatchObject({ unchanged: 1 });
    expect((await saved()).rows[0]).toEqual(baseline);
    await expect(importEnrollments(runtime, [{ ...rows[0]!, enrolledAt: '2026-01-02T00:00:00.000Z' }], true)).rejects.toThrow();
    await expect(importEnrollments(runtime, [{ ...rows[0]!, cohort: 'wrong-market', market: 'tw' }], true)).rejects.toThrow();
    for (const emailArm of ["not_run", "weekly_email"]) {
      await expect(importEnrollments(runtime, [{ ...rows[0]!, emailArm }], true)).rejects.toThrow("email_arm_frozen:shop01");
    }
    const future = { ...assignment[0]!, cohort: "csv-assigned-at-enrolment", enrolledAt: "2099-01-01T00:00:00.000Z" };
    expect(await importEnrollments(runtime, [future], true)).toMatchObject({ created: 1 });
    expect(await one("SELECT email_arm, email_arm_assigned_at FROM owner_pilot_enrollments WHERE cohort=$1", [future.cohort])).toEqual({
      email_arm: "control", email_arm_assigned_at: new Date(future.enrolledAt),
    });
    await runtime.query("UPDATE workspaces SET is_internal=true WHERE id=$1", [ws]);
    const withdrawal = parseEnrollmentRows(parseCsv(csv.replace("experiment_order\n", "experiment_order,status\n") + ",withdrawn").rows, { cohort: "csv-verified" });
    expect(await importEnrollments(runtime, withdrawal, true)).toMatchObject({ updated: 1 });
    expect((await saved()).rows[0]).toMatchObject({ status: "withdrawn", enrolled_at: baseline.enrolled_at, email_arm: "control", email_arm_assigned_at: baseline.email_arm_assigned_at });
  });

  it("freezes the first 100 matured owners against concurrent backdated imports", async () => {
    const cohort = "frozen-denominator";
    await runtime.query(`
      WITH owners AS (
        INSERT INTO app_users(email)
        SELECT 'gate-owner-' || n || '@example.test' FROM generate_series(1, 100) n
        RETURNING id, email
      )
      INSERT INTO owner_pilot_enrollments (
        cohort, owner_code, owner_user_id, market, enrolled_at, acquisition_source,
        onboarding_help, ownership_claim, contact_channel, experiment_order
      )
      SELECT $1, split_part(email, '@', 1), id, 'hk',
             CASE WHEN email = 'gate-owner-100@example.test' THEN statement_timestamp() - interval '1 hour'
                  ELSE $2::timestamptz END,
             'direct', 'none', 'oauth_verified', 'whatsapp', 'not_run'
        FROM owners`, [cohort, ENROLLED]);
    const makeImport = async (code: string, when: string, help = "none") => {
      const u = await user(code);
      await member(await workspace(), u, "owner");
      const csv = `owner_code,owner_user_id,market,enrolled_at,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order\n${code},${u},hk,${when},direct,${help},staff_assigned,in_person,not_run`;
      return parseEnrollmentRows(parseCsv(csv).rows, { cohort });
    };
    const snapshot = async () => {
      const client = await runtime.connect();
      try {
        await client.query("BEGIN TRANSACTION READ ONLY");
        const { now } = (await client.query<{ now: Date }>("SELECT transaction_timestamp() AS now")).rows[0]!;
        return await collectPilotReport(client, { cohort, asOf: now, week: WEEK });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    expect((await snapshot()).gate).toMatchObject({ selected: 99, decision: "pending" });
    const cutoff = "2026-01-02T00:00:00Z";
    const [olderA, olderB] = await Promise.all([makeImport("older-a", cutoff), makeImport("older-b", cutoff)]);
    expect(await importEnrollments(runtime, olderA, false)).toMatchObject({ created: 1 });
    const raced = await Promise.allSettled([importEnrollments(runtime, olderA, true), importEnrollments(runtime, olderB, true)]);
    expect(raced.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const loser = raced[0]?.status === "rejected" ? olderA : olderB;
    const rejected = raced.find(result => result.status === "rejected");
    expect(rejected?.reason).toHaveProperty("message", `gate_denominator_frozen:${loser[0]!.ownerCode}`);
    const frozen = await snapshot();
    expect(frozen.gate).toMatchObject({ selected: 100, decision: "missed" });

    const backdated = [{ ...loser[0]!, enrolledAt: ENROLLED }];
    await expect(importEnrollments(alternateDates, backdated, false)).rejects.toThrow("gate_denominator_frozen");
    const later = await makeImport("later-owner", "2026-01-03T00:00:00Z");
    await expect(importEnrollments(runtime, [...later, ...backdated], true)).rejects.toThrow("gate_denominator_frozen");
    expect((await snapshot()).enrollment.total).toBe(frozen.enrollment.total);
    const assisted = await makeImport("earlier-assisted", ENROLLED, "operator");
    const candidatePreview = await importEnrollments(runtime, [...later, ...assisted], false, { preview: true });
    expect(candidatePreview.rows).toMatchObject([
      { ownerCode: "later-owner", outcome: "created", gateCriteria: "meets_criteria" },
      { ownerCode: "earlier-assisted", outcome: "created", gateCriteria: "assisted_or_unverified" },
    ]);
    expect((await snapshot()).enrollment.total).toBe(frozen.enrollment.total);
    expect(await importEnrollments(runtime, [...later, ...assisted], true)).toMatchObject({ created: 2 });
    const winner = raced[0]?.status === "fulfilled" ? olderA : olderB;
    expect(await importEnrollments(runtime, [{ ...winner[0]!, status: "withdrawn" }], true)).toMatchObject({ updated: 1 });
    const after = await snapshot();
    const selectedCodes = (report: Awaited<ReturnType<typeof snapshot>>) => report.owners.filter(o => o.gateSelected).map(o => o.ownerCode).sort();
    expect(selectedCodes(after)).toEqual(selectedCodes(frozen));
    expect(after.gate.exclusions).toMatchObject({ outsideFirst100: 1, assistedOrUnknown: 1, notMatured: 1 });
    expect(after.enrollment.withdrawn).toBe(1);
  });

  it("reports pending at 99 matured, missed at 39 of 100 and met at 40 of 100", async () => {
    const metCohort = "threshold-met";
    const missedCohort = "threshold-missed";
    const { rows: completingOwners } = await runtime.query<{ owner_user_id: string }>(`
      WITH numbered AS (
        SELECT n, 'threshold-owner-' || n AS code FROM generate_series(1, 101) n
      ), owners AS (
        INSERT INTO app_users(email, created_at)
        SELECT code || '@example.test', $1::timestamptz FROM numbered
        RETURNING id, email
      ), enrolled AS (
        INSERT INTO owner_pilot_enrollments (
          cohort, owner_code, owner_user_id, market, enrolled_at, acquisition_source,
          onboarding_help, ownership_claim, contact_channel, experiment_order
        )
        SELECT scenario.cohort, numbered.code, owners.id, 'hk', $1::timestamptz + CASE
                 WHEN scenario.cohort = $3 AND numbered.n = 40 THEN interval '3 days'
                 WHEN numbered.n = 101 THEN interval '2 days'
                 WHEN numbered.n = 100 THEN interval '1 day 1 microsecond'
                 ELSE interval '0 days'
               END,
               'direct', 'none', 'oauth_verified', 'whatsapp', 'not_run'
          FROM numbered
          JOIN owners ON owners.email = numbered.code || '@example.test'
          CROSS JOIN unnest(ARRAY[$2, $3]::text[]) AS scenario(cohort)
        RETURNING cohort, owner_code, owner_user_id
      )
      SELECT enrolled.owner_user_id FROM enrolled
      JOIN numbered ON numbered.code = enrolled.owner_code
      WHERE enrolled.cohort = $2 AND numbered.n <= 40`, [ENROLLED, metCohort, missedCohort]);

    // Both cohorts see the same deliveries. Owner 40 matures after the first 100 in the missed cohort.
    for (const { owner_user_id: userId } of completingOwners) {
      const ws = await workspace();
      await member(ws, userId, "owner");
      await exported(ws, userId, "2026-01-10T00:00:00Z");
      await exported(ws, userId, "2026-01-17T00:00:00Z");
    }

    const short = await report(metCohort, "2026-01-02T00:00:00Z");
    expect(short.gate.projectedFullDenominatorAt).toBeNull();
    expect(short.enrollment.total).toBe(99);
    expect(formatPilotText(short)).not.toContain("Projected full denominator");
    const pending = await report(metCohort, "2026-02-01T00:00:00Z", parseIsoWeek("2026-W05"));
    expect(pending.gate).toMatchObject({
      selected: 99, numerator: 40, decision: "pending", projectedFullDenominatorAt: "2026-02-01T00:00:00.000001Z",
    });
    expect(pending.owners.find(candidate => candidate.ownerCode === "threshold-owner-100")).toMatchObject({ gateRank: null, gateSelected: false });
    const exact = await report(metCohort, pending.gate.projectedFullDenominatorAt!);
    expect(exact.gate).toMatchObject({ selected: 100, numerator: 40, decision: "met", projectedFullDenominatorAt: null });
    const missed = await report(missedCohort);
    expect(missed.gate).toMatchObject({
      selected: 100, numerator: 39, rate: 0.39, decision: "missed", projectedFullDenominatorAt: null, exclusions: { outsideFirst100: 1 },
    });
    expect(missed.rollup.twoQualifyingDeliveries).toBe(40);
    expect(missed.owners.find(candidate => candidate.ownerCode === "threshold-owner-40")).toMatchObject({
      gateRank: 101, gateSelected: false, twoQualifyingDeliveries: true,
    });
    const met = await report(metCohort);
    expect(met.gate).toMatchObject({ selected: 100, numerator: 40, rate: 0.4, decision: "met", exclusions: { outsideFirst100: 1 } });

    const directory = await mkdtemp(join(tmpdir(), "pilot-acquisition-it-"));
    try {
      const file = join(directory, "private aggregate.json");
      await writeFile(file, JSON.stringify({ cohort: metCohort, asOf: AS_OF, market: "hk", currency: "HKD",
        channels: [{ source: "direct", sourceRef: "allocation-02", costsMatchSelectedGroup: true,
          invited: 125, accepted: 105, verified: 100, verificationFailures: 5,
          recruitmentMinutes: 200, onboardingMinutes: 100, observationMinutes: 60,
          spendHkd: 600, partnerFeesHkd: 0, hourlyRateHkd: 120 }] }));
      const run = (cutoff: string) => promisify(execFile)(process.execPath, [
        "--require", "./test/e2e/transport-guard.cjs", "--import", "tsx", "scripts/report/pilot.ts", "--cohort", metCohort,
        "--as-of", cutoff, "--week", WEEK.label, "--acquisition", file, "--json", "--pack", directory,
      ], { cwd: fileURLToPath(new URL("../../", import.meta.url)), windowsHide: true,
        env: { NODE_ENV: "test", SystemRoot: process.env.SystemRoot, DATABASE_URL: runtimeUrl,
          VALUE_REPORT_HOST: "127.0.0.1", VALUE_REPORT_DATABASE: fixture.databaseName } });
      const { stdout } = await run(AS_OF);
      const { gate, acquisition } = JSON.parse(stdout);
      expect(gate).toMatchObject({ selected: 100, numerator: 40, decision: "met" });
      expect(acquisition.channels).toMatchObject([
        { source: "direct", selected: 100, firstDeliveries: 40, qualifyingRepeats: 40,
          staffMinutesPerVerified: { value: 3 }, costHkdPerRepeat: { value: 30 }, staffMinutesPerRepeat: { value: 7.5 } },
        { source: "partner", selected: 0 }, { source: "unknown", selected: 0, costHkdPerRepeat: { value: null } },
      ]);
      const packPath = join(directory, `pilot-${metCohort}-${WEEK.label}-as-of-2026-03-01T00-00-00.000Z.md`);
      const original = await readFile(packPath, "utf8");
      expect(original).toContain("Staff minutes per verified owner 3.00. HKD per qualifying repeat 30.00.");
      expect(original).toContain("Staff minutes per qualifying repeat 7.50.");
      expect(original).toContain(acquisition.sha256);
      expect(original).toContain('--acquisition "$env:ACQUISITION_FILE"');
      expect(original).not.toContain(file);
      await expect(run(AS_OF)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("failed: exists") });
      await expect(run("2026-03-01T00:00:00.000001Z")).rejects.toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("acquisition_scope") });
      expect(await readFile(packPath, "utf8")).toBe(original);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }

    for (const result of [pending, missed, met]) {
      const { selected, decision, numerator, rate } = result.gate;
      const pack = renderPack({
        cohort: result.cohort, week: parseIsoWeek(result.week.label), asOf: result.asOf, generatedAt: new Date(AS_OF),
        target: { host: "127.0.0.1", database: fixture.databaseName, port: Number(new URL(runtimeUrl).port) },
      }, formatPilotText(result));
      expect(pack).toMatch(new RegExp(`^  Expansion threshold\\s+40 of 100\\s+${decision}(?: · [^\\n]+)?$`, "m"));
      if (decision === "pending") expect(pack).toMatch(/Projected full denominator\s+2026-02-01T00:00:00\.000001Z/);
      else expect(pack).not.toContain("Projected full denominator");
      expect(pack).toMatch(new RegExp(`^  Two qualifying deliveries\\s+${numerator} +rate ${rate!.toFixed(3).replace(".", "\\.")}$`, "m"));
      const gateQuery = /### Verify the G2 decision\n[\s\S]*?```sql\n([\s\S]*?)\n```/.exec(pack)?.[1];
      expect(gateQuery).toBeDefined();
      expect((await runtime.query(gateQuery!, [result.cohort, result.asOf])).rows).toEqual([
        { selected, numerator, rate, decision, week_activity: result.weekActivity, enrolled_total: result.enrollment.total, exclusions: result.gate.exclusions },
      ]);
    }
  });

  it("runs readiness, enrolment and the decision pack through the operator entry points", async () => {
    const cwd = fileURLToPath(new URL("../../", import.meta.url));
    const host = "127.0.0.1";
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      DATABASE_URL: runtimeUrl,
      DATABASE_URL_UNPOOLED: fixture.databaseUrl,
      NEON_AUTH_BASE_URL: "https://auth.example.test/auth",
      NEON_AUTH_COOKIE_SECRET: "a".repeat(32),
      APP_ORIGIN: "https://app.example.test",
      NEXT_PUBLIC_SITE_URL: "https://app.example.test",
      NEON_READINESS_HOST: host,
      NEON_READINESS_DATABASE: fixture.databaseName,
      VALUE_REPORT_HOST: host,
      VALUE_REPORT_DATABASE: fixture.databaseName,
      TZ: "America/Los_Angeles",
    };
    // The loopback PostgreSQL relay runs in this process. A synchronous child
    // would block the relay while waiting for the CLI that needs it.
    const execute = promisify(execFile);
    const run = (script: string, ...args: string[]) => execute(process.execPath, [
      "--require", "./test/e2e/transport-guard.cjs", "--import", "tsx", script, ...args,
    ], { cwd, env, timeout: 20_000, windowsHide: true });

    const readiness = await run("scripts/neon/readiness.ts");
    expect(JSON.parse(readiness.stdout)).toEqual({
      status: "ready", category: "ready", target: { host, database: fixture.databaseName },
    });

    const cohort = "pilot-cli";
    const ws = await workspace();
    const userId = await user("cli");
    await member(ws, userId, "owner");
    const newShop = await workspace();
    const newOwner = await user("cli-new");
    await member(newShop, newOwner, "owner");
    const directory = await mkdtemp(join(tmpdir(), "pilot-cli-it-"));
    try {
      const csv = join(directory, "owners.csv");
      await writeFile(csv, [
        "owner_code,owner_user_id,market,enrolled_at,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order",
        `shop-cli,${userId},hk,${ENROLLED},direct,none,staff_assigned,in_person,not_run`,
        `shop-cli-new,${newOwner},hk,2026-02-22T00:00:00Z,partner,none,staff_assigned,in_person,not_run`,
      ].join("\n"), "utf8");
      const count = async () => (await one<{ n: number }>(
        "SELECT count(*)::int AS n FROM owner_pilot_enrollments WHERE cohort=$1", [cohort],
      )).n;
      const enrol = (...args: string[]) => run("scripts/report/pilot-enroll.ts", "--cohort", cohort, "--file", csv, ...args);
      const rejectedCsv = join(directory, "invalid-owners.csv");
      const [header, first, second] = (await readFile(csv, "utf8")).split("\n");
      await writeFile(rejectedCsv, [header, first, "", second!.replace(",hk,", ",unknown-market,")].join("\r\n"), "utf8");
      await expect(enrol("--file", rejectedCsv, "--preview")).rejects.toMatchObject({
        code: 1, stdout: "", stderr: "report:pilot-enroll failed: row 4: market\n",
      });
      await writeFile(rejectedCsv, [header, first, "", second!.replace(",hk,", ",tw,")].join("\r\n"), "utf8");
      for (const mode of ["--preview", "--apply"]) {
        await expect(enrol("--file", rejectedCsv, mode)).rejects.toMatchObject({
          code: 1, stdout: "", stderr: "report:pilot-enroll failed: row 4: owner_not_verified\n",
        });
      }
      // This malformed field previously normalized to a valid market and could reach a write.
      await writeFile(rejectedCsv, [header, first, "", second!.replace(",hk,", ',"h"k,')].join("\r\n"), "utf8");
      for (const mode of ["--preview", "--apply"]) {
        await expect(enrol("--file", rejectedCsv, mode)).rejects.toMatchObject({
          code: 1, stdout: "", stderr: "report:pilot-enroll failed: row 4: csv_quote\n",
        });
      }
      const parsed = parseEnrollmentRows(parseCsv(await readFile(csv, "utf8")).rows, { cohort });
      await expect(importEnrollments(runtime, parsed, true, { expectedDatabase: "another-fixture" }))
        .rejects.toMatchObject({ category: "target" });
      expect(await count()).toBe(0);
      expect((await enrol()).stdout).toContain("no rows written");
      const preview = await enrol("--preview");
      expect(JSON.parse(preview.stdout)).toEqual({
        mode: "dry_run", cohort, created: 2, updated: 0, unchanged: 0, withdrawals: 0,
        target: { host, database: fixture.databaseName },
        newEmailAssignments: { weekly_email: 0, control: 0 },
        rows: ["shop-cli", "shop-cli-new"].map((ownerCode, index) => ({
          ownerCode, sourceLine: index + 2, outcome: "created", changedFields: [], previousStatus: null, status: "active",
          previousEmailArm: null, emailArm: "not_run", gateCriteria: "meets_criteria",
        })),
      });
      expect(preview.stdout).not.toContain(userId);
      expect(preview.stdout).not.toContain(newOwner);
      expect(preview.stdout).not.toContain("postgresql://");
      await expect(enrol("--preview", "--apply")).rejects.toMatchObject({
        code: 1, stderr: "report:pilot-enroll failed: preview_requires_dry_run\n",
      });
      expect(await count()).toBe(0);
      const applied = await enrol("--apply");
      expect(applied.stdout).toContain("created=2 updated=0 unchanged=0");
      expect(applied.stdout).toContain(`target_host=${host} target_database=${fixture.databaseName}`);
      expect((await enrol("--apply")).stdout).toContain("created=0 updated=0 unchanged=2");
      expect(await count()).toBe(2);
      await exported(ws, userId, "2026-01-10T00:00:00Z");
      await exported(ws, userId, "2026-01-17T00:00:00Z");
      await exported(newShop, newOwner, "2026-02-24T00:00:00.000001Z");

      const readReport = (cutoff: string, ...args: string[]) => run("scripts/report/pilot.ts", "--cohort", cohort,
        "--week", WEEK.label, "--as-of", cutoff, ...args);
      const empty = await readReport("2025-12-31T23:59:59Z", "--json", "--pack", directory);
      expect(JSON.parse(empty.stdout)).toMatchObject({
        cohort, weekActivity: null, enrollment: { total: 0 }, owners: [], emailExperiment: [],
        gate: { decision: "pending", denominator: 0, rate: null, medianHoursToFirstCompletion: null },
      });
      const emptyPack = await readFile(join(directory, `pilot-${cohort}-${WEEK.label}-as-of-2025-12-31T23-59-59.000Z.md`), "utf8");
      expect(emptyPack).toContain("pending · no enrolments through this cutoff");
      expect(emptyPack).toContain("The as-of cutoff precedes the start of this week.");
      expect(emptyPack).toMatch(/Additional eligible enrolments\s+100\s/);
      expect(emptyPack).toMatch(/Two qualifying deliveries\s+0\s+rate —/);
      expect(emptyPack).toContain("## Source queries");
      expect(emptyPack).not.toContain("shop-cli-new");
      await expect(readReport("2026-03-01T08:00:00")).rejects.toMatchObject({ code: 1, stderr: "report:pilot failed: configuration\n" });
      await expect(readReport("2099-01-01T00:00:00Z", "--json", "--pack", directory)).rejects.toMatchObject({
        code: 1, stdout: "", stderr: "report:pilot failed: future_cutoff\n",
      });
      await expect(readFile(join(directory, `pilot-${cohort}-${WEEK.label}-as-of-2099-01-01T00-00-00.000Z.md`)))
        .rejects.toMatchObject({ code: "ENOENT" });
      const report = await readReport("2026-03-01T08:00:00+08:00", "--pack", directory);
      expect(report.stdout).toMatch(/Selected denominator\s+1\s+withdrawn/);
      expect(report.stdout).toMatch(/Eligible HK enrolments\s+2\s/);
      expect(report.stdout).toMatch(/Matured eligible owners\s+1\s/);
      expect(report.stdout).toMatch(/Additional eligible enrolments\s+98\s/);
      expect(report.stdout).toMatch(/Two qualifying deliveries\s+1\s+rate 1\.000/);
      const path = join(directory, `pilot-${cohort}-${WEEK.label}-as-of-2026-03-01T00-00-00.000Z.md`);
      expect(report.stderr).toContain(`pack: ${path}`);
      const pack = await readFile(path, "utf8");
      expect(pack).toContain(report.stdout.trimEnd());
      const sourceSection = pack.split("GATE DELIVERY BY ACQUISITION SOURCE\n")[1]?.split("\n\n")[0];
      expect(sourceSection).toMatch(/direct\s+1 owner\s+first 1\/1, two 1\/1, unknown 0/);
      expect(sourceSection).toMatch(/partner\s+0 owners\s+first —, two —, unknown 0/);
      expect(pack).toContain("| Cutoff status | Snapshot before week close |");
      const targetPort = new URL(runtimeUrl).port;
      expect(pack).toContain(`database \`${fixture.databaseName}\` on host \`${host}\`, port \`${targetPort}\``);
      expect(pack).not.toContain("postgresql://");
      expect(pack).not.toContain(userId);
      expect(pack).toMatch(/First delivery before maturity\s+1\/1/);
      expect(pack).toMatch(/Qualifying repeat before maturity\s+0\/1/);
      expect(pack).toContain("All queries bind `$1` to cohort `pilot-cli` and `$2` to the cutoff `2026-03-01T00:00:00.000Z`");
      const statements = [...pack.matchAll(/```sql\n([\s\S]*?)\n```/g)].map(match => match[1]!);
      expect(statements).toHaveLength(3);
      const client = await runtime.connect();
      try {
        await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const parameters = [cohort, new Date(AS_OF)];
        const outcomes = await client.query(statements[0]!, parameters);
        expect(outcomes.rows).toMatchObject([
          { owner_code: "shop-cli", known_owner_completion_count: 2, known_owner_task_count: 2, repeat_window_available: true, gate_rank: "1" },
          { owner_code: "shop-cli-new", known_owner_completion_count: 1, known_owner_task_count: 1, repeat_window_available: true, gate_rank: null },
        ]);
        const replay = summarizePilotRows(outcomes.rows, { cohort, asOf: AS_OF, week: WEEK });
        expect(replay.weekActivity).toEqual({ enrolled: 0, firstOwnerDeliveries: 1, qualifyingRepeats: 0, eligibleHkMatured: 0 });
        expect(formatPilotText(replay).split("GATE DELIVERY BY ACQUISITION SOURCE\n")[1]?.split("\n\n")[0]).toBe(sourceSection);
        const gate = await client.query(statements[2]!, parameters);
        expect(gate.rows).toEqual([{
          selected: 1, numerator: 1, rate: 1, decision: "pending", week_activity: replay.weekActivity,
          enrolled_total: 2, exclusions: { notHk: 0, assistedOrUnknown: 0, notMatured: 1, outsideFirst100: 0 },
        }]);
        const noEnrolments = {
          selected: 0, numerator: 0, rate: null, decision: "pending", enrolled_total: 0,
          exclusions: { notHk: 0, assistedOrUnknown: 0, notMatured: 0, outsideFirst100: 0 },
        };
        const emptyGate = await client.query(statements[2]!, [cohort, "2025-12-31T23:59:59Z"]);
        expect(emptyGate.rows).toEqual([{ ...noEnrolments, week_activity: null }]);
        const emptyCohort = await client.query(statements[2]!, ["empty-cohort", AS_OF]);
        expect(emptyCohort.rows).toEqual([{
          ...noEnrolments, week_activity: { enrolled: 0, firstOwnerDeliveries: 0, qualifyingRepeats: 0, eligibleHkMatured: 0 },
        }]);
        const mail = await client.query(statements[1]!, parameters);
        expect(mail.rows).toEqual([{
          arm: "not_run", owners: 2, opted_in: 0, opted_in_with_task: 0, recorded_rows: 0, without_terminal_outcome: 0, holds_by_timing: {}, outcomes: {},
        }]);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }

      const detail = await readReport(AS_OF, "--json", "--pack", directory, "--force");
      const detailJson = JSON.parse(detail.stdout);
      expect(detailJson.gate.byAcquisitionSource).toEqual([
        { key: "direct", enrolled: 1, firstCompletionOwner: 1, twoQualifyingDeliveries: 1, unknownHistory: 0 },
        { key: "partner", enrolled: 0, firstCompletionOwner: 0, twoQualifyingDeliveries: 0, unknownHistory: 0 },
        { key: "unknown", enrolled: 0, firstCompletionOwner: 0, twoQualifyingDeliveries: 0, unknownHistory: 0 },
      ]);
      expect(detailJson.owners).toEqual(expect.arrayContaining([expect.objectContaining({
        ownerCode: "shop-cli-new", matured30d: false, firstCompletionAt: "2026-02-24T00:00:00.000001Z",
      })]));
      const packFromJsonRun = await readFile(path, "utf8");
      expect(packFromJsonRun).toContain(report.stdout.trimEnd());
      expect(packFromJsonRun).not.toContain("shop-cli-new");
      expect(packFromJsonRun).not.toContain(newOwner);

      await exported(newShop, newOwner, "2026-03-01T15:59:59.999999Z");
      await exported(newShop, newOwner, "2026-03-01T16:00:00.000000Z");
      const weekly = await run("scripts/report/pilot.ts", "--cohort", cohort, "--week", WEEK.label, "--json", "--pack", directory);
      const weeklyPath = join(directory, `pilot-${cohort}-${WEEK.label}.md`);
      expect(weekly.stderr).toContain(`pack: ${weeklyPath}`);
      const weeklyJson = JSON.parse(weekly.stdout);
      expect(weeklyJson.asOf).toBe("2026-03-01T15:59:59.999999Z");
      expect(weeklyJson.owners).toContainEqual(expect.objectContaining({ ownerCode: "shop-cli-new", knownOwnerCompletionCount: 2 }));
      const weeklyPack = await readFile(weeklyPath, "utf8");
      expect(weeklyPack).toContain("| Cutoff status | Week-close report |");
      expect(weeklyJson.weekActivity).toEqual({ enrolled: 0, firstOwnerDeliveries: 1, qualifyingRepeats: 0, eligibleHkMatured: 0 });
      expect(weeklyPack).toMatch(/ACTIVITY DURING THE NAMED WEEK[\s\S]*First qualifying deliveries\s+1\s+owners across the cohort/);
      expect(await readFile(path, "utf8")).toBe(packFromJsonRun);
      const replayCutoff = /--as-of (\S+)/.exec(weeklyPack)?.[1];
      expect(replayCutoff).toBe(weeklyJson.asOf);
      const replayPort = /--target-port (\d+)/.exec(weeklyPack)?.[1];
      expect(replayPort).toBe(targetPort);
      expect(JSON.parse((await readReport(replayCutoff!, "--target-port", replayPort!, "--json")).stdout)).toEqual(weeklyJson);
      const wrongPort = replayPort === "5432" ? "5433" : "5432";
      await expect(readReport(replayCutoff!, "--target-port", wrongPort, "--json", "--pack", directory, "--force"))
        .rejects.toMatchObject({ code: 1, stdout: "", stderr: "report:pilot failed: target\n" });
      expect(await readFile(weeklyPath, "utf8")).toBe(weeklyPack);

      const withdrawnCsv = join(directory, "withdrawn.csv");
      await writeFile(withdrawnCsv, `${header},status\n${first},withdrawn\n${second},\n`, "utf8");
      const withdrawnState = () => one("SELECT status, updated_at FROM owner_pilot_enrollments WHERE cohort=$1 AND owner_user_id=$2", [cohort, userId]);
      const beforeWithdrawal = await withdrawnState();
      const withdrawalPreview = JSON.parse((await enrol("--file", withdrawnCsv, "--preview")).stdout);
      expect(withdrawalPreview).toMatchObject({ created: 0, updated: 1, unchanged: 1, withdrawals: 1, rows: [
        { ownerCode: "shop-cli", previousStatus: "active", status: "withdrawn", outcome: "updated", changedFields: ["status"] },
        { ownerCode: "shop-cli-new", previousStatus: "active", status: "active", outcome: "unchanged", changedFields: [] },
      ] });
      expect(await withdrawnState()).toEqual(beforeWithdrawal);
      expect((await enrol("--file", withdrawnCsv, "--apply")).stdout).toContain("created=0 updated=1 unchanged=1");
      const afterWithdrawal = await withdrawnState();
      const baselineReplay = JSON.parse((await enrol("--preview")).stdout);
      expect(baselineReplay).toMatchObject({ created: 0, updated: 0, unchanged: 2, withdrawals: 0, rows: [
        { ownerCode: "shop-cli", previousStatus: "withdrawn", status: "withdrawn", outcome: "unchanged" },
        { ownerCode: "shop-cli-new", previousStatus: "active", status: "active", outcome: "unchanged" },
      ] });
      expect((await enrol("--apply")).stdout).toContain("created=0 updated=0 unchanged=2");
      await writeFile(withdrawnCsv, `${header},status\n${first},\n`, "utf8");
      expect((await enrol("--file", withdrawnCsv, "--apply")).stdout).toContain("created=0 updated=0 unchanged=1");
      await writeFile(withdrawnCsv, `${header},status\n${first},active\n`, "utf8");
      for (const mode of ["--preview", "--apply"]) {
        await expect(enrol("--file", withdrawnCsv, mode)).rejects.toMatchObject({
          code: 1, stdout: "", stderr: "report:pilot-enroll failed: row 2: withdrawal_is_final\n",
        });
      }
      expect(await withdrawnState()).toEqual(afterWithdrawal);
      await runtime.query("UPDATE workspace_members SET mail_weekly_task=true WHERE user_id=$1", [newOwner]);
      const rerun = JSON.parse((await readReport(replayCutoff!, "--json")).stdout);
      expect(rerun.asOf).toBe(weeklyJson.asOf);
      expect(rerun.gate).toEqual(weeklyJson.gate);
      expect(rerun.enrollment).toMatchObject({ total: 2, active: 1, withdrawn: 1 });
      expect(rerun.emailExperiment).toMatchObject([{ arm: "not_run", owners: 2, optedIn: 1, recordedRows: 0 }]);
      const duplicate = await readReport(replayCutoff!, "--json", "--pack", directory).catch((error: unknown) => error);
      expect(duplicate).toMatchObject({
        code: 1,
        stdout: expect.any(String),
        stderr: "report:pilot failed: exists\nOpen the existing pack or use another directory for the new copy.\n",
      });
      expect(JSON.parse((duplicate as { stdout: string }).stdout)).toEqual(rerun);
      expect(await readFile(weeklyPath, "utf8")).toBe(weeklyPack);

      const missingDirectory = join(directory, "missing-destination");
      await expect(readReport(replayCutoff!, "--pack", missingDirectory)).rejects.toMatchObject({
        code: 1,
        stderr: "report:pilot failed: directory_missing\nChoose an existing directory for --pack.\n",
      });
      await expect(readFile(missingDirectory)).rejects.toMatchObject({ code: "ENOENT" });

      const controlOwner = await user("cli-control");
      await member(await workspace(), controlOwner, "owner");
      const assignmentsCsv = join(directory, "assignments.csv");
      await writeFile(assignmentsCsv, [
        `${header},email_arm`,
        `${first},`,
        `${second},weekly_email`,
        `shop-cli-control,${controlOwner},hk,${ENROLLED},direct,none,staff_assigned,in_person,not_run,control`,
      ].join("\n"), "utf8");
      const readAssignments = async () => (await runtime.query(`
        SELECT owner_code, email_arm, email_arm_assigned_at
        FROM owner_pilot_enrollments WHERE cohort=$1 ORDER BY owner_code`, [cohort])).rows;
      const beforeAssignments = await readAssignments();
      const assignments = (...args: string[]) => enrol("--file", assignmentsCsv, ...args);
      const proposed = JSON.parse((await assignments("--preview")).stdout);
      expect(proposed).toMatchObject({
        created: 1, updated: 1, unchanged: 1, withdrawals: 0,
        newEmailAssignments: { weekly_email: 1, control: 1 },
        rows: [
          { ownerCode: "shop-cli", status: "withdrawn", previousEmailArm: "not_run", emailArm: "not_run" },
          { ownerCode: "shop-cli-new", previousEmailArm: "not_run", emailArm: "weekly_email", changedFields: ["email_arm"] },
          { ownerCode: "shop-cli-control", previousEmailArm: null, emailArm: "control" },
        ],
      });
      expect(await readAssignments()).toEqual(beforeAssignments);
      expect((await assignments("--apply")).stdout).toContain("created=1 updated=1 unchanged=1");
      const appliedAssignments = await readAssignments();
      expect(appliedAssignments).toEqual([
        { owner_code: "shop-cli", email_arm: "not_run", email_arm_assigned_at: null },
        { owner_code: "shop-cli-control", email_arm: "control", email_arm_assigned_at: expect.any(Date) },
        { owner_code: "shop-cli-new", email_arm: "weekly_email", email_arm_assigned_at: expect.any(Date) },
      ]);
      expect(JSON.parse((await assignments("--preview")).stdout)).toMatchObject({
        created: 0, updated: 0, unchanged: 3, newEmailAssignments: { weekly_email: 0, control: 0 },
      });
      expect((await assignments("--apply")).stdout).toContain("created=0 updated=0 unchanged=3");
      expect(await readAssignments()).toEqual(appliedAssignments);

      const metadataCsv = join(directory, "metadata.csv");
      const batch = "private-batch-fixture";
      const readMetadata = () => one("SELECT contact_channel, import_batch, updated_at FROM owner_pilot_enrollments WHERE cohort=$1 AND owner_user_id=$2", [cohort, newOwner]);
      const beforeMetadata = await readMetadata();
      const newContact = second!.replace(",in_person,", ",whatsapp,");
      await writeFile(metadataCsv, [`${header},import_batch`, "", `${newContact},${batch}`].join("\r\n"), "utf8");
      const metadata = (...args: string[]) => enrol("--file", metadataCsv, ...args);
      const metadataPreview = await metadata("--preview");
      expect(JSON.parse(metadataPreview.stdout)).toMatchObject({ created: 0, updated: 1, unchanged: 0, rows: [
        { ownerCode: "shop-cli-new", sourceLine: 3, outcome: "updated", changedFields: ["contact_channel", "import_batch"] },
      ] });
      expect(metadataPreview.stdout).not.toContain(batch);
      expect(metadataPreview.stdout).not.toContain(newOwner);
      expect(await readMetadata()).toEqual(beforeMetadata);
      expect((await metadata("--apply")).stdout).toContain("created=0 updated=1 unchanged=0");
      const appliedMetadata = await readMetadata();
      expect(appliedMetadata).toMatchObject({ contact_channel: "whatsapp", import_batch: batch });
      await writeFile(metadataCsv, [header, "", newContact].join("\r\n"), "utf8");
      expect(JSON.parse((await metadata("--preview")).stdout)).toMatchObject({ created: 0, updated: 0, unchanged: 1, rows: [
        { sourceLine: 3, changedFields: [] },
      ] });
      expect((await metadata("--apply")).stdout).toContain("created=0 updated=0 unchanged=1");
      expect(await readMetadata()).toEqual(appliedMetadata);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 90_000);

  it("uses exactly the 7-day and 30-day boundaries for two qualifying deliveries", async () => {
    const result = await report();
    const byCode = Object.fromEntries(result.owners.map(entry => [entry.ownerCode.slice("owner-".length), entry]));
    expect(byCode.a!.twoQualifyingDeliveries).toBe(true);
    expect(byCode.b!.twoQualifyingDeliveries).toBe(false);
    expect(byCode.c!.twoQualifyingDeliveries).toBe(false);
    expect(byCode.h!.twoQualifyingDeliveries).toBe(false);
    expect(byCode.b!.knownOwnerTaskCount).toBe(2);
    expect(byCode.c!.knownOwnerTaskCount).toBe(1);
    expect(result.gate).toMatchObject({
      numerator: 2, denominator: 9, firstCompletionOwner: 4, medianHoursToFirstCompletion: 216,
      withoutQualifyingRepeat: { firstDeliveryOnly: 1, sameTaskOnly: 0, differentTaskTooSoon: 1, taskHistoryUnavailable: 0 },
    });
  });

  it("detects the last microsecond that allows a qualifying repeat", async () => {
    const cohort = "pilot-repeat-window";
    for (const { code, first, second } of [
      { code: "just-in-time", first: "2026-01-23T23:59:59.999999Z", second: "2026-01-30T23:59:59.999999Z" },
      { code: "exact-boundary", first: "2026-01-24T00:00:00.000000Z", second: "2026-01-31T00:00:00.000000Z" },
    ]) {
      const ws = await workspace();
      const actor = await user(code);
      await member(ws, actor, "owner");
      await importEnrollments(runtime, [{
        cohort, ownerCode: code, ownerUserId: actor, market: "hk", enrolledAt: "2026-01-01T00:00:00.000Z",
        status: null, acquisitionSource: "direct", onboardingHelp: "none", ownershipClaim: "staff_assigned",
        contactChannel: "in_person", experimentOrder: "not_run", emailArm: null, importBatch: null,
      }], true);
      await exported(ws, actor, first);
      await exported(ws, actor, second);
    }

    const eventWeek = parseIsoWeek("2026-W05");
    const early = await report(cohort, "2026-01-30T23:59:59.999999Z", eventWeek);
    expect(early.gate).toMatchObject({ selected: 0, numerator: 0, repeatWindowAfterFirst: { available: 0, closed: 0, unknown: 0 } });
    expect(early.rollup).toMatchObject({ earlyFirstCompletionOwner: 2, earlyTwoQualifyingDeliveries: 1, twoQualifyingDeliveries: 0 });
    expect(early.weekActivity).toEqual({ enrolled: 0, firstOwnerDeliveries: 0, qualifyingRepeats: 1, eligibleHkMatured: 0 });
    const matured = await report(cohort, "2026-01-31T00:00:00.000000Z", eventWeek);
    expect(matured.rollup).toMatchObject({ earlyFirstCompletionOwner: 0, earlyTwoQualifyingDeliveries: 0, twoQualifyingDeliveries: 1 });
    expect(matured.weekActivity).toEqual({ enrolled: 0, firstOwnerDeliveries: 0, qualifyingRepeats: 1, eligibleHkMatured: 2 });
    const pack = renderPack({
      cohort, week: eventWeek, asOf: early.asOf, generatedAt: new Date(AS_OF),
      target: { host: "127.0.0.1", database: fixture.databaseName, port: Number(new URL(runtimeUrl).port) },
    }, formatPilotText(early));
    const gateQuery = /### Verify the G2 decision\n[\s\S]*?```sql\n([\s\S]*?)\n```/.exec(pack)?.[1];
    expect(gateQuery).toBeDefined();
    for (const result of [early, matured]) {
      const replay = await alternateDates.query(gateQuery!, [cohort, result.asOf]);
      expect(replay.rows).toMatchObject([{ week_activity: result.weekActivity }]);
    }
    const byCode = Object.fromEntries(matured.owners.map(entry => [entry.ownerCode, entry]));
    expect(byCode["just-in-time"]).toMatchObject({
      firstCompletionAt: "2026-01-23T23:59:59.999999Z", secondCompletionAt: "2026-01-30T23:59:59.999999Z",
      repeatWindowAvailable: true, twoQualifyingDeliveries: true,
    });
    expect(byCode["exact-boundary"]).toMatchObject({
      firstCompletionAt: "2026-01-24T00:00:00.000Z", secondCompletionAt: null,
      repeatWindowAvailable: false, twoQualifyingDeliveries: false, knownOwnerCompletionCount: 1,
    });
    expect(matured.gate).toMatchObject({ selected: 2, firstCompletionOwner: 2, numerator: 1 });
    expect(matured.gate.repeatWindowAfterFirst).toEqual({ available: 1, closed: 1, unknown: 0 });
    expect(formatPilotText(matured)).toMatch(/First delivery left no repeat window\s+1\s+the 168-hour mark was at or after day 30/);
  });

  it("keeps elapsed maturity and repeat boundaries across DST and a non-ISO DateStyle", async () => {
    const cohort = "pilot-session-dates";
    const ws = await workspace();
    const actor = await user("session-dates");
    await member(ws, actor, "owner");
    const enrollment = parseEnrollmentRows(parseCsv([
      PILOT_ENROLLMENT_HEADERS.join(","),
      `shop-dates,${actor},hk,2026-02-15T10:15:00Z,direct,none,staff_assigned,in_person,not_run`,
    ].join("\n")).rows, { cohort });
    await importEnrollments(runtime, enrollment, true);
    expect((await alternateDates.query("SHOW DateStyle")).rows).toEqual([{ DateStyle: "German, DMY" }]);
    expect((await alternateDates.query("SHOW TimeZone")).rows).toEqual([{ TimeZone: "America/Los_Angeles" }]);
    expect(await importEnrollments(alternateDates, enrollment, false)).toMatchObject({ unchanged: 1 });

    const task = await action(ws);
    await draftAttempt(ws, task, actor, "2026-03-06T08:00:00Z");
    await delivery(ws, task, actor, "2026-03-06T08:30:00Z");
    await exported(ws, actor, "2026-03-13T08:29:59.999999Z");
    await exported(ws, actor, "2026-03-13T08:30:00Z");
    await exported(ws, actor, "2026-03-17T10:15:00Z");
    const week = parseIsoWeek("2026-W12");
    const tooEarly = await report(cohort, "2026-03-13T08:29:59.999999Z", week, alternateDates);
    expect(tooEarly.owners[0]).toMatchObject({ knownOwnerCompletionCount: 2, twoQualifyingDeliveries: false });
    const beforeMaturity = await report(cohort, "2026-03-17T10:14:59.999999Z", week, alternateDates);
    expect(beforeMaturity.gate.selected).toBe(0);
    expect(beforeMaturity.weekActivity?.eligibleHkMatured).toBe(0);
    const matured = await report(cohort, "2026-03-17T10:15:00Z", week, alternateDates);
    expect(matured).toEqual(await report(cohort, "2026-03-17T10:15:00Z", week));
    expect(matured.gate).toMatchObject({ selected: 1, numerator: 1 });
    expect(matured.weekActivity?.eligibleHkMatured).toBe(1);
    expect(matured.owners[0]).toMatchObject({
      enrolledAt: "2026-02-15T10:15:00.000Z", firstOwnerTaskStartedAt: "2026-03-06T08:00:00.000Z",
      firstCompletionAt: "2026-03-06T08:30:00.000Z", secondCompletionAt: "2026-03-13T08:30:00.000Z",
      knownOwnerCompletionCount: 3,
    });
  });

  it("uses the first owner-role task attempt without changing delivery qualification", async () => {
    const result = await report();
    expect(result.gate).toMatchObject({
      selected: 9, firstCompletionOwner: 4, attemptedWithoutDelivery: 1, noRecordedAttemptOrDelivery: 4, missingHistory: 1,
      withoutOwnerDelivery: { roleEvidenceMissing: 1, otherRoleDelivery: 1, ownerDraftOnly: 1, noRecordedDraftOrDelivery: 2 },
    });
    const byCode = Object.fromEntries(result.owners.map(entry => [entry.ownerCode, entry]));
    expect(byCode["owner-h"]).toMatchObject({ firstOwnerTaskStartedAt: "2026-01-03T00:00:00.000Z", firstCompletionAt: null });
    expect(byCode["owner-a"]).toMatchObject({ firstOwnerTaskStartedAt: null, firstCompletionAt: "2026-01-10T00:00:00.000Z" });
    for (const code of ["owner-f", "owner-g", "owner-i", "owner-m"]) {
      expect(byCode[code]!.firstOwnerTaskStartedAt).toBeNull();
    }
    expect(result.gate.byEmailArm).toContainEqual(expect.objectContaining({
      key: "not_run", enrolled: 9, firstCompletionOwner: 4, attemptedWithoutDelivery: 1, noRecordedAttemptOrDelivery: 4,
      withoutOwnerDelivery: result.gate.withoutOwnerDelivery,
    }));
    const summary = formatPilotText(result);
    const breakdown = /Delivery role evidence missing\s+1\n\s+Delivery in another role\s+1\n\s+Owner draft attempt only\s+1\n\s+No recorded draft or delivery\s+2/;
    const gateSection = summary.split("GATE — fixed, explicit denominator\n")[1]?.split("\n\n")[0];
    expect(gateSection).toMatch(breakdown);
    const armSection = summary.split("GATE DELIVERY BY EMAIL ARM\n")[1]?.split("\n\n")[0];
    expect(armSection?.split(/not_run\s+9 owners/)[1]).toMatch(breakdown);
  });

  it("selects a later owner completion after an earlier manager delivery", async () => {
    const result = await report();
    const d = result.owners.find(entry => entry.ownerCode === "owner-d")!;
    expect(d.firstCompletionAt).toBe("2026-01-20T00:00:00.000Z");
    expect(d.otherRoleCompletionCount).toBe(1);
    expect(d.twoQualifyingDeliveries).toBe(true);
  });

  it("separates unknown history and keeps the fixed denominator", async () => {
    const result = await report();
    const e = result.owners.find(entry => entry.ownerCode === "owner-e")!;
    expect(e.firstCompletionAt).toBeNull();
    expect(e.unknownQualifyingDeliveryCount).toBe(1);
    expect(result.gate.missingHistory).toBe(1);
    expect(result.gate.selected).toBe(result.gate.denominator);
    expect(result.enrollment.withdrawn).toBe(1);
    expect(result.rollup.withdrawnMatured).toBe(1);
  });

  it("excludes demo, viewer-role and post-as-of facts from successes", async () => {
    const result = await report();
    const f = result.owners.find(entry => entry.ownerCode === "owner-f")!;
    expect(f.firstCompletionAt).toBeNull();
    expect(f.otherRoleCompletionCount).toBe(1);
    const g = result.owners.find(entry => entry.ownerCode === "owner-g")!;
    expect(g.firstCompletionAt).toBeNull();
    expect(g.unknownQualifyingDeliveryCount).toBe(0);
    const h = result.owners.find(entry => entry.ownerCode === "owner-h")!;
    expect(h.firstCompletionAt).toBeNull();
    expect(h.twoQualifyingDeliveries).toBe(false);
    const m = result.owners.find(entry => entry.ownerCode === "owner-m")!;
    expect(m.firstCompletionAt).toBeNull();
    expect(m.unknownQualifyingDeliveryCount).toBe(0);
  });

  it("excludes assisted, contact-claimed, non-HK and young owners from the gate but rolls them up", async () => {
    const result = await report();
    expect(result.gate.exclusions).toEqual({ assistedOrUnknown: 2, notHk: 1, notMatured: 1, outsideFirst100: 0 });
    expect(result.gate.hkOnboardingOrOwnership).toEqual({ onboardingOnly: 1, ownershipOnly: 1, both: 0 });
    expect(result.enrollment.notYetMatured).toBe(2);
    const excluded = Object.values(result.gate.exclusions).reduce((total, count) => total + count, 0);
    expect(result.gate.selected + excluded).toBe(result.enrollment.total);
    expect(result.rollup.enrolled).toBe(13);

    const pack = renderPack({
      cohort: result.cohort, week: parseIsoWeek(result.week.label), asOf: result.asOf, generatedAt: new Date(AS_OF),
      target: { host: "127.0.0.1", database: fixture.databaseName, port: Number(new URL(runtimeUrl).port) },
    }, formatPilotText(result));
    const query = /### Verify the G2 decision\n[\s\S]*?```sql\n([\s\S]*?)\n```/.exec(pack)?.[1];
    expect(query).toBeDefined();
    const replay = await alternateDates.query(query!, [result.cohort, result.asOf]);
    expect(replay.rows).toMatchObject([{
      selected: result.gate.selected, enrolled_total: result.enrollment.total, exclusions: result.gate.exclusions,
    }]);
  });

  it("counts current real-shop opt-ins and matching tasks once per enrolled owner", async () => {
    const cohort = "pilot-mail-eligibility";
    const addOwner = async (code: string, ws: string) => {
      const userId = await user(code);
      await member(ws, userId, "owner");
      await runtime.query(`INSERT INTO owner_pilot_enrollments(
        cohort, owner_code, owner_user_id, market, enrolled_at, acquisition_source,
        onboarding_help, ownership_claim, contact_channel, experiment_order, email_arm
      ) VALUES ($1,$2,$3,'hk',$4,'direct','none','oauth_verified','email','not_run','weekly_email')`, [cohort, code, userId, ENROLLED]);
      await runtime.query("UPDATE workspace_members SET mail_weekly_task=true WHERE user_id=$1", [userId]);
      return userId;
    };
    const recommended = async (ws: string) => {
      const id = await action(ws);
      await runtime.query("UPDATE actions SET action_state='recommended' WHERE id=$1", [id]);
      return id;
    };
    const primary = await workspace();
    const ready = await addOwner("ready-owner", primary);
    await recommended(primary);
    const secondShop = await workspace();
    await member(secondShop, ready, "owner");
    await runtime.query("UPDATE workspace_members SET mail_weekly_task=true WHERE workspace_id=$1", [secondShop]);
    await recommended(secondShop);

    const scopedShop = await workspace();
    const quiet = await addOwner("quiet-owner", scopedShop);
    const delivered = await recommended(scopedShop);
    await delivery(scopedShop, delivered, quiet, "2026-01-09T00:00:00Z");
    const branch = await one<{ id: string }>("INSERT INTO locations(workspace_id,slug,name) VALUES($1,'north','North') RETURNING id", [scopedShop]);
    await runtime.query("UPDATE actions SET location_id=$2 WHERE workspace_id=$1", [scopedShop, branch.id]);
    await recommended(scopedShop);
    await runtime.query("UPDATE workspace_members SET location_scope=ARRAY[$2::uuid] WHERE workspace_id=$1", [scopedShop, branch.id]);

    const demoShop = await workspace(true);
    const demo = await addOwner("demo-owner", demoShop);
    await recommended(demoShop);
    const internalShop = await workspace();
    const internal = await addOwner("internal-owner", internalShop);
    await runtime.query("UPDATE workspaces SET is_internal=true WHERE id=$1", [internalShop]);
    await recommended(internalShop);
    const pendingShop = await workspace();
    const pending = await addOwner("pending-owner", pendingShop);
    await runtime.query("UPDATE workspace_members SET accepted_at=NULL WHERE workspace_id=$1", [pendingShop]);
    await recommended(pendingShop);

    const report = await collectPilotReport(runtime, { cohort, asOf: new Date(AS_OF), week: WEEK });
    expect(report.emailExperiment).toEqual([
      {
        arm: "weekly_email", owners: 5, optedIn: 2, optedInWithTask: 1, recordedRows: 0, withoutTerminalOutcome: 0, ...NO_MAIL, heldByReason: {},
        beforeAssignment: NO_TIMED_MAIL, unknownAssignmentTime: NO_TIMED_MAIL,
      },
    ]);
    const cohortIds = [ready, quiet, demo, internal, pending];
    const picker = await weeklyTaskRepository(runtime).optIns("2099-W01", 100);
    expect(picker.filter(row => cohortIds.includes(row.userId)).map(row => row.userId)).toEqual([ready]);
    expect(formatPilotText(report)).toContain("2 opted in (1 with a matching task), 0 sent, 0 held");
  });

  it("replays historical photo rights without treating rejection or other markets as approvals", async () => {
    const cohort = "pilot-photo-rights";
    const primary = await workspace();
    const demo = await workspace(true);
    const internal = await workspace();
    const taiwan = await workspace();
    await runtime.query("UPDATE workspaces SET is_internal=true WHERE id=$1", [internal]);
    await runtime.query("UPDATE workspaces SET market='tw' WHERE id=$1", [taiwan]);
    const owners = new Map<string, string>();
    for (const code of ["recorded", "unconfirmed", "legacy", "excluded", "prior-upload"]) {
      const id = await user(code);
      await runtime.query(`INSERT INTO owner_pilot_enrollments(
        cohort, owner_code, owner_user_id, market, enrolled_at, acquisition_source,
        onboarding_help, ownership_claim, contact_channel, experiment_order
      ) VALUES ($1,$2,$3,'hk',$4,'direct','none','staff_assigned','email','not_run')`, [cohort, code, id, ENROLLED]);
      owners.set(code, id);
    }
    const upload = async (shop: string, code: string, rights: "approved" | "rejected", decidedAt: string, kind = "image", createdAt = "2026-01-03T00:00:00Z") =>
      (await one<{ id: string }>(`INSERT INTO assets(workspace_id,kind,storage_path,filename,uploaded_by,rights_status,rights_confirmed_at,created_at)
        VALUES ($1,$2,$3,'fixture.webp',$4,$5,$6,$7) RETURNING id`,
      [shop, kind, `pilot/${randomUUID()}/fixture.webp`, owners.get(code), rights, decidedAt, createdAt])).id;
    const decision = (shop: string, assetId: string, rights: "approved" | "rejected", at: string) => runtime.query(`
      INSERT INTO audit_events(workspace_id,actor_type,actor_id,event,entity_type,entity_id,payload,created_at)
      VALUES ($1,'user',$2,'asset.rights_confirmed','asset',$3,jsonb_build_object('rights_status',$4::text),$5)`,
    [shop, owners.get("recorded"), assetId, rights, at]);

    const recorded = await upload(primary, "recorded", "rejected", "2026-01-07T00:00:00Z");
    await decision(primary, recorded, "approved", "2026-01-04T00:00:00Z");
    await decision(primary, recorded, "rejected", "2026-01-07T00:00:00Z");
    const unconfirmed = await upload(primary, "unconfirmed", "rejected", "2026-01-04T00:00:00Z");
    await decision(primary, unconfirmed, "rejected", "2026-01-04T00:00:00Z");
    await decision(demo, unconfirmed, "approved", "2026-01-04T00:00:00Z");
    await decision(primary, unconfirmed, "approved", "2026-01-02T00:00:00Z");
    await upload(primary, "legacy", "approved", "2026-01-06T00:00:00Z");
    for (const shop of [demo, internal, taiwan]) {
      const excluded = await upload(shop, "excluded", "approved", "2026-01-04T00:00:00Z");
      await decision(shop, excluded, "approved", "2026-01-04T00:00:00Z");
    }
    await upload(primary, "excluded", "approved", "2026-01-04T00:00:00Z", "document");
    await upload(primary, "prior-upload", "approved", "2026-01-02T00:00:00Z", "image", "2025-12-31T23:59:59Z");

    const at = (cutoff: string) => collectPilotReport(runtime, { cohort, asOf: new Date(cutoff), week: WEEK });
    expect((await at("2026-01-01T23:59:59Z")).photoRoundTrip).toMatchObject({ uploaded: 0, rightsApproved: 0 });
    expect((await at("2026-01-02T00:00:00Z")).photoRoundTrip).toMatchObject({ uploaded: 0, rightsApproved: 1 });
    expect((await at("2026-01-03T23:59:59Z")).photoRoundTrip).toMatchObject({ uploaded: 3, rightsApproved: 1 });
    expect((await at("2026-01-04T00:00:00Z")).photoRoundTrip).toMatchObject({ uploaded: 3, rightsApproved: 2 });
    const afterRejection = await at("2026-01-07T00:00:00Z");
    expect(afterRejection.photoRoundTrip).toMatchObject({ uploaded: 3, rightsApproved: 3 });
    expect(afterRejection.owners.filter(entry => entry.photoRightsApproved).map(entry => entry.ownerCode)).toEqual(["legacy", "prior-upload", "recorded"]);
    expect(afterRejection.owners.find(entry => entry.ownerCode === "prior-upload")).toMatchObject({ photoUploaded: false, photoRightsApproved: true });
    const text = formatPilotText(afterRejection);
    expect(text).toContain("Rights approval can involve a photo uploaded before enrolment.");
    expect(text).toMatch(/Photo rights approved\s+3\s+approval recorded from enrolment through the cutoff/);
  });

  it("uses terminal outcome times when replaying each mail cutoff", async () => {
    const ws = await workspace();
    const userId = await user("mail-cutoff");
    await member(ws, userId, "owner");
    await runtime.query(`
      INSERT INTO owner_pilot_enrollments(
        cohort, owner_code, owner_user_id, market, enrolled_at, acquisition_source,
        onboarding_help, ownership_claim, contact_channel, experiment_order, email_arm
      ) VALUES ('pilot-mail-cutoff','mail-owner',$1,'hk',$2,'direct','none','oauth_verified','email','not_run','weekly_email')`, [userId, ENROLLED]);
    const assignmentAt = "2026-01-19T01:30:00Z";
    await runtime.query("UPDATE owner_pilot_enrollments SET email_arm_assigned_at=$1 WHERE cohort='pilot-mail-cutoff'", [assignmentAt]);
    await runtime.query("UPDATE workspace_members SET mail_weekly_task=true WHERE user_id=$1", [userId]);
    await runtime.query(`
      INSERT INTO mail_outbox(workspace_id,user_id,kind,locale,state,hold_reason,payload,dedupe_key,expires_at,created_at,updated_at,sent_at)
      SELECT $1,$2,'weekly_task','en',m.state,m.hold_reason,'{}'::jsonb,m.week,
             m.expires_at::timestamptz,m.created_at::timestamptz,m.updated_at::timestamptz,m.sent_at::timestamptz
        FROM (VALUES
          ('2026-W01','sent',NULL,'2026-01-04T16:00:00Z','2025-12-29T01:00:00Z','2026-01-01T00:02:00Z','2026-01-01T00:02:00Z'),
          ('2026-W02','held','not_allowlisted','2026-01-11T16:00:00Z','2026-01-05T01:00:00Z','2026-01-05T01:00:00Z',NULL),
          ('2026-W03','sent',NULL,'2026-01-18T16:00:00Z','2026-01-12T01:00:00Z','2026-01-12T01:05:00Z','2026-01-12T01:05:00Z'),
          ('2026-W04','sent',NULL,'2026-01-25T16:00:00Z','2026-01-19T01:00:00Z','2026-01-19T01:30:00Z','2026-01-19T01:30:00Z'),
          ('2026-W05','held','opted_out','2026-02-01T16:00:00Z','2026-01-26T01:00:00Z','2026-01-26T01:30:00Z',NULL),
          ('2026-W06','held','not_allowlisted','2026-02-08T16:00:00Z','2026-02-02T01:00:00Z','2026-02-02T01:00:00Z',NULL),
          ('2026-W07','dead',NULL,'2026-02-15T16:00:00Z','2026-02-09T01:00:00Z','2026-02-10T02:00:00Z',NULL),
           ('2026-W08','expired',NULL,'2026-02-22T16:00:00Z','2026-02-16T01:00:00Z','2026-02-22T16:05:00Z',NULL),
           ('2026-W09','queued',NULL,'2026-03-01T16:00:00Z','2026-02-23T01:00:00Z','2026-02-23T01:00:00Z',NULL)
        ) m(week,state,hold_reason,expires_at,created_at,updated_at,sent_at)`, [ws, userId]);
    const client = await runtime.connect();
    try {
      await client.query("BEGIN TRANSACTION READ ONLY");
      const at = (asOf: string) => collectPilotReport(client, { cohort: "pilot-mail-cutoff", asOf: new Date(asOf), week: WEEK });
      const expected = { arm: "weekly_email", owners: 1, optedIn: 1, optedInWithTask: 0, ...NO_MAIL, unknownAssignmentTime: NO_TIMED_MAIL };
      const before = await at("2026-01-19T01:29:59.999Z");
      expect(before.owners[0]?.emailArm).toBe("not_run");
      expect(before.emailExperiment).toEqual([{
        ...expected, arm: "not_run", recordedRows: 3, withoutTerminalOutcome: 1,
        sent: 1, held: 1, heldByReason: { not_allowlisted: 1 }, beforeAssignment: NO_TIMED_MAIL,
      }]);
      const onAssignment = await at(assignmentAt);
      expect(onAssignment.owners[0]?.emailArm).toBe("weekly_email");
      const after = { ...expected, beforeAssignment: { ...NO_MAIL, sent: 1, held: 1, heldByReason: { not_allowlisted: 1 } }, sent: 1, heldByReason: {} };
      expect(onAssignment.emailExperiment).toEqual([{ ...after, recordedRows: 3, withoutTerminalOutcome: 0 }]);
      expect((await at("2026-01-26T01:29:59Z")).emailExperiment).toEqual([{ ...after, recordedRows: 4, withoutTerminalOutcome: 1 }]);
      expect((await at("2026-01-26T01:30:00Z")).emailExperiment).toEqual([
        { ...after, recordedRows: 4, withoutTerminalOutcome: 0, held: 1, heldByReason: { opted_out: 1 } },
      ]);
      const held = { ...after, held: 2, heldByReason: { not_allowlisted: 1, opted_out: 1 } };
      expect((await at("2026-02-10T01:59:59.999Z")).emailExperiment).toEqual([{ ...held, recordedRows: 6, withoutTerminalOutcome: 1 }]);
      expect((await at("2026-02-10T02:00:00Z")).emailExperiment).toEqual([{ ...held, recordedRows: 6, withoutTerminalOutcome: 0, dead: 1 }]);
      expect((await at("2026-02-22T16:00:00Z")).emailExperiment).toEqual([{ ...held, recordedRows: 7, withoutTerminalOutcome: 1, dead: 1 }]);
      expect((await at("2026-02-22T16:05:00Z")).emailExperiment).toEqual([{ ...held, recordedRows: 7, withoutTerminalOutcome: 0, dead: 1, expired: 1 }]);
      expect((await at(AS_OF)).emailExperiment).toEqual([{ ...held, recordedRows: 8, withoutTerminalOutcome: 1, dead: 1, expired: 1 }]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  /**
   * Phase 21: the arm split and the photo round trip are read from
   * owner_pilot_enrollments.email_arm, assets and action_runs. This case proves
   * the SQL itself, on its own cohort so the fixed gate assertions above stay
   * untouched.
   */
  it("reports the email arm and the photo round trip from their real tables", async () => {
    const ws = await workspace();
    // A workspace has exactly one owner, so the second owner gets their own shop.
    const plainWs = await workspace();
    const photoOwner = await user("photo");
    const plainOwner = await user("plain");
    await member(ws, photoOwner, "owner");
    await member(plainWs, plainOwner, "owner");
    for (const [code, userId, arm] of [["photo", photoOwner, "control"], ["plain", plainOwner, "weekly_email"]] as const) {
      await runtime.query(`
        INSERT INTO owner_pilot_enrollments (
          cohort, owner_code, owner_user_id, market, enrolled_at, acquisition_source, onboarding_help,
          ownership_claim, contact_channel, experiment_order, email_arm, email_arm_assigned_at
        ) VALUES ('pilot-email',$1,$2,'hk',$3,'direct','none','oauth_verified','whatsapp','not_run',$4,
          CASE WHEN $4 = 'control' THEN $3::timestamptz END)`, [
        `owner-${code}`, userId, code === "photo" ? "2026-01-01T00:00:00.000001Z" : ENROLLED, arm,
      ]);
    }

    // The photo owner uploads an image, confirms its rights and runs a
    // photo-backed caption, then delivers that task.
    const { id: photoId } = await one<{ id: string }>(
      `INSERT INTO assets(workspace_id,kind,storage_path,filename,rights_status,rights_confirmed_at,uploaded_by,created_at)
       VALUES($1,'image',$2,'lunch.jpg','approved',$3,$4,$5) RETURNING id`,
      [ws, `pilot/${randomUUID()}/lunch.jpg`, "2026-01-11T00:00:00Z", photoOwner, "2026-01-10T00:00:00Z"],
    );
    const captionAction = await action(ws, "social-post");
    const { id: runId } = await one<{ id: string }>(
      `INSERT INTO action_runs(workspace_id,action_id,agent_key,state,input,requested_by,created_at,finished_at)
       VALUES($1,$2,'social_post','succeeded',$3::jsonb,$4,$5,$6) RETURNING id`,
      [ws, captionAction, JSON.stringify({ provided_inputs: { asset_id: photoId } }), photoOwner, "2026-01-11T01:00:00Z", "2026-01-11T01:00:05Z"],
    );
    const photoVersion = await one<{ id: string }>(
      `INSERT INTO output_versions(workspace_id,action_id,action_run_id,version_no,body,author_type,created_at,approval_state)
       VALUES($1,$2,$3,1,'Fixture photo caption','agent',$4,'approved') RETURNING id`, [ws, captionAction, runId, "2026-01-11T01:00:07Z"],
    );
    // An earlier delivery does not satisfy the final photo stage. A later
    // qualifying delivery can be on any action, even if the first was earlier.
    await exported(ws, photoOwner, "2026-01-10T12:00:00Z");
    await exported(ws, photoOwner, "2026-01-11T01:00:06Z");
    await exported(ws, photoOwner, "2026-01-12T00:00:00Z");

    // The same task can switch paths. Deliver the text-only version, while
    // retaining the original photo draft and its separate run attribution.
    const saveTextCaption = async (workspaceId: string, actionId: string, ownerId: string, at: string, inputs: unknown, version: number) => {
      const { id } = await one<{ id: string }>(`
        INSERT INTO action_runs(workspace_id,action_id,agent_key,state,input,requested_by,created_at,finished_at)
        VALUES($1,$2,'social_post','succeeded',$3::jsonb,$4,$5,$5) RETURNING id`,
      [workspaceId, actionId, JSON.stringify(inputs), ownerId, at]);
      return one<{ id: string }>(`
        INSERT INTO output_versions(workspace_id,action_id,action_run_id,version_no,body,author_type,created_at,approval_state)
        VALUES($1,$2,$3,$4,'Fixture text caption','agent',$5,'approved') RETURNING id`,
      [workspaceId, actionId, id, version, at]);
    };
    const editCaption = (workspaceId: string, actionId: string, ownerId: string, baseId: string, version: number, at: string) => one<{ id: string }>(`
      WITH saved AS (
        INSERT INTO output_versions(workspace_id,action_id,version_no,body,author_type,author_user_id,created_at,approval_state)
        VALUES($1,$2,$5,'Owner edit','user',$3,$6,'approved') RETURNING id
      ), event AS (
        INSERT INTO audit_events(workspace_id,actor_type,actor_id,event,entity_type,entity_id,payload,created_at)
        SELECT $1,'user',$3,'version.created','output_version',id,
               jsonb_build_object('action_id',$2::uuid,'author_type','user','base_version_id',$4::uuid), $6
          FROM saved
      ) SELECT id FROM saved`, [workspaceId, actionId, ownerId, baseId, version, at]);
    const firstEdit = await editCaption(ws, captionAction, photoOwner, photoVersion.id, 2, "2026-01-11T02:00:00Z");
    const secondEdit = await editCaption(ws, captionAction, photoOwner, firstEdit.id, 3, "2026-01-11T03:00:00Z");
    const textVersion = await saveTextCaption(ws, captionAction, photoOwner, "2026-01-12T10:00:00Z", {
      provided_inputs: { text_only: true, asset_id: photoId },
    }, 4);
    const textEdit = await editCaption(ws, captionAction, photoOwner, textVersion.id, 5, "2026-01-12T11:00:00Z");
    const copyVersion = (workspaceId: string, ownerId: string, versionId: string, at: string) => runtime.query(`
      INSERT INTO deliveries(workspace_id,version_id,mode,state,counted,idempotency_key,created_by,created_at)
      VALUES($1,$2,'export','exported',true,gen_random_uuid()::text,$3,$4)`, [workspaceId, versionId, ownerId, at]);
    await copyVersion(ws, photoOwner, secondEdit.id, "2026-01-11T04:00:00Z");
    await copyVersion(ws, photoOwner, textVersion.id, "2026-01-12T10:00:00Z");
    await copyVersion(ws, photoOwner, textEdit.id, "2026-01-12T12:00:00Z");

    const plainCaption = await action(plainWs, "social-post");
    await saveTextCaption(plainWs, plainCaption, plainOwner, "2026-01-11T01:00:00Z", { text_only: "true" }, 1);
    const earlyText = await saveTextCaption(plainWs, plainCaption, plainOwner, "2026-01-30T00:00:00Z", { text_only: true }, 2);
    const lateEdit = await editCaption(plainWs, plainCaption, plainOwner, earlyText.id, 3, "2026-01-30T01:00:00Z");
    await copyVersion(plainWs, plainOwner, lateEdit.id, "2026-01-31T00:00:00Z");
    const unlinked = await one<{ id: string }>(`INSERT INTO output_versions(workspace_id,action_id,version_no,body,author_type,created_at,approval_state)
      VALUES($1,$2,4,'Manual caption with no base event','user','2026-01-30T02:00:00Z','approved') RETURNING id`, [plainWs, plainCaption]);
    await copyVersion(plainWs, plainOwner, unlinked.id, "2026-01-30T03:00:00Z");
    const lateVersion = await saveTextCaption(plainWs, plainCaption, plainOwner, "2026-01-31T00:00:00Z", { text_only: true }, 5);
    await copyVersion(plainWs, plainOwner, lateVersion.id, "2026-01-31T00:00:00Z");
    // A run may succeed with missing facts and save no version. It must not
    // qualify even with the exact shape of a photo input and a later delivery.
    await runtime.query(
      `INSERT INTO action_runs(workspace_id,action_id,agent_key,state,input,requested_by,created_at,finished_at)
       VALUES($1,$2,'social_post','succeeded',$3::jsonb,$4,$5,$6)`,
      [plainWs, plainCaption, JSON.stringify({ provided_inputs: { asset_id: randomUUID() } }), plainOwner, "2026-01-11T01:00:00Z", "2026-01-11T01:00:05Z"],
    );
    const document = await one<{ id: string }>(
      `INSERT INTO assets(workspace_id,kind,storage_path,filename,rights_status,rights_confirmed_at,uploaded_by,created_at)
       VALUES($1,'document',$2,'menu.pdf','approved',$3,$4,$3) RETURNING id`,
      [plainWs, `pilot/${randomUUID()}/menu.pdf`, "2026-01-10T00:00:00Z", plainOwner],
    );
    for (const assetId of [document.id, photoId, randomUUID(), "invalid-id"]) {
      const otherAction = await action(plainWs, "social-post");
      const run = await one<{ id: string }>(
        `INSERT INTO action_runs(workspace_id,action_id,agent_key,state,input,requested_by,created_at,finished_at)
         VALUES($1,$2,'social_post','succeeded',$3::jsonb,$4,$5,$6) RETURNING id`,
        [plainWs, otherAction, JSON.stringify({ asset_id: assetId }), plainOwner, "2026-01-11T01:00:00Z", "2026-01-11T01:00:05Z"],
      );
      await runtime.query(
        `INSERT INTO output_versions(workspace_id,action_id,action_run_id,version_no,body,author_type,created_at)
         VALUES($1,$2,$3,1,'Fixture caption','agent',$4)`, [plainWs, otherAction, run.id, "2026-01-11T01:00:07Z"],
      );
    }
    await exported(plainWs, plainOwner, "2026-01-12T00:00:00Z");

    // The pack keeps the control hold distinct from the weekly arm's allowlist hold.
    await runtime.query("UPDATE workspace_members SET mail_weekly_task=true WHERE user_id=ANY($1::uuid[])", [[photoOwner, plainOwner]]);
    await runtime.query(
      `INSERT INTO mail_outbox(workspace_id,user_id,kind,locale,state,hold_reason,payload,dedupe_key,expires_at,created_at,updated_at)
       VALUES($1,$2,'weekly_task','en','held','experiment_control','{}'::jsonb,'2026-W04','2026-01-25T16:00:00Z',
              '2026-01-19T01:00:00Z','2026-01-19T01:05:00Z')`,
      [ws, photoOwner],
    );
    await runtime.query(
      `INSERT INTO mail_outbox(workspace_id,user_id,kind,locale,state,hold_reason,payload,dedupe_key,expires_at,created_at,updated_at)
       VALUES($1,$2,'weekly_task','en','held','not_allowlisted','{}'::jsonb,'2026-W04','2026-01-25T16:00:00Z',
               '2026-01-19T01:00:00Z','2026-01-19T01:00:00Z')`,
      [plainWs, plainOwner],
    );

    await runtime.query(`INSERT INTO mail_outbox(workspace_id,user_id,kind,locale,state,payload,dedupe_key,expires_at,created_at,updated_at,last_error)
      VALUES ($1,$2,'weekly_task','en','dead','{}'::jsonb,'2026-W05','2026-02-01T16:00:00Z',
        '2026-01-26T01:00:00Z','2026-01-27T04:00:00Z','fixture provider detail must stay private')`, [plainWs, plainOwner]);

    const client = await runtime.connect();
    let text = "";
    try {
      await client.query("BEGIN TRANSACTION READ ONLY");
      const beforeDraft = await collectPilotReport(client, { cohort: "pilot-email", asOf: new Date("2026-01-11T01:00:06Z"), week: WEEK });
      expect(beforeDraft.photoRoundTrip).toMatchObject({ captionWithPhoto: 0, captionThenDelivery: 0 });
      const beforeLaterDelivery = await collectPilotReport(client, { cohort: "pilot-email", asOf: new Date("2026-01-11T01:00:08Z"), week: WEEK });
      expect(beforeLaterDelivery.owners.find(owner => owner.ownerCode === "owner-photo")?.firstCompletionAt).toBe("2026-01-10T12:00:00.000Z");
      expect(beforeLaterDelivery.photoRoundTrip).toMatchObject({ captionWithPhoto: 1, captionThenDelivery: 0 });
      expect(beforeLaterDelivery.owners.find(owner => owner.ownerCode === "owner-photo")).toMatchObject({
        photoCaptionInWindow: true, photoCaptionDelivered: false, photoCaptionEditDelivered: false,
        textCaptionInWindow: false, textCaptionDelivered: false, textCaptionEditDelivered: false,
      });
      const beforeDay30 = await collectPilotReport(client, { cohort: "pilot-email", asOf: new Date("2026-01-30T23:59:59.999Z"), week: WEEK });
      expect(beforeDay30.gate).toMatchObject({ selected: 0, numerator: 0, decision: "pending" });
      expect(beforeDay30.enrollment).toMatchObject({ matured30d: 0, notYetMatured: 2 });
      expect(beforeDay30.earlyCaptionPaths).toEqual({
        photoBacked: { saved: 1, deliveredExactVersion: 0, deliveredManualEdit: 1 },
        textOnly: { saved: 2, deliveredExactVersion: 1, deliveredManualEdit: 1 },
      });
      expect(beforeDay30.captionPaths).toEqual({
        photoBacked: { saved: 0, deliveredExactVersion: 0, deliveredManualEdit: 0 },
        textOnly: { saved: 0, deliveredExactVersion: 0, deliveredManualEdit: 0 },
      });
      const day30 = await collectPilotReport(client, { cohort: "pilot-email", asOf: new Date("2026-01-31T00:00:00Z"), week: WEEK });
      expect(day30.enrollment).toMatchObject({ matured30d: 1, notYetMatured: 1 });
      expect(day30.gate).toMatchObject({ selected: 1, exclusions: { notMatured: 1 } });
      expect(day30.gate.byEmailArm.map(({ key, enrolled }) => [key, enrolled])).toEqual([
        ["weekly_email", 1], ["control", 0], ["not_run", 0],
      ]);
      expect(day30.owners.find(entry => entry.ownerCode === "owner-photo")).toMatchObject({ matured30d: false, gateSelected: false });
      expect(day30.earlyCaptionPaths).toEqual({
        photoBacked: beforeDay30.earlyCaptionPaths.photoBacked,
        textOnly: { saved: 1, deliveredExactVersion: 1, deliveredManualEdit: 1 },
      });
      expect(day30.captionPaths).toEqual({
        photoBacked: beforeDay30.captionPaths.photoBacked,
        textOnly: { saved: 1, deliveredExactVersion: 0, deliveredManualEdit: 0 },
      });

      const afterDay30 = await collectPilotReport(client, { cohort: "pilot-email", asOf: new Date("2026-01-31T00:00:00.001Z"), week: WEEK });
      expect(afterDay30.enrollment).toMatchObject({ matured30d: 2, notYetMatured: 0 });
      expect(afterDay30.captionPaths).toEqual(beforeDay30.earlyCaptionPaths);
      expect(afterDay30.earlyCaptionPaths).toEqual(beforeDay30.captionPaths);
      expect(formatPilotText(afterDay30)).not.toContain("CAPTION PATHS — owners still under 30 days");

      const result = await collectPilotReport(client, { cohort: "pilot-email", asOf: new Date(AS_OF), week: WEEK });
      expect(result.photoRoundTrip).toEqual({ uploaded: 1, rightsApproved: 1, captionWithPhoto: 1, captionThenDelivery: 1 });
      expect(result.owners.find(owner => owner.ownerCode === "owner-plain")).toMatchObject({
        photoCaptionRun: false, photoCaptionThenDelivery: false, textCaptionInWindow: true,
        textCaptionDelivered: false, textCaptionEditDelivered: false,
      });
      expect(result.captionPaths).toEqual({
        photoBacked: { saved: 1, deliveredExactVersion: 0, deliveredManualEdit: 1 },
        textOnly: { saved: 2, deliveredExactVersion: 1, deliveredManualEdit: 1 },
      });
      const arm = result.dimensions.find(dimension => dimension.key === "emailArm")!;
      expect(arm.values.find(value => value.key === "control")).toMatchObject({ enrolled: 1 });
      expect(arm.values.find(value => value.key === "weekly_email")).toMatchObject({ enrolled: 1 });
      expect(result.owners.find(owner => owner.ownerCode === "owner-photo")!.emailArm).toBe("control");
      expect(result.emailExperiment).toEqual([
        {
          arm: "control", owners: 1, optedIn: 1, optedInWithTask: 0, recordedRows: 1, withoutTerminalOutcome: 0,
          ...NO_MAIL, held: 1, heldByReason: { experiment_control: 1 },
          beforeAssignment: NO_TIMED_MAIL, unknownAssignmentTime: NO_TIMED_MAIL,
        },
        {
          arm: "weekly_email", owners: 1, optedIn: 1, optedInWithTask: 0, recordedRows: 2, withoutTerminalOutcome: 0,
          ...NO_MAIL, heldByReason: {},
          beforeAssignment: NO_TIMED_MAIL, unknownAssignmentTime: { ...NO_MAIL, held: 1, dead: 1, heldByReason: { not_allowlisted: 1 } },
        },
      ]);
      text = formatPilotText(result);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }

    // The decision pack is written from a real report against the real schema,
    // so the artifact the meeting reads is proven, not only the console output.
    const directory = await mkdtemp(join(tmpdir(), "pilot-pack-it-"));
    try {
      const path = await writePilotPack(directory, {
        cohort: "pilot-email",
        week: WEEK,
        asOf: new Date(AS_OF),
        generatedAt: new Date(AS_OF),
        target: { host: "127.0.0.1", database: fixture.databaseName, port: Number(new URL(runtimeUrl).port) },
      }, text);
      const body = await readFile(path, "utf8");
      expect(body).toContain("Pilot decision pack — pilot-email");
      expect(body).toContain("EMAIL EXPERIMENT");
      const gateArmSection = body.split("GATE DELIVERY BY EMAIL ARM\n")[1]?.split("\n\n")[0];
      // The weekly-email owner delivered two different actions on Jan 12 and Jan 30.
      expect(gateArmSection).toMatch(/weekly_email\s+1 owner\s+first 1\/1, two 1\/1, unknown 0/);
      expect(gateArmSection).toMatch(/control\s+1 owner\s+first 1\/1, two 0\/1, unknown 0\n\s+Delivery role evidence missing\s+0\n\s+Delivery in another role\s+0\n\s+Owner draft attempt only\s+0\n\s+No recorded draft or delivery\s+0/);
      expect(body).toMatch(/Photo-backed caption\s+1 saved\s+0 delivered generated version, 1 delivered manual edit/);
      expect(body).toMatch(/Text-only caption\s+2 saved\s+1 delivered generated version, 1 delivered manual edit/);
      expect(body).toMatch(/experiment_control\s+1 held/);
      expect(body).toMatch(/Weekly mail rows\s+2\s+2 with a terminal outcome, 0 without by cutoff/);
      expect(body).toMatch(/Assignment time unknown\s+0 sent, 1 held, 1 dead, 0 expired\n\s+not_allowlisted\s+1 held/);
      expect(body).not.toContain("fixture provider detail must stay private");
      const [ownerQuery, mailQuery] = [...body.matchAll(/```sql\n([\s\S]*?)\n```/g)].map(match => match[1]!);
      expect(ownerQuery).toBeDefined();
      expect(mailQuery).toBeDefined();
      const mailReplay = await runtime.query(mailQuery!, ["pilot-email", new Date(AS_OF)]);
      expect(mailReplay.rows).toMatchObject([
        { arm: "control", outcomes: { reported: { ...NO_MAIL, held: 1 } }, holds_by_timing: { reported: { experiment_control: 1 } } },
        { arm: "weekly_email", outcomes: { unknown: { ...NO_MAIL, held: 1, dead: 1 } }, holds_by_timing: { unknown: { not_allowlisted: 1 } } },
      ]);
      const replayed = await runtime.query<PilotOwnerRow>(ownerQuery!, ["pilot-email", new Date(AS_OF)]);
      const replayedText = formatPilotText(summarizePilotRows(replayed.rows, { cohort: "pilot-email", asOf: new Date(AS_OF), week: WEEK }));
      expect(replayedText.split("GATE DELIVERY BY EMAIL ARM\n")[1]?.split("\n\n")[0]).toBe(gateArmSection);
      expect(replayed.rows.find(row => row.owner_code === "owner-photo")).toMatchObject({
        photo_caption_delivered: false, photo_caption_edit_delivered: true, text_caption_edit_delivered: true,
      });
      expect(replayed.rows.find(row => row.owner_code === "owner-plain")).toMatchObject({
        photo_caption_edit_delivered: false, text_caption_edit_delivered: false,
      });
      expect(body).toContain("control");
      expect(body.split("\n## Report\n")[0]).toContain("40 of the first 100 eligible");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }

    await runtime.query("UPDATE action_runs SET input=$2::jsonb WHERE id=$1", [runId, JSON.stringify({ asset_id: photoId })]);
    await runtime.query("UPDATE assets SET rights_status='rejected' WHERE id=$1", [photoId]);
    await copyVersion(ws, photoOwner, photoVersion.id, "2026-01-13T00:00:00Z");
    const legacy = await collectPilotReport(runtime, { cohort: "pilot-email", asOf: new Date(AS_OF), week: WEEK });
    expect(legacy.photoRoundTrip).toMatchObject({ captionWithPhoto: 1, captionThenDelivery: 1 });
    expect(legacy.captionPaths.photoBacked).toEqual({ saved: 1, deliveredExactVersion: 1, deliveredManualEdit: 1 });
    const replacement = await one<{ id: string }>(`INSERT INTO output_versions
      (workspace_id,action_id,version_no,body,author_type,approval_state)
      VALUES ($1,$2,6,'New owner draft','user','draft') RETURNING id`, [ws, captionAction]);
    await runtime.query("SELECT approve_output_version($1,$2,null)", [replacement.id, photoOwner]);
    const replayed = await collectPilotReport(runtime, { cohort: "pilot-email", asOf: new Date(AS_OF), week: WEEK });
    expect(replayed.captionPaths).toEqual(legacy.captionPaths);
    expect(replayed.gate).toEqual(legacy.gate);
  });
});
