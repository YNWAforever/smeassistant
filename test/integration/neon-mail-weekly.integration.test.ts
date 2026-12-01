import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as unsubscribe } from "../../app/api/mail/unsubscribe/route";
import { applyMigrations } from "../../scripts/neon/migrations";
import { importEnrollments, parseCsv, parseEnrollmentRows, PILOT_ENROLLMENT_HEADERS } from "../../scripts/report/pilot-enroll";
import { MAIL_TEMPLATES_VERSION } from "../../lib/mail/availability";
import { deliverMail } from "../../lib/mail/deliver";
import { sendWeeklyTaskMail } from "../../lib/mail/send-weekly-tasks";
import type { MailMessage } from "../../lib/mail/transport";
import { weeklyExpiresAt, weeklyWeekLabel } from "../../lib/mail/weekly-schedule";
import { mailOutboxRepository, type OutboxInsert } from "../../lib/repositories/mail-outbox";
import { weeklyTaskRepository } from "../../lib/repositories/weekly-tasks";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

const database = vi.hoisted(() => ({ pool: undefined as Pool | undefined }));
vi.mock("../../lib/db/client", () => ({ getPool: () => database.pool }));

/**
 * Phase 21's SQL against a real PostgreSQL: the nullable scan job, the
 * per-owner-per-week index, week expiry, the pilot arm, and the weekly pass
 * built on the task picker. Unit tests cover the decisions; this file proves
 * the constraints and queries those decisions rely on.
 */
describe.runIf(process.env.NEON_INTEGRATION === "1")("Neon weekly task mail", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;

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
    runtime = new Pool({ connectionString: url.href, max: 10 });
    database.pool = runtime;
  });

  beforeEach(async () => {
    await runtime.query("DELETE FROM mail_outbox; DELETE FROM owner_pilot_enrollments; DELETE FROM workspaces; DELETE FROM app_users");
  });

  afterAll(async () => {
    await Promise.all([runtime?.end(), owner?.end()]);
    fixture?.stop();
  });

  const repo = () => mailOutboxRepository(runtime);
  const openEnv = {
    APPLICATION_MAIL_APPROVED: MAIL_TEMPLATES_VERSION,
    RESEND_API_KEY: "fixture",
    REPORT_EMAIL_FROM: "fixture@example.test",
    APP_ORIGIN: "https://fixture.example.test",
    MAIL_UNSUBSCRIBE_SECRET: "s".repeat(32),
  };
  // Derived from the clock, never hard-coded. A fixed week end turns into a
  // bomb the moment that Monday passes: the expiry check starts classifying
  // the fixture rows as expired and two tests fail without any code changing.
  const now = new Date();
  const week = weeklyWeekLabel(now);
  const weekEnd = weeklyExpiresAt(now);

  async function workspace(opts: { slug?: string; market?: string } = {}): Promise<string> {
    const slug = opts.slug ?? `ws-${randomUUID().slice(0, 8)}`;
    return (await runtime.query("INSERT INTO workspaces(slug,market) VALUES($1,$2) RETURNING id", [slug, opts.market ?? "hk"])).rows[0].id as string;
  }

  async function user(): Promise<string> {
    return (await runtime.query("INSERT INTO app_users(email) VALUES($1) RETURNING id", [`owner-${randomUUID().slice(0, 8)}@example.test`])).rows[0].id as string;
  }

  async function member(workspaceId: string, userId: string, opts: { mailWeeklyTask?: boolean; accepted?: boolean; mailLocale?: string; role?: "owner" | "manager" } = {}): Promise<void> {
    // Default to managers so tests can share a shop or remove a membership.
    await runtime.query(
      `INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at,mail_weekly_task,mail_locale)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [workspaceId, userId, `member-${randomUUID().slice(0, 6)}@example.test`, opts.role ?? "manager", opts.accepted === false ? null : new Date(), opts.mailWeeklyTask ?? false, opts.mailLocale ?? null],
    );
  }

  async function action(workspaceId: string, opts: { state?: string; title?: string; templateKey?: string } = {}): Promise<string> {
    return (
      await runtime.query(
        `INSERT INTO actions(workspace_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,action_state)
         VALUES($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,'high',80,'[]'::jsonb,10,'Live',$6,$7) RETURNING id`,
        [
          workspaceId,
          opts.templateKey ?? "social-post",
          JSON.stringify({ en: opts.title ?? "Write an Instagram caption", "zh-HK": "寫帖文", "zh-TW": "寫貼文" }),
          JSON.stringify({ en: "Fixture summary", "zh-HK": "摘要", "zh-TW": "摘要" }),
          JSON.stringify({ factType: "Recommended", source: "Fixture", value: "", detail: "Fixture detail", observedAt: new Date().toISOString(), freshness: "today" }),
          `dedupe-${randomUUID().slice(0, 8)}`,
          opts.state ?? "recommended",
        ],
      )
    ).rows[0].id as string;
  }

  async function enrollment(userId: string, arm: string, status = "active", cohort = "pilot-1"): Promise<void> {
    await runtime.query(
      `INSERT INTO owner_pilot_enrollments(cohort,owner_code,owner_user_id,market,enrolled_at,status,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order,email_arm)
       VALUES($5,$1,$2,'hk',statement_timestamp() - interval '1 day',$3,'direct','none','oauth_verified','whatsapp','not_run',$4)`,
      [`owner-${randomUUID().slice(0, 6)}`, userId, status, arm, cohort],
    );
  }

  function weeklyRow(overrides: Partial<OutboxInsert> & { workspace_id: string; user_id: string }): OutboxInsert {
    return {
      id: randomUUID(),
      job_id: null,
      kind: "weekly_task",
      to_address: "owner@example.test",
      locale: "en",
      state: "queued",
      hold_reason: null,
      payload: { businessName: "Fixture Kitchen", taskTitle: "Write an Instagram caption", taskPath: "/owner/fixture/actions/a1", weekLabel: week },
      dedupe_key: week,
      expires_at: weekEnd,
      ...overrides,
    };
  }

  const row = async (id: string) => (await runtime.query("SELECT * FROM mail_outbox WHERE id=$1", [id])).rows[0];

  it("runs the operator outbox check for the Hong Kong week and identifies overdue work", async () => {
    const query = await readFile(new URL("../../docs/operations/check-weekly-task-mail.sql", import.meta.url), "utf8");
    const [empty] = (await runtime.query(query)).rows;
    expect(empty).toMatchObject({ week: weeklyWeekLabel(empty.checked_at), state: "empty", rows: "0", duplicate_owner_weeks: "0", active_leases: "0",
      oldest_claimable_at: null, next_attempt_due_at: null, next_lease_end_at: null, missing_lease_deadlines: "0",
      claimable_before_week_end: "0", scheduled_at_or_after_week_end: "0", next_week_end_at: null, failures_by_category: {} });

    // Monday 00:05 in Hong Kong is still Sunday in UTC.
    const checkedAt = new Date("2026-11-22T16:05:00Z");
    const label = "2026-W48";
    const previousWeek = "2026-W47";
    const fixedQuery = query.replace("statement_timestamp() AS checked_at", "$1::timestamptz AS checked_at");
    const ws = await workspace();
    const scenarios = [
      { state: "queued", due: "+1 day", lease: null, expiry: "+1 day 1 millisecond", hold: null },
      { state: "queued", due: "0 seconds", lease: null, expiry: "+7 days", hold: null },
      { state: "queued", due: "-2 minutes", lease: null, expiry: "+7 days", hold: null },
      { state: "retry", due: "-1 day", lease: null, expiry: "-1 day", hold: null },
      { state: "retry", due: "+5 minutes", lease: null, expiry: "+5 minutes", hold: null },
      { state: "sending", due: "-1 day", lease: "-1 minute", expiry: "+7 days", hold: null },
      { state: "sending", due: "-1 day", lease: "0 seconds", expiry: "+7 days", hold: null },
      { state: "sending", due: "-1 day", lease: "+1 day", expiry: "+23 hours", hold: null },
      { state: "held", due: "-1 day", lease: null, expiry: "+7 days", hold: "experiment_control" },
      { state: "dead", due: "-1 day", lease: null, expiry: "+7 days", hold: null },
      { week: previousWeek, state: "retry", due: "-1 minute", lease: null, expiry: "-5 minutes", hold: null },
      { week: previousWeek, state: "sending", due: "-1 day", lease: "-1 minute", expiry: "-5 minutes", hold: null },
      { week: previousWeek, state: "sending", due: "-1 day", lease: null, expiry: "-5 minutes", hold: null },
      { week: previousWeek, state: "sent", due: "-1 day", lease: null, expiry: "-5 minutes", hold: null },
      { week: "2026-W46", state: "dead", due: "-8 days", lease: null, expiry: "-7 days", hold: null },
      { week: "2026-W49", state: "queued", due: "+7 days", lease: null, expiry: "+14 days", hold: null },
    ];
    const sameOwnerAcrossWeeks = await user();
    for (const item of scenarios) {
      const u = item.state === "retry" && item.due.startsWith("-") ? sameOwnerAcrossWeeks : await user();
      await runtime.query(`
        INSERT INTO mail_outbox(workspace_id,user_id,kind,locale,state,hold_reason,payload,dedupe_key,expires_at,next_attempt_at,lease_until)
        VALUES($1,$2,'weekly_task','en',$3,$4,'{}',$5,$9::timestamptz+$6::interval,$9::timestamptz+$7::interval,$9::timestamptz+$8::interval)`,
      [ws, u, item.state, item.hold, item.week ?? label, item.expiry, item.due, item.lease, checkedAt]);
    }

    const client = await runtime.connect();
    try {
      await client.query("BEGIN TRANSACTION READ ONLY");
      const result = await client.query(fixedQuery, [checkedAt]);
      expect(result.fields.map(field => field.name)).toEqual([
        "week", "checked_at", "state", "hold_reason", "rows", "due_for_claim", "reclaimable_leases", "active_leases", "past_week_end", "duplicate_owner_weeks",
        "oldest_claimable_at", "next_attempt_due_at", "next_lease_end_at", "missing_lease_deadlines",
        "claimable_before_week_end", "scheduled_at_or_after_week_end", "next_week_end_at", "failures_by_category",
      ]);
      expect(result.rows).toMatchObject([
        { week: label, state: "dead", rows: "1", due_for_claim: "0", oldest_claimable_at: null,
          next_attempt_due_at: null, next_lease_end_at: null, missing_lease_deadlines: "0",
          claimable_before_week_end: "0", scheduled_at_or_after_week_end: "0", next_week_end_at: null },
        { week: label, state: "held", rows: "1", hold_reason: "experiment_control", oldest_claimable_at: null, next_week_end_at: null },
        { week: label, state: "queued", rows: "3", due_for_claim: "2", oldest_claimable_at: new Date("2026-11-22T16:03:00Z"),
          next_attempt_due_at: new Date("2026-11-23T16:05:00Z"), claimable_before_week_end: "2", scheduled_at_or_after_week_end: "0",
          next_week_end_at: new Date("2026-11-23T16:05:00.001Z") },
        { week: label, state: "retry", rows: "2", due_for_claim: "1", past_week_end: "1", oldest_claimable_at: new Date("2026-11-21T16:05:00Z"),
          next_attempt_due_at: new Date("2026-11-22T16:10:00Z"), claimable_before_week_end: "0", scheduled_at_or_after_week_end: "1",
          next_week_end_at: new Date("2026-11-22T16:10:00Z") },
        { week: label, state: "sending", rows: "3", due_for_claim: "0", reclaimable_leases: "1", active_leases: "2", oldest_claimable_at: new Date("2026-11-22T16:04:00Z"),
          next_attempt_due_at: null, next_lease_end_at: checkedAt, missing_lease_deadlines: "0", claimable_before_week_end: "1",
          scheduled_at_or_after_week_end: "1", next_week_end_at: new Date("2026-11-23T15:05:00Z") },
        { week: previousWeek, state: "retry", rows: "1", due_for_claim: "1", past_week_end: "1", oldest_claimable_at: new Date("2026-11-22T16:04:00Z"), next_attempt_due_at: null },
        { week: previousWeek, state: "sending", rows: "2", reclaimable_leases: "1", active_leases: "0", past_week_end: "2", oldest_claimable_at: new Date("2026-11-22T16:04:00Z"),
          next_lease_end_at: null, missing_lease_deadlines: "1" },
      ]);
      expect(result.rows.every(item => item.duplicate_owner_weeks === "0")).toBe(true);
      for (const item of result.rows.filter(item => item.state === "sending")) {
        expect(Number(item.active_leases) + Number(item.reclaimable_leases) + Number(item.missing_lease_deadlines)).toBe(Number(item.rows));
      }
      const afterLeaseDeadline = (await client.query(fixedQuery, ["2026-11-22T16:05:00.000001Z"])).rows;
      expect(afterLeaseDeadline.find(item => item.week === label && item.state === "sending"))
        .toMatchObject({ active_leases: "1", reclaimable_leases: "2" });
      const nextTick = (await client.query(fixedQuery, [new Date("2026-11-22T16:10:00Z")])).rows;
      expect(nextTick).toEqual(expect.arrayContaining([
        expect.objectContaining({ week: label, state: "retry", due_for_claim: "2", past_week_end: "2", next_attempt_due_at: null,
          claimable_before_week_end: "0", scheduled_at_or_after_week_end: "0", next_week_end_at: null }),
        expect.objectContaining({ week: label, state: "sending", reclaimable_leases: "2", active_leases: "1", claimable_before_week_end: "2",
          next_lease_end_at: new Date("2026-11-23T16:05:00Z") }),
        expect.objectContaining({ week: previousWeek, state: "sending", reclaimable_leases: "1", missing_lease_deadlines: "1",
          claimable_before_week_end: "0", scheduled_at_or_after_week_end: "0", next_week_end_at: null }),
      ]));
      const forWeek = (selectedWeek: string) => client.query(fixedQuery.replace("NULL::text AS requested_week", "$2::text AS requested_week"), [checkedAt, selectedWeek]);
      expect((await forWeek(previousWeek)).rows).toMatchObject([
        { week: previousWeek, state: "retry", rows: "1" },
        { week: previousWeek, state: "sending", rows: "2", missing_lease_deadlines: "1" },
        { week: previousWeek, state: "sent", rows: "1", past_week_end: "0" },
      ]);
      expect((await forWeek(label)).rows).toEqual(result.rows.filter(item => item.week === label));
      for (const invalid of ["invalid-week", "2027-W53", "0000-W01", "2026-W00", "2026-W53\n"]) {
        expect((await forWeek(invalid)).rows).toMatchObject([{
          week: null, state: "invalid_week", rows: null, due_for_claim: null, reclaimable_leases: null, active_leases: null,
          past_week_end: null, missing_lease_deadlines: null, duplicate_owner_weeks: null,
          claimable_before_week_end: null, scheduled_at_or_after_week_end: null, next_week_end_at: null, failures_by_category: null,
        }]);
      }
      expect((await forWeek("2026-W53")).rows).toMatchObject([{ week: "2026-W53", state: "empty", rows: "0" }]);
      expect((await forWeek("2027-W52")).rows).toMatchObject([{ week: "2027-W52", state: "empty", rows: "0" }]);
      expect((await client.query(fixedQuery, [new Date("2026-12-13T16:05:00Z")])).rows[0]).toMatchObject({ week: "2026-W51", state: "empty" });
      expect((await client.query(fixedQuery, ["2027-01-03T15:59:59.999999Z"])).rows[0]).toMatchObject({ week: "2026-W53", state: "empty" });
      expect((await client.query(fixedQuery, ["2027-01-03T16:00:00.000000Z"])).rows[0]).toMatchObject({ week: "2027-W01", state: "empty" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("counts only fixed error categories for retry and dead weekly rows", async () => {
    const check = await readFile(new URL("../../docs/operations/check-weekly-task-mail.sql", import.meta.url), "utf8");
    const query = check.replace("NULL::text AS requested_week", "$1::text AS requested_week");
    const ws = await workspace();
    const privateError = "provider_http_422: aggregate-test-marker@example.test";
    for (const [state, error] of [
      ["retry", "provider_http_429"],
      ["retry", "provider_http_422"],
      ["retry", "provider_http_503"],
      ["retry", "provider_http_502"],
      ["retry", "network_error"],
      ["retry", privateError],
      ["dead", "timed_out"],
      ["dead", "deliver_exception"],
      ["dead", "provider_response_missing_id"],
      ["dead", "unknown_error"],
      ["dead", null],
      ["dead", " "],
      ["sent", "provider_http_422"],
      ["expired", "network_error"],
    ]) {
      await runtime.query(`
        INSERT INTO mail_outbox(workspace_id,user_id,kind,locale,state,payload,dedupe_key,expires_at,last_error)
        VALUES($1,$2,'weekly_task','en',$3,'{}',$4,$5,$6)`, [ws, await user(), state, week, weekEnd, error]);
    }

    const { rows } = await runtime.query(query, [week]);
    expect(rows.map(({ state, rows: count, failures_by_category }) => ({ state, count, failures_by_category }))).toEqual([
      { state: "dead", count: "6", failures_by_category: {
        timed_out: 1, deliver_exception: 1, provider_response_missing_id: 1, unknown_error: 1, missing_error: 2,
      } },
      { state: "expired", count: "1", failures_by_category: {} },
      { state: "retry", count: "6", failures_by_category: {
        provider_rate_limit: 1, provider_http_4xx: 1, provider_http_5xx: 2, network_error: 1, other_error: 1,
      } },
      { state: "sent", count: "1", failures_by_category: {} },
    ]);
    expect(JSON.stringify(rows)).not.toContain("aggregate-test-marker");
    expect(rows.every(result => !Object.hasOwn(result, "last_error"))).toBe(true);
  });

  it("accepts a weekly row with no scan job and refuses a scan row without one", async () => {
    const ws = await workspace();
    const u = await user();
    expect(await repo().insert([weeklyRow({ workspace_id: ws, user_id: u })])).toBe(1);

    await expect(
      repo().insert([weeklyRow({ workspace_id: ws, user_id: u, kind: "rescan_complete", dedupe_key: null, job_id: null })]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("keeps one weekly row per owner per week even across two shops", async () => {
    const first = await workspace();
    const second = await workspace();
    const u = await user();
    expect(await repo().insert([weeklyRow({ workspace_id: first, user_id: u })])).toBe(1);
    // Different row id, different shop, same weeks: the partial unique index
    // drops it, which is the "one email per owner per week" promise.
    expect(await repo().insert([weeklyRow({ workspace_id: second, user_id: u })])).toBe(0);
    const count = (await runtime.query("SELECT count(*)::int AS n FROM mail_outbox WHERE user_id=$1 AND kind='weekly_task'", [u])).rows[0].n;
    expect(count).toBe(1);
  });

  it("expires a valid weekly row at the exact week boundary without calling the provider", async () => {
    const ws = await workspace({ slug: "fixture" });
    const u = await user();
    await member(ws, u, { mailWeeklyTask: true });
    const taskId = await action(ws);
    // Pick a week whose end is beyond the five-minute lease even when this
    // test happens to run in the last few minutes of a real calendar week.
    const instantWithinWeek = new Date(Date.now() + 10 * 60_000);
    const label = weeklyWeekLabel(instantWithinWeek);
    const expiry = weeklyExpiresAt(instantWithinWeek);
    const pending = weeklyRow({ workspace_id: ws, user_id: u, dedupe_key: label, expires_at: expiry });
    pending.payload = { ...pending.payload, taskPath: `/owner/fixture/actions/${taskId}`, weekLabel: label };
    await repo().insert([pending]);

    const claimAt = (await runtime.query<{ t: Date }>("SELECT clock_timestamp() + interval '1 second' AS t")).rows[0]!.t;
    const [claimed] = await repo().claimDue(claimAt, 1);
    expect(claimed).toMatchObject({ id: pending.id, kind: "weekly_task", job_id: null, dedupe_key: label, expires_at: expiry });
    expect(await repo().sendFacts(claimed!)).toMatchObject({ accepted: true, optedIn: true, kindAllowed: true });

    const send = vi.fn(async () => ({ status: "accepted_by_provider" as const, providerMessageId: "unexpected-send" }));
    const summary = await deliverMail({ repo: repo(), env: openEnv, now: () => expiry, transport: { send } });
    expect(summary).toMatchObject({ expired: 1, sent: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(await row(pending.id)).toMatchObject({ state: "expired" });
  });

  it("holds only the weekly kind for a control-arm owner", async () => {
    const ws = await workspace();
    const u = await user();
    await member(ws, u, { mailWeeklyTask: true });
    await enrollment(u, "control");

    expect(await repo().memberFacts(u, ws, "weekly_task")).toMatchObject({ accepted: true, optedIn: true, experimentHeld: true });
    // Scan mail is unrelated to the experiment: the same owner is not held there.
    expect(await repo().memberFacts(u, ws, "rescan_complete")).toMatchObject({ experimentHeld: false });
  });

  it("applies a scheduled control assignment to a queued reminder only after it takes effect", async () => {
    const ws = await workspace({ slug: "fixture" });
    const u = await user();
    await member(ws, u, { mailWeeklyTask: true });
    await action(ws);
    await enrollment(u, "weekly_email");
    await enrollment(u, "control", "active", "future-pilot");
    await runtime.query(`UPDATE owner_pilot_enrollments
      SET email_arm_assigned_at = statement_timestamp() + interval '1 day' WHERE cohort='future-pilot'`);

    const env = { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1" };
    const monday = new Date(weeklyExpiresAt(new Date()).getTime() + 9 * 3600_000);
    const outbox = repo();
    expect(await sendWeeklyTaskMail({
      now: () => monday, env, repo: outbox, tasks: weeklyTaskRepository(runtime),
    })).toMatchObject({ enqueued: 1, held: 0, failed: 0 });
    const pending = (await runtime.query("SELECT id FROM mail_outbox WHERE user_id=$1 AND state='queued'", [u])).rows[0];
    expect(pending).toBeDefined();

    await runtime.query(`UPDATE owner_pilot_enrollments
      SET email_arm_assigned_at = statement_timestamp() WHERE cohort='future-pilot'`);
    const send = vi.fn(async () => ({ status: "accepted_by_provider" as const, providerMessageId: "unexpected-send" }));
    expect(await deliverMail({ repo: outbox, env, now: () => monday, transport: { send } })).toMatchObject({ sent: 0, held: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(await row(pending.id)).toMatchObject({ state: "held", hold_reason: "experiment_control", to_address: null });
  });

  it("holds queued and future weekly reminders after an applied CSV withdrawal", async () => {
    const ws = await workspace({ slug: "fixture" });
    const controlWorkspace = await workspace();
    const treatment = await user();
    const control = await user();
    await member(ws, treatment, { role: "owner", mailWeeklyTask: true });
    await member(controlWorkspace, control, { role: "owner", mailWeeklyTask: true });
    await action(ws);
    await action(controlWorkspace);

    const cohort = "pilot-1";
    const enrolledAt = new Date(Date.now() - 86_400_000).toISOString();
    const header = PILOT_ENROLLMENT_HEADERS.join(",");
    const treatmentRow = `shop-email,${treatment},hk,${enrolledAt},direct,none,staff_assigned,in_person,not_run`;
    const controlRow = `shop-control,${control},hk,${enrolledAt},direct,none,staff_assigned,in_person,not_run`;
    const parse = (csv: string) => parseEnrollmentRows(parseCsv(csv).rows, { cohort });
    const baseline = parse(`${header},email_arm\n${treatmentRow},weekly_email\n${controlRow},control`);
    expect(await importEnrollments(runtime, baseline, true)).toMatchObject({ created: 2 });
    const env = { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1" };
    const monday = new Date(weeklyExpiresAt(new Date()).getTime() + 9 * 3600_000);
    const pass = (at: Date) => sendWeeklyTaskMail({
      now: () => at, env, repo: repo(), tasks: weeklyTaskRepository(runtime),
    });
    expect(await pass(monday)).toMatchObject({ considered: 2, enqueued: 2, held: 1 });
    const pending = (await runtime.query("SELECT id FROM mail_outbox WHERE user_id=$1 AND state='queued'", [treatment])).rows[0];
    expect(pending).toBeDefined();

    const withdrawal = parse(`${header},status\n${treatmentRow},withdrawn\n${controlRow},withdrawn`);
    expect(await importEnrollments(runtime, withdrawal, false, { preview: true })).toMatchObject({
      updated: 2, rows: [
        { ownerCode: "shop-email", previousStatus: "active", status: "withdrawn", previousEmailArm: "weekly_email", emailArm: "weekly_email" },
        { ownerCode: "shop-control", previousStatus: "active", status: "withdrawn", previousEmailArm: "control", emailArm: "control" },
      ],
    });
    expect(await repo().memberFacts(treatment, ws, "weekly_task")).toMatchObject({ kindAllowed: true, optedIn: true, experimentHeld: false });
    expect(await importEnrollments(runtime, withdrawal, true)).toMatchObject({ updated: 2 });
    expect(await importEnrollments(runtime, baseline, true)).toMatchObject({ updated: 0, unchanged: 2 });

    const send = vi.fn(async () => ({ status: "accepted_by_provider" as const, providerMessageId: "unexpected-send" }));
    expect(await deliverMail({ repo: repo(), env, now: () => monday, transport: { send } })).toMatchObject({ sent: 0, held: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(await row(pending.id)).toMatchObject({ state: "held", hold_reason: "kind_disabled", to_address: null });
    expect(await repo().memberSwitches(ws, treatment)).toMatchObject({ weeklyTask: true });
    expect(await repo().memberFacts(treatment, ws, "rescan_complete")).toMatchObject({ kindAllowed: true, experimentHeld: false });

    const nextMonday = new Date(weeklyExpiresAt(monday).getTime() + 9 * 3600_000);
    expect(await pass(nextMonday)).toMatchObject({ considered: 2, enqueued: 2, held: 2 });
    const newerRows = await runtime.query("SELECT state,hold_reason,to_address FROM mail_outbox WHERE dedupe_key=$1", [weeklyWeekLabel(nextMonday)]);
    expect(newerRows.rows).toEqual(Array(2).fill({ state: "held", hold_reason: "kind_disabled", to_address: null }));

    await enrollment(treatment, "not_run", "active", "new-pilot");
    expect(await repo().memberFacts(treatment, ws, "weekly_task")).toMatchObject({ kindAllowed: false });
    await runtime.query(`UPDATE owner_pilot_enrollments
      SET email_arm='weekly_email', email_arm_assigned_at=statement_timestamp() + interval '1 day'
      WHERE cohort='new-pilot'`);
    expect(await repo().memberFacts(treatment, ws, "weekly_task")).toMatchObject({ kindAllowed: false });
    await runtime.query(`UPDATE owner_pilot_enrollments
      SET email_arm_assigned_at=statement_timestamp() WHERE cohort='new-pilot'`);
    expect(await repo().memberFacts(treatment, ws, "weekly_task")).toMatchObject({ kindAllowed: true, experimentHeld: false });
  });

  it("sends the approved weekly email with the task link and an unsubscribe header", async () => {
    const ws = await workspace({ slug: "fixture" });
    const u = await user();
    const id = randomUUID();
    await member(ws, u, { mailWeeklyTask: true });
    const taskId = await action(ws);
    const locationId = (await runtime.query(
      "INSERT INTO locations(workspace_id,slug,name) VALUES($1,'main','Main') RETURNING id", [ws],
    )).rows[0].id;
    await runtime.query("UPDATE actions SET location_id=$2 WHERE id=$1", [taskId, locationId]);
    await runtime.query("UPDATE workspace_members SET location_scope=ARRAY[$3::uuid] WHERE workspace_id=$1 AND user_id=$2", [ws, u, locationId]);
    const pending = weeklyRow({ id, workspace_id: ws, user_id: u, expires_at: new Date(Date.now() + 3600_000) });
    pending.payload.taskPath = `/owner/fixture/actions/${taskId}?location=main`;
    await repo().insert([pending]);

    // The row is stamped with the database's clock, so the send time must come
    // from that same clock or a just-inserted row looks not-yet-due.
    const now = (await runtime.query<{ t: Date }>("SELECT clock_timestamp() + interval '1 second' AS t")).rows[0]!.t;
    const sent: Array<{ subject: string; text: string; headers?: Record<string, string> }> = [];
    const summary = await deliverMail({
      repo: repo(),
      env: openEnv,
      now: () => now,
      transport: {
        send: async (message) => {
          sent.push({ subject: message.subject, text: message.text, headers: message.headers });
          return { status: "accepted_by_provider", providerMessageId: "fixture-mail" };
        },
      },
    });

    expect(summary.sent).toBe(1);
    expect(sent[0]!.subject).toBe("One shop task this week: Fixture Kitchen");
    expect(sent[0]!.text).toContain("Write an Instagram caption");
    expect(sent[0]!.text).toContain(`https://fixture.example.test/en/owner/fixture/actions/${taskId}?location=main`);
    expect(sent[0]!.headers?.["List-Unsubscribe"]).toContain("/api/mail/unsubscribe?token=");
    expect(await row(id)).toMatchObject({ state: "sent", provider_message_id: "fixture-mail" });
  });

  it.each(["dismissed", "delivered", "outside scope", "shop renamed"])("holds a queued weekly row when its task becomes %s", async (change) => {
    const ws = await workspace({ slug: "fixture" });
    const u = await user();
    await member(ws, u, { mailWeeklyTask: true });
    const taskId = await action(ws);
    const locationId = (await runtime.query(
      "INSERT INTO locations(workspace_id,slug,name) VALUES($1,'main','Main') RETURNING id", [ws],
    )).rows[0].id;
    await runtime.query("UPDATE actions SET location_id=$2 WHERE id=$1", [taskId, locationId]);
    const candidate = await weeklyTaskRepository(runtime).pickFor(u);
    expect(candidate?.choice.taskPath).toBe(`/owner/fixture/actions/${taskId}?location=main`);
    const pending = weeklyRow({ workspace_id: ws, user_id: u, expires_at: new Date(Date.now() + 3600_000) });
    pending.payload.taskPath = candidate!.choice.taskPath;
    await repo().insert([pending]);

    if (change === "dismissed") {
      await runtime.query("UPDATE actions SET action_state='dismissed' WHERE id=$1", [taskId]);
    } else if (change === "delivered") {
      const version = (await runtime.query(`
        INSERT INTO output_versions(workspace_id,action_id,version_no,body,author_type,approval_state)
        VALUES($1,$2,1,'Fixture','user','approved') RETURNING id`, [ws, taskId])).rows[0].id;
      await runtime.query(`
        INSERT INTO deliveries(workspace_id,version_id,mode,state,counted,idempotency_key,created_by)
        VALUES($1,$2,'export','exported',true,$3,$4)`, [ws, version, randomUUID(), u]);
    } else if (change === "outside scope") {
      await runtime.query("UPDATE workspace_members SET location_scope='{}' WHERE workspace_id=$1 AND user_id=$2", [ws, u]);
    } else {
      await runtime.query("UPDATE workspaces SET slug='renamed-shop' WHERE id=$1", [ws]);
    }

    const send = vi.fn(async () => ({ status: "accepted_by_provider" as const, providerMessageId: "unexpected-send" }));
    const sendAt = (await runtime.query<{ t: Date }>("SELECT clock_timestamp() + interval '1 second' AS t")).rows[0]!.t;
    expect(await deliverMail({ repo: repo(), env: openEnv, now: () => sendAt, transport: { send } })).toMatchObject({ sent: 0, held: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(await row(pending.id)).toMatchObject({ state: "held", hold_reason: "kind_disabled" });
  });

  it("rehearses one allowlisted weekly delivery and honours its unsubscribe on the next Monday", async () => {
    const slug = `kitchen-${randomUUID().slice(0, 6)}`;
    const ws = await workspace({ slug, market: "hk" });
    const recipient = await user();
    const control = await user();
    const outsideAllowlist = await user();
    for (const userId of [recipient, control, outsideAllowlist]) {
      await member(ws, userId, { mailWeeklyTask: true, mailLocale: "zh-HK" });
    }
    await enrollment(control, "control");
    const actionId = await action(ws);
    const { address } = await repo().memberFacts(recipient, ws, "weekly_task");
    expect(address).toMatch(/@example\.test$/);
    const controlAddress = (await repo().memberFacts(control, ws, "weekly_task")).address;
    const env = { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1", MAIL_RECIPIENT_ALLOWLIST: `${address},${controlAddress}` };
    const monday = new Date(weeklyExpiresAt(new Date()).getTime() + 9 * 3600_000);
    const label = weeklyWeekLabel(monday);
    const pass = (clock: Date) => sendWeeklyTaskMail({
      now: () => clock, env, repo: repo(), tasks: weeklyTaskRepository(runtime),
    });
    const receiptQuery = await readFile(new URL("../../docs/operations/check-weekly-staff-send.sql", import.meta.url), "utf8");
    const boundReceiptQuery = receiptQuery
      .replace("NULL::text AS requested_week", "$1::text AS requested_week")
      .replace("NULL::uuid AS staff_user_id", "$2::uuid AS staff_user_id")
      .replace("NULL::text AS staff_address", "$3::text AS staff_address")
      .replace("NULL::text AS expected_locale", "$4::text AS expected_locale");
    const receipt = (dbWeek = label, userId = recipient, expectedAddress = address, locale = "zh-HK") =>
      runtime.query(boundReceiptQuery, [dbWeek, userId, expectedAddress, locale]);
    expect((await runtime.query(receiptQuery)).rows).toEqual([]);
    expect((await receipt()).rows).toEqual([{
      week: label, staff_weekly_rows: "0", staff_control_holds: "0", sent_weekly_rows: "0", matching_staff_receipts: "0", staff_accepted_at: null,
      staff_state: null, staff_hold_reason: null, staff_receipt_status: "absent", other_pending_weekly_rows: "0", staff_receipt_timing: null,
    }]);

    expect(await pass(monday)).toMatchObject({ state: "ran", considered: 3, enqueued: 3, held: 2, failed: 0 });
    expect((await receipt()).rows).toEqual([{
      week: label, staff_weekly_rows: "1", staff_control_holds: "0", sent_weekly_rows: "0", matching_staff_receipts: "0", staff_accepted_at: null,
      staff_state: "queued", staff_hold_reason: null, staff_receipt_status: "pending", other_pending_weekly_rows: "0", staff_receipt_timing: null,
    }]);
    expect((await receipt(label, control, controlAddress)).rows).toMatchObject([{
      staff_weekly_rows: "1", staff_control_holds: "1", matching_staff_receipts: "0", staff_state: "held",
      staff_hold_reason: "experiment_control", staff_receipt_status: "held", other_pending_weekly_rows: "1",
    }]);
    expect((await receipt(label, outsideAllowlist)).rows).toMatchObject([{
      staff_weekly_rows: "1", staff_control_holds: "0", matching_staff_receipts: "0", staff_state: "held",
      staff_hold_reason: "not_allowlisted", staff_receipt_status: "held", other_pending_weekly_rows: "1",
    }]);
    expect(await pass(monday)).toMatchObject({ considered: 0, enqueued: 0 });
    const send = vi.fn(async (_message: MailMessage) => ({ status: "accepted_by_provider" as const, providerMessageId: "fixture-message" }));
    const deliver = () => deliverMail({ repo: repo(), env, now: () => monday, transport: { send } });
    expect(await deliver()).toMatchObject({ sent: 1, held: 0 });
    expect(await deliver()).toMatchObject({ sent: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    const [accepted] = (await receipt(label, recipient, ` ${address!.toUpperCase()} `)).rows;
    expect(accepted).toEqual({
      week: label, staff_weekly_rows: "1", staff_control_holds: "0", sent_weekly_rows: "1", matching_staff_receipts: "1", staff_accepted_at: expect.any(Date),
      staff_state: "sent", staff_hold_reason: null, staff_receipt_status: "matched", other_pending_weekly_rows: "0", staff_receipt_timing: expect.any(String),
    });
    // The simulated Monday advances the sender clock. Adjust its stored receipt
    // in this disposable database to test exact boundaries independently.
    const weekStart = new Date(monday.getTime() - 9 * 3600_000);
    const weekEnd = weeklyExpiresAt(monday);
    for (const { boundary, offset, timing } of [
      { boundary: weekStart, offset: "-1 microsecond", timing: "before_week" },
      { boundary: weekStart, offset: "0 seconds", timing: "within_week" },
      { boundary: weekEnd, offset: "-1 microsecond", timing: "within_week" },
      { boundary: weekEnd, offset: "0 seconds", timing: "after_week" },
    ]) {
      await runtime.query(`UPDATE mail_outbox SET sent_at=$3::timestamptz + $4::interval
        WHERE user_id=$1 AND kind='weekly_task' AND dedupe_key=$2`, [recipient, label, boundary, offset]);
      expect((await receipt()).rows).toMatchObject([{
        staff_receipt_status: "matched", matching_staff_receipts: "1", staff_receipt_timing: timing,
      }]);
    }
    expect((await receipt(label, outsideAllowlist)).rows).toMatchObject([{
      staff_weekly_rows: "1", sent_weekly_rows: "1", matching_staff_receipts: "0", staff_accepted_at: null,
      staff_state: "held", staff_hold_reason: "not_allowlisted", staff_receipt_status: "held", other_pending_weekly_rows: "0",
    }]);
    for (const miss of [
      await receipt(label, recipient, "wrong-address@example.test"),
      await receipt(label, recipient, address, "en"),
    ]) {
      expect(miss.rows).toMatchObject([{
        staff_weekly_rows: "1", sent_weekly_rows: "1", matching_staff_receipts: "0", staff_accepted_at: null,
        staff_state: "sent", staff_receipt_status: "receipt_mismatch", staff_receipt_timing: null,
      }]);
    }
    expect((await receipt(label, recipient, " ")).rows).toEqual([]);
    for (const invalid of ["invalid-week", "2027-W53", "0000-W01", "2026-W00", "2026-W53\n"]) {
      expect((await receipt(invalid)).rows).toEqual([{
        week: null, staff_weekly_rows: null, staff_control_holds: null, sent_weekly_rows: null,
        matching_staff_receipts: null, staff_accepted_at: null, staff_state: null, staff_hold_reason: null,
        staff_receipt_status: "invalid_week", other_pending_weekly_rows: null, staff_receipt_timing: null,
      }]);
    }
    expect((await receipt("2026-W53")).rows).toMatchObject([
      { week: "2026-W53", staff_receipt_status: "absent", staff_weekly_rows: "0" },
    ]);
    const message = send.mock.calls[0]![0];
    expect(message.to).toBe(address);
    expect(message.text).toContain("寫帖文");
    expect(message.text).toContain(`${openEnv.APP_ORIGIN}/zh-HK/owner/${slug}/actions/${actionId}`);
    const link = message.headers?.["List-Unsubscribe"]?.match(/^<([^>]+)>$/)?.[1];
    expect(link).toBeDefined();
    expect(message.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");

    vi.stubEnv("MAIL_UNSUBSCRIBE_SECRET", openEnv.MAIL_UNSUBSCRIBE_SECRET);
    vi.stubEnv("RATE_LIMIT_SECRET", "r".repeat(32));
    try {
      const response = await unsubscribe(new Request(link!, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "127.0.0.1" },
        body: "List-Unsubscribe=One-Click",
      }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await repo().memberSwitches(ws, recipient)).toMatchObject({ weeklyTask: false });
    const nextMonday = new Date(weeklyExpiresAt(monday).getTime() + 9 * 3600_000);
    expect(await pass(nextMonday)).toMatchObject({ considered: 2, enqueued: 2, held: 2 });
    const rows = (await runtime.query("SELECT user_id, state, hold_reason FROM mail_outbox WHERE dedupe_key=$1", [label])).rows;
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(expect.arrayContaining([
      { user_id: recipient, state: "sent", hold_reason: null },
      { user_id: control, state: "held", hold_reason: "experiment_control" },
      { user_id: outsideAllowlist, state: "held", hold_reason: "not_allowlisted" },
    ]));
    expect((await runtime.query("SELECT dedupe_key FROM mail_outbox WHERE user_id=$1", [recipient])).rows).toEqual([{ dedupe_key: label }]);
  });

  it("rechecks the staff allowlist on a retry and keeps the terminal hold for its week", async () => {
    const ws = await workspace();
    const recipient = await user();
    await member(ws, recipient, { role: "owner", mailWeeklyTask: true });
    await action(ws);
    const outbox = repo();
    const { address } = await outbox.memberFacts(recipient, ws, "weekly_task");
    expect(address).toMatch(/@example\.test$/);
    const allowed = { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1", MAIL_RECIPIENT_ALLOWLIST: ` ${address!.toUpperCase()} , staff@example.test ` };
    const restricted = { ...allowed, MAIL_RECIPIENT_ALLOWLIST: "staff@example.test" };
    const monday = new Date(weeklyExpiresAt(new Date()).getTime() + 9 * 3600_000);
    const pass = (clock: Date) => sendWeeklyTaskMail({ now: () => clock, env: allowed, repo: outbox, tasks: weeklyTaskRepository(runtime) });
    expect(await pass(monday)).toMatchObject({ considered: 1, enqueued: 1, held: 0 });
    const label = weeklyWeekLabel(monday);
    const [pending] = (await runtime.query("SELECT id FROM mail_outbox WHERE user_id=$1 AND dedupe_key=$2", [recipient, label])).rows;
    expect(pending).toBeDefined();
    const firstSend = vi.fn(async () => ({ status: "failed" as const, error: "timeout" }));
    expect(await deliverMail({ repo: outbox, env: allowed, now: () => monday, transport: { send: firstSend } }))
      .toMatchObject({ retried: 1, sent: 0 });
    expect(firstSend).toHaveBeenCalledTimes(1);
    const retryAt = new Date(monday.getTime() + 5 * 60_000);
    expect(await row(pending.id)).toMatchObject({ state: "retry", next_attempt_at: retryAt, to_address: address });

    const send = vi.fn(async (_message: MailMessage) => ({ status: "accepted_by_provider" as const, providerMessageId: "fixture-accepted" }));
    expect(await deliverMail({ repo: outbox, env: { ...restricted, MAIL_PAUSED: "true" }, now: () => retryAt, transport: { send } }))
      .toMatchObject({ paused: true, sent: 0, held: 0 });
    expect(await row(pending.id)).toMatchObject({ state: "retry", attempts: 1, next_attempt_at: retryAt, to_address: address });
    expect(await deliverMail({ repo: outbox, env: restricted, now: () => retryAt, transport: { send } }))
      .toMatchObject({ paused: false, sent: 0, held: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(await row(pending.id)).toMatchObject({ state: "held", hold_reason: "not_allowlisted", to_address: null, lease_until: null });

    expect(await pass(retryAt)).toMatchObject({ considered: 0, enqueued: 0 });
    expect(await deliverMail({ repo: outbox, env: allowed, now: () => retryAt, transport: { send } }))
      .toMatchObject({ sent: 0, held: 0, retried: 0 });
    expect(send).not.toHaveBeenCalled();
    const nextMonday = new Date(weeklyExpiresAt(monday).getTime() + 9 * 3600_000);
    expect(await pass(nextMonday)).toMatchObject({ considered: 1, enqueued: 1, held: 0 });
    expect(await deliverMail({ repo: outbox, env: allowed, now: () => nextMonday, transport: { send } })).toMatchObject({ sent: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].to).toBe(address);
    expect((await runtime.query("SELECT dedupe_key, state, hold_reason FROM mail_outbox WHERE user_id=$1 ORDER BY dedupe_key", [recipient])).rows).toEqual([
      { dedupe_key: label, state: "held", hold_reason: "not_allowlisted" },
      { dedupe_key: weeklyWeekLabel(nextMonday), state: "sent", hold_reason: null },
    ]);
  });

  it("drains a paused weekly row after reopening delivery with the enqueue flag still closed", async () => {
    const ws = await workspace();
    const recipient = await user();
    await member(ws, recipient, { mailWeeklyTask: true });
    await action(ws);
    const outbox = repo();
    const tasks = weeklyTaskRepository(runtime);
    const { address } = await outbox.memberFacts(recipient, ws, "weekly_task");
    expect(address).toMatch(/@example\.test$/);
    const paused = { ...openEnv, MAIL_RECIPIENT_ALLOWLIST: address!, WEEKLY_TASK_MAIL_ENABLED: "1", MAIL_PAUSED: "true" };
    const monday = new Date(weeklyExpiresAt(new Date()).getTime() + 9 * 3600_000);
    const label = weeklyWeekLabel(monday);
    const send = vi.fn(async (_message: MailMessage) => ({ status: "accepted_by_provider" as const, providerMessageId: "fixture-drain" }));
    const runEnqueue = (env: Record<string, string | undefined>) => sendWeeklyTaskMail({ env, now: () => monday, repo: outbox, tasks });
    const runDelivery = (env: Record<string, string | undefined>) => deliverMail({ env, now: () => monday, repo: outbox, transport: { send } });
    const readStates = async () => (await runtime.query("SELECT user_id, state, attempts, dedupe_key FROM mail_outbox")).rows;
    expect(await runEnqueue(paused)).toMatchObject({ state: "ran", enqueued: 1, held: 0 });
    expect(await runDelivery(paused)).toMatchObject({ paused: true, sent: 0 });
    expect(await readStates()).toEqual([{ user_id: recipient, state: "queued", attempts: 0, dedupe_key: label }]);
    expect(send).not.toHaveBeenCalled();

    const secondOwner = await user();
    await member(ws, secondOwner, { mailWeeklyTask: true });
    const secondAddress = (await outbox.memberFacts(secondOwner, ws, "weekly_task")).address;
    expect(secondAddress).toMatch(/@example\.test$/);
    expect(await tasks.pickFor(secondOwner)).toMatchObject({ choice: { workspaceId: ws } });
    const pausedAndClosed = { ...paused, MAIL_RECIPIENT_ALLOWLIST: `${address},${secondAddress}`, WEEKLY_TASK_MAIL_ENABLED: undefined };
    expect(await runEnqueue(pausedAndClosed)).toMatchObject({ state: "disabled", enqueued: 0 });
    expect(await runDelivery(pausedAndClosed)).toMatchObject({ paused: true, sent: 0 });
    expect(await readStates()).toEqual([{ user_id: recipient, state: "queued", attempts: 0, dedupe_key: label }]);

    const drainOnly = { ...pausedAndClosed, MAIL_PAUSED: undefined };
    expect(await runEnqueue(drainOnly)).toMatchObject({ state: "disabled", enqueued: 0 });
    expect(await runDelivery(drainOnly)).toMatchObject({ paused: false, sent: 1 });
    expect(await runDelivery(drainOnly)).toMatchObject({ paused: false, sent: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].to).toBe(address);
    expect(await readStates()).toEqual([{ user_id: recipient, state: "sent", attempts: 1, dedupe_key: label }]);
  });

  it("leaves a committed weekly row deliverable when the enqueue window closes during the batch", async () => {
    const ws = await workspace();
    const owners = [await user(), await user()].sort();
    for (const ownerId of owners) await member(ws, ownerId, { mailWeeklyTask: true });
    await action(ws);
    const outbox = repo();
    const tasks = weeklyTaskRepository(runtime);
    const env = { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1" };
    const closesAt = new Date(weeklyExpiresAt(new Date()).getTime() + 10 * 3600_000);
    let clock = new Date(closesAt.getTime() - 1);
    const label = weeklyWeekLabel(clock);
    const insert = vi.fn(async (rows: OutboxInsert[]) => {
      const inserted = await outbox.insert(rows);
      clock = closesAt;
      return inserted;
    });
    const pickFor = vi.fn(tasks.pickFor);
    const pass = () => sendWeeklyTaskMail({ now: () => clock, env, repo: { ...outbox, insert }, tasks: { ...tasks, pickFor } });
    expect(await pass()).toEqual({ state: "ran", considered: 1, enqueued: 1, held: 0, failed: 0, deferred: true });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(pickFor).toHaveBeenCalledExactlyOnceWith(owners[0]);
    expect(await pass()).toMatchObject({ state: "not_due", considered: 0, enqueued: 0, deferred: false });

    const send = vi.fn(async () => ({ status: "accepted_by_provider" as const, providerMessageId: "fixture-window-closed" }));
    expect(await deliverMail({ repo: outbox, env, now: () => clock, transport: { send } })).toMatchObject({ sent: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await runtime.query("SELECT user_id, state, dedupe_key FROM mail_outbox")).rows).toEqual([
      { user_id: owners[0], state: "sent", dedupe_key: label },
    ]);
  });

  it("advances the next bounded batch past owners with no task or an existing decision", async () => {
    const sortedUserIds = [await user(), await user(), await user()].sort();
    const noTask = await workspace();
    const firstShop = await workspace();
    const secondShop = await workspace();
    await member(noTask, sortedUserIds[0]!, { mailWeeklyTask: true });
    await member(firstShop, sortedUserIds[1]!, { mailWeeklyTask: true });
    await member(secondShop, sortedUserIds[2]!, { mailWeeklyTask: true });
    await action(firstShop);
    await action(secondShop);
    await enrollment(sortedUserIds[1]!, "control");

    const pass = () => sendWeeklyTaskMail({
      now: () => new Date("2026-11-16T01:00:00.000Z"),
      env: { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1" },
      repo: repo(),
      tasks: weeklyTaskRepository(runtime),
      batchLimit: 1,
    });
    expect(await pass()).toMatchObject({ considered: 1, enqueued: 1, held: 1 });
    expect(await pass()).toMatchObject({ considered: 1, enqueued: 1, held: 0 });
    expect(await pass()).toMatchObject({ considered: 0, enqueued: 0 });
    const outbox = (await runtime.query("SELECT user_id, state, hold_reason FROM mail_outbox ORDER BY user_id")).rows;
    expect(outbox).toEqual([
      { user_id: sortedUserIds[1], state: "held", hold_reason: "experiment_control" },
      { user_id: sortedUserIds[2], state: "queued", hold_reason: null },
    ]);
  });

  it("enqueues the other owner after a temporary lookup failure and retries only the missing decision", async () => {
    const owners = [await user(), await user()].sort();
    for (const owner of owners) {
      const ws = await workspace();
      await member(ws, owner, { mailWeeklyTask: true });
      await action(ws);
    }
    const tasks = weeklyTaskRepository(runtime);
    const pickFor = vi.fn(tasks.pickFor).mockRejectedValueOnce(new Error("fixture lookup failed"));
    const monday = new Date("2026-11-16T01:00:00.000Z").getTime();
    const pass = (tick: number) => sendWeeklyTaskMail({
      now: () => new Date(monday + tick * 300_000),
      env: { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1" },
      repo: repo(),
      tasks: { ...tasks, pickFor },
      batchLimit: 2,
    });

    expect(await pass(0)).toMatchObject({ considered: 2, enqueued: 1, failed: 1 });
    expect((await runtime.query("SELECT user_id FROM mail_outbox")).rows).toEqual([{ user_id: owners[1] }]);
    expect(await pass(1)).toMatchObject({ considered: 1, enqueued: 1, failed: 0 });
    expect(await pass(2)).toMatchObject({ considered: 0, enqueued: 0, failed: 0 });
    expect(pickFor.mock.calls.map(([owner]) => owner)).toEqual([owners[0], owners[1], owners[0]]);
    expect((await runtime.query("SELECT user_id FROM mail_outbox ORDER BY user_id")).rows).toEqual(owners.map(owner => ({ user_id: owner })));
  });

  it("drains the first 100 owners' weekly queue in bounded ticks and retries one message", async () => {
    await runtime.query(`
      WITH shops AS (
        INSERT INTO workspaces(slug,market)
        SELECT 'queue-shop-' || n, 'hk' FROM generate_series(1, 100) n
        RETURNING id, substring(slug FROM '[0-9]+$')::int AS n
      ), owners AS (
        INSERT INTO app_users(email)
        SELECT 'queue-owner-' || n || '@example.test' FROM generate_series(1, 100) n
        RETURNING id, email, substring(email FROM '[0-9]+')::int AS n
      ), memberships AS (
        INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at,mail_weekly_task)
        SELECT shops.id, owners.id, owners.email, 'owner', now(), true FROM shops JOIN owners USING (n)
      ), cohort AS (
        INSERT INTO owner_pilot_enrollments(cohort,owner_code,owner_user_id,market,enrolled_at,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order,email_arm)
        SELECT 'queue-cohort', 'queue-owner-' || n, id, 'hk', now(), 'direct', 'none', 'staff_assigned', 'email', 'not_run',
               CASE WHEN n <= 40 THEN 'control' ELSE 'weekly_email' END
          FROM owners
      )
      INSERT INTO actions(workspace_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,action_state)
      SELECT id,'social-post','{"zh-HK":"寫帖文"}','{}','{}','medium',50,'[]',10,'Live','queue-task-' || n,'recommended'
        FROM shops WHERE n <= 80`);

    const allowlist = Array.from({ length: 30 }, (_, i) => `queue-owner-${i + 41}@example.test`);
    const env = { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1", MAIL_RECIPIENT_ALLOWLIST: allowlist.join(",") };
    const monday = weeklyExpiresAt(new Date()).getTime() + 9 * 3600_000;
    const tasks = weeklyTaskRepository(runtime);
    const outbox = repo();
    let providerAttempts = 0;
    const send = vi.fn(async (_message: MailMessage) => {
      providerAttempts += 1;
      return providerAttempts === 1
        ? { status: "failed" as const, error: "fixture_retry" }
        : { status: "accepted_by_provider" as const, providerMessageId: randomUUID() };
    });
    let sent = 0;
    let retried = 0;
    for (let tick = 0; tick < 6; tick++) {
      const clock = () => new Date(monday + tick * 5 * 60_000);
      const enqueue = await sendWeeklyTaskMail({ now: clock, env, repo: outbox, tasks, batchLimit: 20 });
      const expectedBatch = tick < 4 ? 20 : 0;
      expect(enqueue).toMatchObject({ considered: expectedBatch, enqueued: expectedBatch, failed: 0 });
      const result = await deliverMail({ repo: outbox, env, now: clock, transport: { send } });
      expect(result.sent + result.retried).toBeLessThanOrEqual(10);
      expect(result).toMatchObject({ held: 0, dead: 0, expired: 0 });
      sent += result.sent;
      retried += result.retried;
    }
    expect({ sent, retried }).toEqual({ sent: 30, retried: 1 });
    const attempts = send.mock.calls.map(([message]) => message);
    expect(attempts).toHaveLength(31);
    expect([...new Set(attempts.map(message => message.to))].sort()).toEqual([...allowlist].sort());
    const retriedMessage = attempts[0]!;
    expect(attempts.filter(message => message.dedupeKey === retriedMessage.dedupeKey)).toEqual([retriedMessage, retriedMessage]);
    const states = (await runtime.query(`SELECT state, hold_reason, count(*)::int AS total
      FROM mail_outbox GROUP BY state, hold_reason ORDER BY state, hold_reason`)).rows;
    expect(states).toEqual([
      { state: "held", hold_reason: "experiment_control", total: 40 },
      { state: "held", hold_reason: "not_allowlisted", total: 10 },
      { state: "sent", hold_reason: null, total: 30 },
    ]);
    expect((await runtime.query(`SELECT count(DISTINCT user_id)::int AS owners, count(DISTINCT dedupe_key)::int AS weeks
      FROM mail_outbox WHERE kind='weekly_task'`)).rows).toEqual([{ owners: 80, weeks: 1 }]);
  });

  it("picks a task only from a shop where the member opted in", async () => {
    const optedInShop = await workspace();
    const optedOutShop = await workspace();
    const u = await user();
    await member(optedInShop, u, { mailWeeklyTask: true });
    await member(optedOutShop, u);
    const eligible = await action(optedInShop, { state: "needs_input" });
    await action(optedOutShop, { state: "recommended" });

    const tasks = weeklyTaskRepository(runtime);
    expect(await tasks.pickFor(u)).toMatchObject({ choice: { actionId: eligible, workspaceId: optedInShop } });
    const summary = await sendWeeklyTaskMail({
      now: () => new Date("2026-11-16T01:00:00.000Z"),
      env: { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1" },
      repo: repo(), tasks,
    });
    expect(summary).toMatchObject({ considered: 1, enqueued: 1, held: 0 });
    const stored = (await runtime.query("SELECT workspace_id, state FROM mail_outbox")).rows;
    expect(stored).toEqual([{ workspace_id: optedInShop, state: "queued" }]);
  });

  it("names the task in the shop's market language when the member has no mail locale", async () => {
    const ws = await workspace({ market: "hk" });
    const u = await user();
    await member(ws, u, { mailWeeklyTask: true });
    await action(ws);

    const summary = await sendWeeklyTaskMail({
      now: () => new Date("2026-11-16T01:00:00.000Z"),
      env: { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1" },
      repo: repo(),
      tasks: weeklyTaskRepository(runtime),
    });

    expect(summary).toMatchObject({ state: "ran", enqueued: 1 });
    const stored = (await runtime.query("SELECT payload, locale FROM mail_outbox WHERE kind='weekly_task'")).rows[0];
    expect(stored.locale).toBe("zh-HK");
    expect(stored.payload.taskTitle).toBe("寫帖文");
  });

  it("sends nothing from the pass when the owner's shops have no open task", async () => {
    const ws = await workspace();
    const u = await user();
    await member(ws, u, { mailWeeklyTask: true });
    await action(ws, { state: "dismissed" });

    const summary = await sendWeeklyTaskMail({
      now: () => new Date("2026-11-16T01:00:00.000Z"),
      env: { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1" },
      repo: repo(),
      tasks: weeklyTaskRepository(runtime),
    });

    expect(summary).toEqual({ state: "ran", considered: 0, enqueued: 0, held: 0, failed: 0, deferred: false });
    expect((await runtime.query("SELECT count(*)::int AS n FROM mail_outbox")).rows[0].n).toBe(0);
  });
});
