import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";
import { pilotAiBucketKey, type PilotAiScope } from "../../lib/studio/pilot-ai";
import { readPilotAiStatus, recordPilotAiBaseline } from "../../lib/repositories/pilot-ai-ledger";
import { invokeProviderAttempt } from "../../lib/workspace/provider-attempt";

describe.runIf(process.env.NEON_INTEGRATION === "1")("Pilot AI attribution end-to-end transport flow", () => {
  let fixture: NeonDatabaseFixture;
  let pool: Pool;
  let workspace: string;
  let otherWorkspace: string;
  let actor: string;
  let conversation: string;
  let budgetId: string;
  let bucketKey: string;
  let llm: typeof import("../../lib/llm");
  const fetchMock = vi.fn();
  const originalEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    OPENCODE_API_KEY: process.env.OPENCODE_API_KEY,
    LLM_BASE_URL: process.env.LLM_BASE_URL,
    LLM_MODEL: process.env.LLM_MODEL,
    VERCEL_ENV: process.env.VERCEL_ENV,
    VERCEL_GIT_COMMIT_REF: process.env.VERCEL_GIT_COMMIT_REF,
    STUDIO_PREVIEW_AI_BUDGET_ID: process.env.STUDIO_PREVIEW_AI_BUDGET_ID,
    STUDIO_PREVIEW_AI_SESSION_ID: process.env.STUDIO_PREVIEW_AI_SESSION_ID,
    STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS: process.env.STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS,
    STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS: process.env.STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS,
    STUDIO_CAMPAIGN_WORKSPACE_IDS: process.env.STUDIO_CAMPAIGN_WORKSPACE_IDS,
    AI_DRAFTS_PAUSED: process.env.AI_DRAFTS_PAUSED,
  };

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    pool = new Pool({ connectionString: fixture.databaseUrl });
    await pool.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await applyMigrations(pool);
    workspace = (await pool.query<{ id: string }>("INSERT INTO workspaces(slug, market, timezone) VALUES($1,'hk','Asia/Hong_Kong') RETURNING id", [randomUUID()])).rows[0].id;
    otherWorkspace = (await pool.query<{ id: string }>("INSERT INTO workspaces(slug, market, timezone) VALUES($1,'tw','Asia/Taipei') RETURNING id", [randomUUID()])).rows[0].id;
    actor = (await pool.query<{ id: string }>("INSERT INTO app_users(email) VALUES($1) RETURNING id", [`${randomUUID()}@pilot-ai.test`])).rows[0].id;
    conversation = (await pool.query<{ id: string }>("INSERT INTO studio_conversations(workspace_id, created_by, title) VALUES($1,$2,'Pilot AI') RETURNING id", [workspace, actor])).rows[0].id;
    process.env.DATABASE_URL = fixture.databaseUrl;
    process.env.OPENCODE_API_KEY = "pilot-integration-test-credential";
    process.env.LLM_BASE_URL = "https://opencode.ai/inference/go/v1";
    process.env.LLM_MODEL = "deepseek-v4.1-flash";
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_REF = "codex/studio-reliability-pilot";
    process.env.STUDIO_CAMPAIGN_WORKSPACE_IDS = `${workspace},${otherWorkspace}`;
    process.env.AI_DRAFTS_PAUSED = "";
    vi.stubGlobal("fetch", fetchMock);
    llm = await import("../../lib/llm");
  }, 180_000);

  afterAll(async () => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    vi.unstubAllGlobals();
    const { getPool } = await import("../../lib/db/client");
    await getPool().end().catch(() => {});
    await pool?.end();
    fixture?.stop();
  });

  beforeEach(async () => {
    budgetId = `it-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    bucketKey = pilotAiBucketKey(budgetId);
    process.env.STUDIO_PREVIEW_AI_BUDGET_ID = budgetId;
    process.env.STUDIO_PREVIEW_AI_SESSION_ID = randomUUID();
    process.env.STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS = "3";
    process.env.STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS = "6";
    process.env.AI_DRAFTS_PAUSED = "";
    await pool.query(
      "INSERT INTO rate_limit_buckets(bucket_key, window_started_at, request_count, updated_at, expires_at) VALUES($1, now(), 5, now(), 'infinity')",
      [bucketKey],
    );
    expect(await recordPilotAiBaseline(pool, { bucketKey, expectedCount: 5, evidenceDigest: "c".repeat(64), operatorCode: "IT-01" })).toEqual({ ok: true });
    fetchMock.mockReset();
  });

  const scope = (overrides: Partial<PilotAiScope> = {}): PilotAiScope => ({
    workspaceId: workspace, actorId: actor, purpose: "studio_answer" as const, conversationId: conversation,
    providerSessionId: randomUUID(), ...overrides,
  });

  it("reserves and settles a classifier and a streamed answer as two distinct slots", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      id: "cmp-classify", choices: [{ message: { content: "{\"intent\":\"answer\"}" } }],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    }));
    expect(await llm.llmChatDetailed([{ role: "user", content: "Question" }], { pilotAi: scope({ purpose: "studio_classify" }) })).toMatchObject({ ok: true });
    const sse = [
      `data: ${JSON.stringify({ id: "cmp-answer", choices: [{ delta: { content: "Answer" } }] })}\n\n`,
      `data: ${JSON.stringify({ id: "cmp-answer", choices: [], usage: { prompt_tokens: 12, completion_tokens: 4 } })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
    fetchMock.mockResolvedValueOnce(new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }));
    const deltas: string[] = [];
    expect(await llm.llmChatStreamDetailed([{ role: "user", content: "Question" }], { pilotAi: scope() }, delta => deltas.push(delta)))
      .toMatchObject({ ok: true, streamed: true, result: { text: "Answer" } });
    expect(deltas).toEqual(["Answer"]);
    expect(await readPilotAiStatus(pool, bucketKey)).toMatchObject({ count: 7, startingCount: 5 });
    const settled = await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE event='pilot.ai_settled' AND workspace_id=$1", [workspace]);
    expect(settled.rows[0].n).toBe(2);
  });

  it("stops a second allowed workspace after the first request has no provider identity", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "Text" } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }));
    expect(await llm.llmChatDetailed([{ role: "user", content: "Question" }], { pilotAi: scope({ purpose: "studio_classify" }) }))
      .toMatchObject({ ok: false, code: "ai_accounting_pending", usagePending: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(Response.json({ id: "cmp-other", choices: [{ message: { content: "Text" } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }));
    expect(await llm.llmChatDetailed([{ role: "user", content: "Question" }], { pilotAi: scope({ workspaceId: otherWorkspace }) }))
      .toMatchObject({ ok: false, code: "ai_accounting_pending" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses paused or out-of-cohort calls before any reservation or fetch", async () => {
    process.env.AI_DRAFTS_PAUSED = "true";
    expect(await llm.llmChatDetailed([{ role: "user", content: "Question" }], { pilotAi: scope() })).toMatchObject({ code: "ai_paused" });
    process.env.AI_DRAFTS_PAUSED = "";
    expect(await llm.llmChatDetailed([{ role: "user", content: "Question" }], { pilotAi: scope({ workspaceId: randomUUID() }) })).toMatchObject({ code: "ai_paused" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await readPilotAiStatus(pool, bucketKey)).toMatchObject({ count: 5, startingCount: 5 });
  });

  it("records the action observation before pilot settlement and reuses one attempt id", async () => {
    const runId = randomUUID();
    const events: string[] = [];
    let beginId = "";
    const persistence = {
      beginProviderAttempt: vi.fn(async (input: { attemptId: string }) => { beginId = input.attemptId; events.push("action-begin"); }),
      observeProviderAttempt: vi.fn(async () => {
        const during = await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE event='pilot.ai_settled' AND payload->>'attempt_id'=$1", [beginId]);
        events.push(`action-observe:${during.rows[0].n}`);
      }),
    };
    fetchMock.mockImplementation(async () => {
      events.push("fetch");
      return Response.json({ id: "cmp-draft", choices: [{ message: { content: "Draft" } }], usage: { prompt_tokens: 14, completion_tokens: 6 } });
    });
    const outcome = await invokeProviderAttempt({
      persistence,
      attribution: { runId, actorId: actor, workspaceId: workspace, locale: "en" },
      model: "deepseek-v4.1-flash", provider: "opencode",
      pilotAi: scope({ purpose: "assistant_draft", runId, providerSessionId: runId }),
      options: { sessionId: runId },
      call: options => llm.llmCompleteDetailed("Draft prompt", options),
    });
    expect(outcome).toMatchObject({ ok: true });
    expect(events).toEqual(["action-begin", "fetch", "action-observe:0"]);
    const reserved = await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE event='pilot.ai_reserved' AND payload->>'attempt_id'=$1", [beginId]);
    const settled = await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE event='pilot.ai_settled' AND payload->>'attempt_id'=$1", [beginId]);
    expect(reserved.rows[0].n).toBe(1);
    expect(settled.rows[0].n).toBe(1);
  });
});
