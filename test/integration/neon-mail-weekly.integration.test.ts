import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { applyMigrations } from "../../scripts/neon/migrations";
import { MAIL_TEMPLATES_VERSION } from "../../lib/mail/availability";
import { deliverMail } from "../../lib/mail/deliver";
import { sendWeeklyTaskMail } from "../../lib/mail/send-weekly-tasks";
import { weeklyExpiresAt, weeklyWeekLabel } from "../../lib/mail/weekly-schedule";
import { mailOutboxRepository, type OutboxInsert } from "../../lib/repositories/mail-outbox";
import { weeklyTaskRepository } from "../../lib/repositories/weekly-tasks";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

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

  async function member(workspaceId: string, userId: string, opts: { mailWeeklyTask?: boolean; accepted?: boolean; mailLocale?: string } = {}): Promise<void> {
    // A workspace may hold exactly one owner, and the sole owner cannot be
    // removed; neither rule is what these cases test, so members are managers.
    await runtime.query(
      `INSERT INTO workspace_members(workspace_id,user_id,email,role,accepted_at,mail_weekly_task,mail_locale)
       VALUES($1,$2,$3,'manager',$4,$5,$6)`,
      [workspaceId, userId, `member-${randomUUID().slice(0, 6)}@example.test`, opts.accepted === false ? null : new Date(), opts.mailWeeklyTask ?? false, opts.mailLocale ?? null],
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

  async function enrollment(userId: string, arm: string, status = "active"): Promise<void> {
    await runtime.query(
      `INSERT INTO owner_pilot_enrollments(cohort,owner_code,owner_user_id,market,enrolled_at,status,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order,email_arm)
       VALUES('pilot-1',$1,$2,'hk','2026-10-01T00:00:00.000Z',$3,'direct','none','oauth_verified','whatsapp','not_run',$4)`,
      [`owner-${randomUUID().slice(0, 6)}`, userId, status, arm],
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

  it("claims the row with its week and expiry, then expires it once the week has passed", async () => {
    const ws = await workspace();
    const u = await user();
    const id = randomUUID();
    await repo().insert([weeklyRow({ id, workspace_id: ws, user_id: u })]);

    const now = (await runtime.query<{ t: Date }>("SELECT clock_timestamp() AS t")).rows[0]!.t;
    const [claimed] = await repo().claimDue(now, 10);
    expect(claimed).toMatchObject({ id, kind: "weekly_task", job_id: null, dedupe_key: week });

    const summary = await deliverMail({
      repo: repo(),
      env: openEnv,
      now: () => new Date(weekEnd.getTime() + 60_000),
      transport: { send: async () => ({ status: "accepted_by_provider", providerMessageId: "should-not-send" }) },
    });
    expect(summary.expired).toBe(1);
    expect(await row(id)).toMatchObject({ state: "expired" });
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

  it("sends the approved weekly email with the task link and an unsubscribe header", async () => {
    const ws = await workspace();
    const u = await user();
    const id = randomUUID();
    await member(ws, u, { mailWeeklyTask: true });
    await repo().insert([weeklyRow({ id, workspace_id: ws, user_id: u })]);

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
    expect(sent[0]!.text).toContain("https://fixture.example.test/en/owner/fixture/actions/a1");
    expect(sent[0]!.headers?.["List-Unsubscribe"]).toContain("/api/mail/unsubscribe?token=");
    expect(await row(id)).toMatchObject({ state: "sent", provider_message_id: "fixture-mail" });
  });

  it("runs the weekly pass from the real task picker and names an open action", async () => {
    const slug = `kitchen-${randomUUID().slice(0, 6)}`;
    const ws = await workspace({ slug, market: "hk" });
    const u = await user();
    await member(ws, u, { mailWeeklyTask: true, mailLocale: "en" });
    const actionId = await action(ws);

    const summary = await sendWeeklyTaskMail({
      now: () => new Date("2026-11-16T01:00:00.000Z"),
      env: { ...openEnv, WEEKLY_TASK_MAIL_ENABLED: "1" },
      repo: repo(),
      tasks: weeklyTaskRepository(runtime),
    });

    expect(summary).toEqual({ state: "ran", considered: 1, enqueued: 1, held: 0, failed: 0, deferred: false });
    const stored = (await runtime.query("SELECT * FROM mail_outbox WHERE kind='weekly_task'")).rows[0];
    expect(stored).toMatchObject({ user_id: u, workspace_id: ws, state: "queued", dedupe_key: "2026-W47", job_id: null });
    expect(stored.payload.taskPath).toBe(`/owner/${slug}/actions/${actionId}`);
    expect(stored.payload.taskTitle).toBe("Write an Instagram caption");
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

    expect(summary).toEqual({ state: "ran", considered: 1, enqueued: 0, held: 0, failed: 0, deferred: false });
    expect((await runtime.query("SELECT count(*)::int AS n FROM mail_outbox")).rows[0].n).toBe(0);
  });
});
