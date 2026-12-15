import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "../../scripts/neon/migrations";
import { pilotAiBudgetDigest, pilotAiBucketKey, pilotAiIdempotencyKey, type PilotAiPolicy, type PilotAiScope } from "../../lib/studio/pilot-ai";
import { pilotAiLedger, readPilotAiStatus, recordPilotAiBaseline } from "../../lib/repositories/pilot-ai-ledger";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

describe.runIf(process.env.NEON_INTEGRATION === "1")("Pilot AI budget ledger", () => {
  let fixture: NeonDatabaseFixture;
  let pool: Pool;
  let workspace: string;
  let actor: string;
  let conversation: string;
  const budgetId = "clean-pilot-it";
  const bucketKey = pilotAiBucketKey(budgetId);
  const digest = pilotAiBudgetDigest(bucketKey);
  const policy: Extract<PilotAiPolicy, { state: "active" }> = {
    state: "active", bucketKey, budgetDigest: digest, allowedWorkspaceIds: [],
  };

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    pool = new Pool({ connectionString: fixture.databaseUrl });
    await pool.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await applyMigrations(pool);
    const ws = await pool.query<{ id: string }>("INSERT INTO workspaces(slug, market, timezone) VALUES($1,'hk','Asia/Hong_Kong') RETURNING id", [randomUUID()]);
    workspace = ws.rows[0].id;
    const user = await pool.query<{ id: string }>("INSERT INTO app_users(email) VALUES($1) RETURNING id", [`${randomUUID()}@pilot-ledger.test`]);
    actor = user.rows[0].id;
    const chat = await pool.query<{ id: string }>("INSERT INTO studio_conversations(workspace_id, created_by, title) VALUES($1,$2,'Pilot ledger') RETURNING id", [workspace, actor]);
    conversation = chat.rows[0].id;
    (policy.allowedWorkspaceIds as string[]).push(workspace);
    await pool.query(
      `INSERT INTO rate_limit_buckets(bucket_key, window_started_at, request_count, updated_at, expires_at)
       VALUES($1, now(), 5, now(), 'infinity')`, [bucketKey],
    );
    expect(await recordPilotAiBaseline(pool, { bucketKey, expectedCount: 5, evidenceDigest: "a".repeat(64), operatorCode: "OP-01" })).toEqual({ ok: true });
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    fixture?.stop();
  });

  function scope(purpose: PilotAiScope["purpose"] = "studio_answer"): PilotAiScope {
    return { workspaceId: workspace, actorId: actor, purpose, conversationId: conversation, providerSessionId: randomUUID() };
  }
  const attempt = () => randomUUID();
  const reported = (attemptId: string, providerRequestId: string) => ({
    attemptId, state: "reported" as const, inputTokens: 12, outputTokens: 4, providerRequestId, reason: "ok" as const,
  });

  it("reserves one slot, blocks the second request while pending and releases after settlement", async () => {
    const ledger = pilotAiLedger(pool);
    const first = await ledger.reserve({ policy, scope: scope(), attemptId: attempt() });
    expect(first).toMatchObject({ ok: true, reservation: { slot: 6 } });
    if (!first.ok) return;
    expect(await ledger.reserve({ policy, scope: scope("studio_classify"), attemptId: attempt() }))
      .toEqual({ ok: false, code: "ai_accounting_pending" });
    expect(await ledger.settle({ reservation: first.reservation, observation: reported(first.reservation.attemptId, "provider-6") })).toEqual({ ok: true });
    expect(await ledger.settle({ reservation: first.reservation, observation: reported(first.reservation.attemptId, "provider-6") })).toEqual({ ok: true });
    const second = await ledger.reserve({ policy, scope: scope("studio_classify"), attemptId: attempt() });
    expect(second).toMatchObject({ ok: true, reservation: { slot: 7 } });
    if (!second.ok) throw new Error("expected second reservation");
    expect(await ledger.settle({ reservation: second.reservation, observation: reported(second.reservation.attemptId, "provider-7") })).toEqual({ ok: true });
    expect(await readPilotAiStatus(pool, bucketKey)).toMatchObject({ count: 7, startingCount: 5 });
  });

  it("blocks duplicate provider identities and conflicting replays with a durable hold", async () => {
    const ledger = pilotAiLedger(pool);
    const duplicate = await ledger.reserve({ policy, scope: scope(), attemptId: attempt() });
    if (!duplicate.ok) throw new Error("expected reservation");
    expect(await ledger.settle({ reservation: duplicate.reservation, observation: reported(duplicate.reservation.attemptId, "provider-6") }))
      .toEqual({ ok: false, code: "ai_accounting_pending" });
    expect(await ledger.reserve({ policy, scope: scope(), attemptId: attempt() })).toEqual({ ok: false, code: "ai_accounting_pending" });
    const hold = await pool.query("SELECT 1 FROM audit_events WHERE idempotency_key=$1", [pilotAiIdempotencyKey(digest, "hold")]);
    expect(hold.rows).toHaveLength(1);
  });

  it("uses a fresh bucket for concurrent races, baseline refusals and local zero refusals", async () => {
    const otherId = `race-${randomUUID().slice(0, 8)}`;
    const otherKey = pilotAiBucketKey(otherId);
    const otherPolicy = { ...policy, bucketKey: otherKey, budgetDigest: pilotAiBudgetDigest(otherKey) };
    await pool.query(`INSERT INTO rate_limit_buckets(bucket_key, window_started_at, request_count, updated_at, expires_at) VALUES($1, now(), 18, now(), 'infinity')`, [otherKey]);
    expect(await recordPilotAiBaseline(pool, { bucketKey: otherKey, expectedCount: 20, evidenceDigest: "b".repeat(64), operatorCode: "OP-01" }))
      .toEqual({ ok: false, reason: "count_mismatch" });
    expect(await recordPilotAiBaseline(pool, { bucketKey: otherKey, expectedCount: 18, evidenceDigest: "b".repeat(64), operatorCode: "OP-01" })).toEqual({ ok: true });
    const ledger = pilotAiLedger(pool);
    const results = await Promise.all([
      ledger.reserve({ policy: otherPolicy, scope: scope(), attemptId: attempt() }),
      ledger.reserve({ policy: otherPolicy, scope: scope("studio_classify"), attemptId: attempt() }),
    ]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results.filter(result => !result.ok && result.code === "ai_accounting_pending")).toHaveLength(1);
    const winner = results.find(result => result.ok);
    if (!winner?.ok) throw new Error("expected winner");
    expect(await ledger.settle({ reservation: winner.reservation, observation: { attemptId: winner.reservation.attemptId, state: "rejected", inputTokens: 0, outputTokens: 0, reason: "deadline_before_dispatch" } })).toEqual({ ok: true });
    const last = await ledger.reserve({ policy: otherPolicy, scope: scope(), attemptId: attempt() });
    expect(last).toMatchObject({ ok: true, reservation: { slot: 20 } });
    if (!last.ok) throw new Error("expected slot 20");
    expect(await ledger.settle({ reservation: last.reservation, observation: { attemptId: last.reservation.attemptId, state: "rejected", inputTokens: 0, outputTokens: 0, reason: "deadline_before_dispatch" } })).toEqual({ ok: true });
    expect(await ledger.reserve({ policy: otherPolicy, scope: scope(), attemptId: attempt() })).toEqual({ ok: false, code: "ai_budget_reached" });
  });
});
