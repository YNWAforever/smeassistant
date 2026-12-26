import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";
import { artifactRepository } from "../../lib/repositories/artifacts";
import { reportSummaryRunRepository } from "../../lib/repositories/report-summary-runs";
import { generateMeteredSummary } from "../../lib/report/metered-summary";
import { checkAiBudget } from "../../lib/budgets/ai";

describe.runIf(process.env.NEON_INTEGRATION === "1")("Neon AI spend read", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let runtime: Pool;
  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");
    await applyMigrations(owner);
    const url = new URL(fixture.databaseUrl);
    url.username = "fixture_runtime";
    url.password = "fixture-only";
    runtime = new Pool({ connectionString: url.href });
  });
  beforeEach(async () => {
    await owner.query("DELETE FROM report_summary_runs");
    await runtime.query("DELETE FROM workspaces");
    vi.stubEnv("BUDGET_AI_USD_GLOBAL_24H", "20");
    vi.stubEnv("BUDGET_AI_USD_WORKSPACE_24H", "off");
    vi.stubEnv("AI_DRAFTS_PAUSED", "");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await Promise.all([owner?.end(), runtime?.end()]);
    fixture?.stop();
  });

  const workspace = async (slug: string) => (await runtime.query("INSERT INTO workspaces(slug) VALUES($1) RETURNING id", [slug])).rows[0].id as string;
  const action = async (workspaceId: string) =>
    (await runtime.query(
      "INSERT INTO actions(workspace_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key) VALUES($1,'review-response','{}','{}','[]','low',1,'{}',5,'Live',$2) RETURNING id",
      [workspaceId, `${workspaceId}:spend`],
    )).rows[0].id as string;
  const recordRun = (workspaceId: string, actionId: string, cost: number | null, age = "1 hour") =>
    runtime.query(
      "INSERT INTO action_runs(workspace_id,action_id,agent_key,state,cost_usd,created_at) VALUES($1,$2,'review_reply','succeeded',$3,now()-$4::interval)",
      [workspaceId, actionId, cost, age],
    );
  const report = async (workspaceId: string | null) =>
    (await runtime.query<{ id: string }>(
      "INSERT INTO audit_jobs(workspace_id,business_name,status,overall_score) VALUES($1,'Draft shop','done',62) RETURNING id",
      [workspaceId],
    )).rows[0].id;
  const reserveInput = (jobId: string) => ({ jobId, locale: "en" as const, model: "fixture-model" });

  it("sums recorded cost in the last 24 hours, globally and for one workspace", async () => {
    const mine = await workspace("spend-mine");
    const other = await workspace("spend-other");
    const a = await action(mine);
    const b = await action(other);
    await recordRun(mine, a, 5);
    await recordRun(mine, a, 100, "25 hours");
    await recordRun(mine, a, null);
    await recordRun(other, b, 3);
    expect(await artifactRepository(runtime).aiSpend24h(mine)).toEqual({ globalUsd: 8, workspaceUsd: 5, globalUsageUnknown: true, workspaceUsageUnknown: true });
    expect(await artifactRepository(runtime).aiSpend24h(other)).toEqual({ globalUsd: 8, workspaceUsd: 3, globalUsageUnknown: true });
  });

  it("reads zero, not nothing, when no run is recorded", async () => {
    expect(await artifactRepository(runtime).aiSpend24h(await workspace("spend-empty"))).toEqual({ globalUsd: 0, workspaceUsd: 0 });
  });
  it("includes Studio answer and classifier cost and marks missing Studio usage unknown", async () => {
    const mine = await workspace("spend-chat"), other = await workspace("spend-chat-other");
    const actor = (await runtime.query("INSERT INTO app_users(email) VALUES('spend-chat@example.test') RETURNING id")).rows[0].id as string;
    const chat = async (workspaceId: string) => (await runtime.query("INSERT INTO studio_conversations(workspace_id,created_by,title) VALUES($1,$2,'Spend') RETURNING id", [workspaceId, actor])).rows[0].id as string;
    const message = (conversation: string, workspaceId: string, seq: number, role: "user" | "assistant", cost: number | null, age = "1 hour") =>
      runtime.query("INSERT INTO studio_messages(conversation_id,workspace_id,seq,role,cost_usd,created_at) VALUES($1,$2,$3,$4,$5,now()-$6::interval)", [conversation, workspaceId, seq, role, cost, age]);
    const mineChat = await chat(mine), otherChat = await chat(other);
    await message(mineChat, mine, 1, "user", 99);
    await message(mineChat, mine, 2, "assistant", 2.5);
    await message(mineChat, mine, 3, "assistant", null);
    await runtime.query("INSERT INTO studio_messages(conversation_id,workspace_id,seq,role,cost_usd,created_at) VALUES($1,$2,2,'assistant',7,now()-interval '25 hours')", [otherChat, other]);
    await message(otherChat, other, 1, "assistant", 3);
    expect(await artifactRepository(runtime).aiSpend24h(mine)).toEqual({ globalUsd: 5.5, workspaceUsd: 2.5, globalUsageUnknown: true, workspaceUsageUnknown: true });
    expect(await artifactRepository(runtime).aiSpend24h(other)).toEqual({ globalUsd: 5.5, workspaceUsd: 3, globalUsageUnknown: true });
  });

  it("fails rather than answering when the read cannot run", async () => {
    const closed = new Pool({ connectionString: fixture.databaseUrl });
    await closed.end();
    await expect(artifactRepository(closed).aiSpend24h(await workspace("spend-closed"))).rejects.toThrow("artifact_operation_failed");
  });

  it("reserves one concurrent run per report and locale and refuses a cached locale", async () => {
    const mine = await workspace("summary-concurrent");
    const job = await report(mine);
    const runs = reportSummaryRunRepository(runtime);
    const attempts = await Promise.all([runs.reserve(reserveInput(job)), runs.reserve(reserveInput(job))]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    expect(await runs.reserve({ ...reserveInput(job), locale: "zh-TW" })).toBeTruthy();
    await runtime.query("UPDATE audit_jobs SET summary_zh='Previously cached base' WHERE id=$1", [job]);
    expect(await runs.reserve({ ...reserveInput(job), locale: "zh-HK" })).toBeNull();
    expect((await runtime.query("SELECT locale, workspace_id FROM report_summary_runs WHERE job_id=$1 ORDER BY locale", [job])).rows)
      .toEqual([{ locale: "en", workspace_id: mine }, { locale: "zh-TW", workspace_id: mine }]);
  });

  it("records provider usage durably and lets it refuse another summary and an action run", async () => {
    const mine = await workspace("summary-metered");
    const other = await workspace("summary-metered-other");
    const job = await report(mine);
    const nextJob = await report(mine);
    const otherJob = await report(other);
    vi.stubEnv("LLM_COST_PER_1K_INPUT_TOKENS_USD", "0.01");
    vi.stubEnv("LLM_COST_PER_1K_OUTPUT_TOKENS_USD", "0.04");
    vi.stubEnv("BUDGET_AI_USD_WORKSPACE_24H", "0.02");
    const runs = reportSummaryRunRepository(runtime);
    const generate = vi.fn(async () => ({
      ok: true as const, result: { text: "Fixture summary.", usage: { inputTokens: 1_000, outputTokens: 250 } },
    }));
    const input = { business_name: "Fixture", industry: "retail", district: "Central", overall_score: 62, top_findings: [] };

    expect(await generateMeteredSummary(job, input, "en", { runs, generate, model: () => "fixture-model" })).toBe("Fixture summary.");
    expect(await generateMeteredSummary(nextJob, input, "en", { runs, generate, model: () => "fixture-model" })).toBeNull();
    expect(generate).toHaveBeenCalledTimes(1);
    const { rows: [saved] } = await runtime.query(
      "SELECT finished_at,model,workspace_id,input_tokens,output_tokens,cost_usd FROM report_summary_runs WHERE job_id=$1",
      [job],
    );
    expect(saved).toEqual({ finished_at: expect.any(Date), model: "fixture-model", workspace_id: mine, input_tokens: 1_000, output_tokens: 250, cost_usd: "0.02" });
    expect(await checkAiBudget(() => artifactRepository(runtime).aiSpend24h(mine), { entry: "ai_run" }))
      .toEqual({ allowed: false, scope: "ai_workspace" });
    expect(await runs.reserve(reserveInput(otherJob))).toBeTruthy();

    vi.stubEnv("BUDGET_AI_USD_GLOBAL_24H", "0.02");
    expect(await runs.reserve(reserveInput(await report(null)))).toBeNull();
    expect(await checkAiBudget(() => artifactRepository(runtime).aiSpend24h(other), { entry: "ai_run" }))
      .toEqual({ allowed: false, scope: "ai_global" });
  });

  it("honors the pause and prior action spend before reserving any summary call", async () => {
    const mine = await workspace("summary-budget");
    const job = await report(mine);
    const runs = reportSummaryRunRepository(runtime);
    vi.stubEnv("AI_DRAFTS_PAUSED", "true");
    expect(await runs.reserve(reserveInput(job))).toBeNull();
    vi.stubEnv("AI_DRAFTS_PAUSED", "");
    await recordRun(mine, await action(mine), 5);
    vi.stubEnv("BUDGET_AI_USD_WORKSPACE_24H", "5");
    expect(await runs.reserve(reserveInput(job))).toBeNull();
    expect((await runtime.query("SELECT id FROM report_summary_runs WHERE job_id=$1", [job])).rows).toEqual([]);
  });

  it("counts unclaimed and erased summaries globally, marks unknowns, and ages them out", async () => {
    const mine = await workspace("summary-unknown");
    const job = await report(mine);
    const unclaimed = await report(null);
    const runs = reportSummaryRunRepository(runtime);
    const unclaimedRun = (await runs.reserve(reserveInput(unclaimed)))!;
    await runs.finish({ id: unclaimedRun, usage: { inputTokens: 25, outputTokens: 10 }, costUsd: 1 });
    const run = (await runs.reserve(reserveInput(job)))!;
    expect(await artifactRepository(runtime).aiSpend24h(mine)).toEqual({ globalUsd: 1, workspaceUsd: 0 });
    await owner.query("UPDATE report_summary_runs SET started_at=now()-interval '2 minutes' WHERE id=$1", [run]);
    expect(await artifactRepository(runtime).aiSpend24h(mine)).toEqual({ globalUsd: 1, workspaceUsd: 0, globalUsageUnknown: true, workspaceUsageUnknown: true });
    expect(await runs.reserve(reserveInput(await report(null)))).toBeNull();
    await runs.finish({ id: run, usage: { inputTokens: 10, outputTokens: null }, costUsd: null });
    expect(await artifactRepository(runtime).aiSpend24h(null)).toEqual({ globalUsd: 1, workspaceUsd: 0, globalUsageUnknown: true });
    await expect(runs.finish({ id: run, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0 })).rejects.toThrow("report_summary_settlement_conflict");
    await expect(runtime.query("DELETE FROM report_summary_runs WHERE id=$1", [run])).rejects.toMatchObject({ code: "42501" });
    await runtime.query("DELETE FROM audit_jobs WHERE id=$1", [job]);
    await runtime.query("DELETE FROM workspaces WHERE id=$1", [mine]);
    expect((await runtime.query("SELECT job_id,workspace_id FROM report_summary_runs WHERE id=$1", [run])).rows).toEqual([{ job_id: null, workspace_id: null }]);
    expect(await artifactRepository(runtime).aiSpend24h(null)).toEqual({ globalUsd: 1, workspaceUsd: 0, globalUsageUnknown: true });
    await owner.query("UPDATE report_summary_runs SET started_at=now()-interval '25 hours'");
    expect(await artifactRepository(runtime).aiSpend24h(null)).toEqual({ globalUsd: 0, workspaceUsd: 0 });
  });
});
