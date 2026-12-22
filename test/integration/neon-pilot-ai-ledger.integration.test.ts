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
  function policyFor(
    key = bucketKey,
    sessionId = randomUUID(),
    sessionMaxReservations = 3,
  ): Extract<PilotAiPolicy, { state: "active" }> {
    return {
      state: "active",
      bucketKey: key,
      budgetDigest: pilotAiBudgetDigest(key),
      allowedWorkspaceIds: [workspace],
      ownerMaxReservations: 20,
      sessionId,
      sessionMaxReservations,
    };
  }
  async function freshBucket(prefix: string, count = 5): Promise<{ key: string; policy: Extract<PilotAiPolicy, { state: "active" }> }> {
    const id = `${prefix}-${randomUUID().slice(0, 8)}`;
    const key = pilotAiBucketKey(id);
    await pool.query(
      `INSERT INTO rate_limit_buckets(bucket_key, window_started_at, request_count, updated_at, expires_at)
       VALUES($1, now(), $2, now(), 'infinity')`, [key, count],
    );
    expect(await recordPilotAiBaseline(pool, {
      bucketKey: key, expectedCount: count, evidenceDigest: "d".repeat(64), operatorCode: "OP-01",
    })).toEqual({ ok: true });
    return { key, policy: policyFor(key) };
  }
  async function reserveAndSettle(
    ledger: ReturnType<typeof pilotAiLedger>,
    policy: Extract<PilotAiPolicy, { state: "active" }>,
    purpose: PilotAiScope["purpose"],
  ) {
    const reserved = await ledger.reserve({ policy, scope: scope(purpose), attemptId: attempt() });
    if (!reserved.ok) return reserved;
    const providerRequestId = `provider-${reserved.reservation.slot}`;
    expect(await ledger.settle({
      reservation: reserved.reservation,
      observation: reported(reserved.reservation.attemptId, providerRequestId),
    })).toEqual({ ok: true });
    return reserved;
  }
  const attempt = () => randomUUID();
  const reported = (attemptId: string, providerRequestId: string) => ({
    attemptId, state: "reported" as const, inputTokens: 12, outputTokens: 4, providerRequestId, reason: "ok" as const,
  });

  it("reserves one slot, blocks the second request while pending and releases after settlement", async () => {
    const ledger = pilotAiLedger(pool);
    const policy = policyFor();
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
    const policy = policyFor();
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
    const otherPolicy = policyFor(otherKey);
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

  it("enforces the approved session cap atomically across concurrent turns below the global budget", async () => {
    const { key, policy } = await freshBucket("session-cap");
    const ledger = pilotAiLedger(pool);
    for (let batch = 0; batch < 3; batch += 1) {
      const results = await Promise.all(Array.from({ length: 8 }, (_unused, index) =>
        ledger.reserve({
          policy,
          scope: scope(index % 2 === 0 ? "studio_classify" : "studio_answer"),
          attemptId: attempt(),
        })));
      expect(results.filter(result => result.ok)).toHaveLength(1);
      expect(results.filter(result => !result.ok && result.code === "ai_accounting_pending")).toHaveLength(7);
      const winner = results.find(result => result.ok);
      if (!winner?.ok) throw new Error("expected one settled-session winner");
      expect(await ledger.settle({
        reservation: winner.reservation,
        observation: reported(winner.reservation.attemptId, `concurrent-${winner.reservation.slot}`),
      })).toEqual({ ok: true });
    }
    const refused = await Promise.all(Array.from({ length: 4 }, () =>
      ledger.reserve({ policy, scope: scope(), attemptId: attempt() })));
    expect(refused).toEqual(Array(4).fill({ ok: false, code: "ai_budget_reached" }));
    expect(await readPilotAiStatus(pool, key)).toMatchObject({
      count: 8, startingCount: 5, nextSlot: 9, blocked: false,
    });
    const tagged = await pool.query<{ pilot_session_id: string; provider_session_id: string }>(
      `SELECT payload->>'pilot_session_id' AS pilot_session_id,
              payload->>'provider_session_id' AS provider_session_id
       FROM audit_events
       WHERE event = 'pilot.ai_reserved' AND payload->>'budget_digest' = $1
       ORDER BY (payload->>'slot')::int`, [pilotAiBudgetDigest(key)],
    );
    expect(tagged.rows).toHaveLength(3);
    expect(new Set(tagged.rows.map(row => row.pilot_session_id))).toEqual(new Set([policy.sessionId]));
    expect(new Set(tagged.rows.map(row => row.provider_session_id)).size).toBe(3);

    const another = policyFor(key, randomUUID(), 3);
    expect(await reserveAndSettle(ledger, another, "studio_answer")).toMatchObject({
      ok: true, reservation: { slot: 9 },
    });
    expect(await readPilotAiStatus(pool, key)).toMatchObject({ count: 9, blocked: false });
  });

  it.each([1, 2, 3])(
    "enforces an approved session ceiling of %i and leaves global capacity for a fresh session",
    async sessionMaxReservations => {
      const { key } = await freshBucket(`session-ceiling-${sessionMaxReservations}`);
      const ledger = pilotAiLedger(pool);
      const policy = policyFor(key, randomUUID(), sessionMaxReservations);
      for (let turn = 1; turn <= sessionMaxReservations; turn += 1) {
        expect(await reserveAndSettle(ledger, policy, "studio_answer")).toMatchObject({
          ok: true, reservation: { slot: 5 + turn },
        });
      }
      expect(await ledger.reserve({ policy, scope: scope(), attemptId: attempt() }))
        .toEqual({ ok: false, code: "ai_budget_reached" });
      expect(await readPilotAiStatus(pool, key)).toMatchObject({
        count: 5 + sessionMaxReservations,
        startingCount: 5,
        nextSlot: 6 + sessionMaxReservations,
        blocked: false,
      });
      const freshSession = policyFor(key, randomUUID(), 1);
      expect(await reserveAndSettle(ledger, freshSession, "studio_answer")).toMatchObject({
        ok: true, reservation: { slot: 6 + sessionMaxReservations },
      });
    },
  );

  it("counts a classifier retry and a measured empty-stream fallback before refusing exhausted calls", async () => {
    const retry = await freshBucket("classifier-retry");
    const ledger = pilotAiLedger(pool);
    expect(await reserveAndSettle(ledger, retry.policy, "studio_classify")).toMatchObject({ ok: true, reservation: { slot: 6 } });
    expect(await reserveAndSettle(ledger, retry.policy, "studio_classify")).toMatchObject({ ok: true, reservation: { slot: 7 } });
    expect(await reserveAndSettle(ledger, retry.policy, "studio_answer")).toMatchObject({ ok: true, reservation: { slot: 8 } });
    expect(await ledger.reserve({ policy: retry.policy, scope: scope("studio_answer"), attemptId: attempt() }))
      .toEqual({ ok: false, code: "ai_budget_reached" });
    expect(await readPilotAiStatus(pool, retry.key)).toMatchObject({ count: 8, blocked: false });

    const fallback = await freshBucket("empty-fallback");
    expect(await reserveAndSettle(ledger, fallback.policy, "studio_classify")).toMatchObject({ ok: true, reservation: { slot: 6 } });
    expect(await reserveAndSettle(ledger, fallback.policy, "studio_answer")).toMatchObject({ ok: true, reservation: { slot: 7 } });
    expect(await reserveAndSettle(ledger, fallback.policy, "studio_answer")).toMatchObject({ ok: true, reservation: { slot: 8 } });
    expect(await ledger.reserve({ policy: fallback.policy, scope: scope("studio_answer"), attemptId: attempt() }))
      .toEqual({ ok: false, code: "ai_budget_reached" });
    expect(await readPilotAiStatus(pool, fallback.key)).toMatchObject({ count: 8, blocked: false });
  });

  it("enforces the per-owner pilot allowance inside the same reservation transaction without charging refused calls", async () => {
    const { key } = await freshBucket("owner-allowance");
    const ledger = pilotAiLedger(pool);
    const policy = { ...policyFor(key, randomUUID(), 3), ownerMaxReservations: 2 };
    expect(await reserveAndSettle(ledger, policy, "studio_classify")).toMatchObject({ ok: true, reservation: { slot: 6 } });
    expect(await reserveAndSettle(ledger, policy, "studio_answer")).toMatchObject({ ok: true, reservation: { slot: 7 } });
    expect(await readPilotAiStatus(pool, key)).toMatchObject({ count: 7, blocked: false });
    expect(await ledger.reserve({ policy, scope: scope(), attemptId: attempt() }))
      .toEqual({ ok: false, code: "ai_budget_reached" });
    expect(await readPilotAiStatus(pool, key)).toMatchObject({ count: 7, blocked: false });
  });
});
