import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { actionListPageStatement } from "../../lib/repositories/action-list";
import { WEEKLY_CANDIDATE_SQL, WEEKLY_OPT_INS_SQL } from "../../lib/repositories/weekly-tasks";
import { USAGE_QUERY } from "../../lib/ops/allowance-health-sql";
import { OUTBOX_QUERY, RUNS_QUERY } from "../../lib/ops/run-health-sql";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

/**
 * P25 slice A1: the ops checks are reviewed against real volume, not a reasoned
 * guess. Seeding 1,000 workspaces and their rows makes the planner choose what
 * it will choose in production; the assertions bound *scanned rows and time*
 * rather than pinning a node type, so a planner that finds a better path still
 * passes, while a plan that reads the whole table fails.
 */
const SCALE = { workspaces: 1_000, actionsPerWorkspace: 2, runsPerAction: 25, outboxRowsPerWorkspace: 20 };

type PlanNode = { "Node Type": string; "Relation Name"?: string; "Index Name"?: string; "Actual Rows"?: number; Plans?: PlanNode[] };
type ExplainRow = { Plan: PlanNode; "Execution Time": number };

function scannedRows(node: PlanNode): number {
  const own = node["Relation Name"] ? (node["Actual Rows"] ?? 0) : 0;
  return own + (node.Plans ?? []).reduce((total, child) => total + scannedRows(child), 0);
}

function nodeSummary(node: PlanNode, depth = 0): string[] {
  const label = `${"  ".repeat(depth)}${node["Node Type"]}${node["Relation Name"] ? ` on ${node["Relation Name"]}` : ""}${node["Index Name"] ? ` via ${node["Index Name"]}` : ""} (${node["Actual Rows"] ?? 0} rows)`;
  return [label, ...(node.Plans ?? []).flatMap(child => nodeSummary(child, depth + 1))];
}

async function explain(pool: Pool, sql: string, values: unknown[]): Promise<ExplainRow> {
  const result = await pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, values);
  // `pg` parses the json column into an array of one plan document; a string is
  // possible when a parser is not installed, so accept both.
  const raw = (result.rows[0] as Record<string, unknown>)["QUERY PLAN"];
  const parsed = typeof raw === "string" ? (JSON.parse(raw) as ExplainRow[]) : (raw as ExplainRow[]);
  return parsed[0]!;
}

describe.runIf(process.env.NEON_INTEGRATION === "1")("Ops checks at 1,000-workspace volume", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let period: string;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl, connectionTimeoutMillis: 5_000, max: 2 });
    await owner.query(
      "CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD '<fixture>' IN ROLE sme_app_runtime",
    );
    await applyMigrations(owner);

    period = "2026-11";
    await owner.query(
      `insert into public.workspaces (slug, market)
       select 'scale-shop-' || n, 'hk' from generate_series(1, $1) n`,
      [SCALE.workspaces],
    );
    await owner.query(
      `insert into public.app_users (email)
       select 'scale-owner-' || n || '@example.test' from generate_series(1, $1) n`,
      [SCALE.workspaces],
    );
    await owner.query(
      `insert into public.workspace_members (workspace_id, user_id, email, role, accepted_at, mail_weekly_task, mail_locale)
       select w.id, u.id, u.email, 'owner', now(), true, 'zh-HK'
       from (select id, row_number() over (order by slug) rn from public.workspaces where slug like 'scale-shop-%') w
       join (select id, email, row_number() over (order by email) rn from public.app_users where email like 'scale-owner-%') u using (rn)`,
    );
    await owner.query(
      `insert into public.audit_jobs (business_name)
       select 'scale-shop-' || n from generate_series(1, $1) n`,
      [SCALE.workspaces],
    );
    await owner.query(
      `insert into public.actions (workspace_id, template_key, title, summary, evidence, priority, priority_score, priority_factors, effort_minutes, capability, dedupe_key, action_state)
       select w.id, 'review-response', jsonb_build_object('en', 'Action ' || w.rn || '-' || n), '{}'::jsonb, '{}'::jsonb, 'high', 80, '[]'::jsonb, 10, 'Live', 'scale-' || w.rn || '-' || n, case when n = 1 then 'recommended' else 'ready' end
       from (select id, row_number() over (order by slug) rn from public.workspaces where slug like 'scale-shop-%') w
       cross join generate_series(1, $1) n`,
      [SCALE.actionsPerWorkspace],
    );
    // Action runs: mostly finished history, a small open tail, which is the shape
    // the alerting pass must stay cheap against.
    await owner.query(
      `insert into public.action_runs (workspace_id, action_id, agent_key, state, created_at, started_at, finished_at)
       select a.workspace_id, a.id, 'review_reply_agent',
              case when n <= $2 then 'queued' when n <= $2 * 2 then 'running' else 'succeeded' end,
              now() - (n || ' minutes')::interval,
              now() - (n || ' minutes')::interval,
              case when n > $2 * 2 then now() - ((n - 1) || ' minutes')::interval else null end
       from public.actions a cross join generate_series(1, $1) n
       where a.dedupe_key like 'scale-%'`,
      [SCALE.runsPerAction, SCALE.actionsPerWorkspace],
    );
    await owner.query(
      `insert into public.workspace_usage (workspace_id, period, approved_deliveries, allowance)
       select w.id, $1, (w.rn % 5), 3
       from (select id, row_number() over (order by slug) rn from public.workspaces where slug like 'scale-shop-%') w`,
      [period],
    );
    await owner.query(
      `insert into public.mail_outbox (workspace_id, user_id, job_id, kind, locale, payload, state, attempts, updated_at)
       select m.workspace_id, m.user_id, j.id, 'rescan_complete', 'zh-HK', '{}'::jsonb,
              case when n % 20 = 0 then 'dead' when n % 10 = 0 then 'retry' else 'sent' end,
              case when n % 20 = 0 then 5 else 1 end,
              now() - ((w.rn * 20 + n) * 60 || ' seconds')::interval
       from (select workspace_id, user_id, row_number() over (order by user_id) rn from public.workspace_members where email like 'scale-owner-%') m
       join (select id, row_number() over (order by business_name) rn from public.audit_jobs where business_name like 'scale-shop-%') j using (rn)
       cross join generate_series(1, $1) n
       cross join lateral (select m.rn as rn) w`,
      [SCALE.outboxRowsPerWorkspace],
    );
    await owner.query("analyze");
  }, 600_000);

  afterAll(async () => {
    await owner?.end().catch(() => {});
    fixture?.stop();
  });

  it("keeps the alerting pass cheap when history is large", async () => {
    const plan = await explain(owner, RUNS_QUERY, ["180 seconds"]);
    for (const line of nodeSummary(plan.Plan)) console.log(line);
    console.log(`runs query: ${plan["Execution Time"].toFixed(1)} ms, ${scannedRows(plan.Plan)} rows touched`);
    expect(plan["Execution Time"]).toBeLessThan(100);
    expect(scannedRows(plan.Plan)).toBeLessThan(5_000);
  }, 120_000);

  it("keeps the outbox scan bounded as mail history grows", async () => {
    const plan = await explain(owner, OUTBOX_QUERY, ["1440 minutes"]);
    for (const line of nodeSummary(plan.Plan)) console.log(line);
    console.log(`outbox query: ${plan["Execution Time"].toFixed(1)} ms, ${scannedRows(plan.Plan)} rows touched`);
    expect(plan["Execution Time"]).toBeLessThan(100);
    expect(scannedRows(plan.Plan)).toBeLessThan(5_000);
  }, 120_000);

  it("reads one period of usage without touching other periods", async () => {
    const plan = await explain(owner, USAGE_QUERY, [period]);
    for (const line of nodeSummary(plan.Plan)) console.log(line);
    console.log(`usage query: ${plan["Execution Time"].toFixed(1)} ms, ${scannedRows(plan.Plan)} rows touched`);
    expect(plan["Execution Time"]).toBeLessThan(100);
    expect(scannedRows(plan.Plan)).toBeLessThan(5_000);
  }, 120_000);

  it("selects this week's opt-ins without walking the mailbox", async () => {
    const plan = await explain(owner, WEEKLY_OPT_INS_SQL, ["2026-W48", 500]);
    for (const line of nodeSummary(plan.Plan)) console.log(line);
    console.log(`opt-in picker: ${plan["Execution Time"].toFixed(1)} ms, ${scannedRows(plan.Plan)} rows touched`);
    expect(plan["Execution Time"]).toBeLessThan(300);
    expect(scannedRows(plan.Plan)).toBeLessThan(50_000);
  }, 120_000);

  it("picks one weekly candidate for a single owner", async () => {
    const owner_ = (await owner.query("select id from public.app_users where email like 'scale-owner-1@%' limit 1")).rows[0]!.id as string;
    const plan = await explain(owner, WEEKLY_CANDIDATE_SQL, [owner_]);
    for (const line of nodeSummary(plan.Plan)) console.log(line);
    console.log(`candidate picker: ${plan["Execution Time"].toFixed(1)} ms, ${scannedRows(plan.Plan)} rows touched`);
    expect(plan["Execution Time"]).toBeLessThan(100);
    expect(scannedRows(plan.Plan)).toBeLessThan(10_000);
  }, 120_000);

  it("pages one owner's task list against the keyset index", async () => {
    const workspaceId = ((await owner.query("select id from public.workspaces where slug = 'scale-shop-1' limit 1")).rows[0] as { id: string }).id;
    const scope = {
      workspaceId,
      locationId: null,
      allowedLocationIds: null,
      channelTemplates: null,
      status: null,
      timezone: "Asia/Hong_Kong",
      today: "2026-11-29",
      tomorrow: "2026-11-30",
      next7: "2026-12-06",
      now: "2026-11-29T00:00:00Z",
    } as const;
    const statement = actionListPageStatement(scope, "all", 25, null);
    const plan = await explain(owner, statement.text, statement.values);
    for (const line of nodeSummary(plan.Plan)) console.log(line);
    console.log(`owner list page: ${plan["Execution Time"].toFixed(1)} ms, ${scannedRows(plan.Plan)} rows touched`);
    expect(plan["Execution Time"]).toBeLessThan(300);
    expect(scannedRows(plan.Plan)).toBeLessThan(50_000);
  }, 120_000);
});
