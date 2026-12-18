import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recoverPilotAiUsage } from "../../lib/operations/pilot-ai-recovery";
import {
  pilotAiLedger,
  readPilotAiStatus,
  recordPilotAiBaseline,
} from "../../lib/repositories/pilot-ai-ledger";
import {
  pilotAiBudgetDigest,
  pilotAiBucketKey,
  type PilotAiScope,
} from "../../lib/studio/pilot-ai";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

describe.runIf(process.env.NEON_INTEGRATION === "1")("Pilot AI audited reconciliation", () => {
  let fixture: NeonDatabaseFixture;
  let pool: Pool;
  let workspace: string;
  let actor: string;
  let operatorId: string;
  let operatorEmail: string;
  const keys = generateKeyPairSync("ed25519");
  const authority = {
    get operatorId() { return operatorId; },
    publicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
  let bucketKey: string;
  let scope: PilotAiScope;
  let attemptId: string;
  let evidenceDigest: string;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    pool = new Pool({ connectionString: fixture.databaseUrl });
    await pool.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await applyMigrations(pool);
    workspace = (await pool.query<{ id: string }>(
      "INSERT INTO workspaces(slug, market, timezone) VALUES($1,'hk','Asia/Hong_Kong') RETURNING id", [randomUUID()],
    )).rows[0].id;
    actor = (await pool.query<{ id: string }>(
      "INSERT INTO app_users(email) VALUES($1) RETURNING id", [`${randomUUID()}@pilot-recovery.test`],
    )).rows[0].id;
    operatorEmail = `operator-${randomUUID()}@pilot-recovery.test`;
    operatorId = (await pool.query<{ id: string }>(
      "INSERT INTO app_users(email) VALUES($1) RETURNING id", [operatorEmail],
    )).rows[0].id;
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    fixture?.stop();
  });

  beforeEach(async () => {
    const budgetId = `recovery-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    bucketKey = pilotAiBucketKey(budgetId);
    await pool.query(
      "INSERT INTO rate_limit_buckets(bucket_key, window_started_at, request_count, updated_at, expires_at) VALUES($1, now(), 5, now(), 'infinity')",
      [bucketKey],
    );
    expect(await recordPilotAiBaseline(pool, { bucketKey, expectedCount: 5, evidenceDigest: "c".repeat(64), operatorCode: "IT-RECOVERY" })).toEqual({ ok: true });
    attemptId = randomUUID();
    evidenceDigest = randomUUID().replaceAll("-", "").repeat(2);
    scope = {
      workspaceId: workspace, actorId: actor, purpose: "studio_classify", conversationId: randomUUID(),
      providerSessionId: randomUUID(),
    };
    const ledger = pilotAiLedger(pool);
    const reserved = await ledger.reserve({
      policy: {
        state: "active", bucketKey, budgetDigest: pilotAiBudgetDigest(bucketKey), allowedWorkspaceIds: [workspace], ownerMaxReservations: 20,
        sessionId: randomUUID(), sessionMaxReservations: 3,
      },
      scope, attemptId,
    });
    if (!reserved.ok) throw new Error("reservation_fixture_failed");
  });

  function signedEvidence(overrides: Record<string, unknown> = {}) {
    const payload = JSON.stringify({
      version: 1,
      budgetDigest: pilotAiBudgetDigest(bucketKey),
      slot: 6,
      attemptId,
      workspaceId: workspace,
      providerSessionId: scope.providerSessionId,
      operatorId,
      provider: "opencode",
      model: "deepseek-v4.1-flash",
      issuedAt: new Date(Date.now() + 20).toISOString(),
      evidenceSha256: evidenceDigest,
      evidenceSource: "provider_usage_export",
      disposition: "reported",
      providerRequestId: "confirmed-request-6",
      inputTokens: 42,
      outputTokens: 11,
      ...overrides,
    });
    return { payload, signature: sign(null, Buffer.from(payload), keys.privateKey).toString("base64") };
  }

  async function settleUnknown() {
    const ledger = pilotAiLedger(pool);
    expect(await ledger.settle({
      reservation: { bucketKey, budgetDigest: pilotAiBudgetDigest(bucketKey), slot: 6, attemptId },
      observation: {
        attemptId, state: "unknown", inputTokens: null, outputTokens: null, reason: "provider_http_error",
        providerError: { httpStatus: 403, providerCode: "insufficient_quota", providerType: "quota_exceeded" },
      },
    })).toEqual({ ok: true });
  }

  it("dry-runs, applies once, preserves raw usage, and holds a conflicting signed replay", async () => {
    await settleUnknown();
    const evidence = signedEvidence();
    const now = new Date(Date.now() + 60_000);
    const allowed = { ...authority, operatorId, allowlist: operatorEmail, bucketKey };
    const dry = await recoverPilotAiUsage(pool, evidence, allowed, false, now);
    expect(dry).toEqual({
      ok: true, outcome: "dry_run", slot: 6, disposition: "reported", inputTokens: 42, outputTokens: 11,
      providerRequestIdPresent: true, nextSlot: 7,
    });
    expect((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE event='pilot.ai_reconciled' AND entity_id=$1", [attemptId])).rows[0].n).toBe(0);
    expect(await readPilotAiStatus(pool, bucketKey)).toMatchObject({ count: 6, nextSlot: null, blocked: true });

    const applied = await recoverPilotAiUsage(pool, evidence, allowed, true, now);
    expect(applied).toMatchObject({ ok: true, outcome: "applied", nextSlot: 7 });
    const rows = (await pool.query<{
      actor_type: string; actor_id: string; payload: Record<string, unknown>;
    }>(`SELECT actor_type, actor_id, payload FROM audit_events
        WHERE event='pilot.ai_reconciled' AND entity_id=$1`, [attemptId])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_type: "user", actor_id: operatorId });
    expect(rows[0].payload).toMatchObject({
      version: 1, slot: 6, disposition: "reported", evidence_source: "provider_usage_export",
      evidence_sha256: evidenceDigest, input_tokens: 42, output_tokens: 11,
    });
    expect(JSON.stringify(rows[0].payload)).not.toContain("PRIVATE_PROVIDER_MESSAGE");
    const raw = (await pool.query<{ payload: Record<string, unknown> }>(
      "SELECT payload FROM audit_events WHERE event='pilot.ai_settled' AND payload->>'attempt_id'=$1", [attemptId],
    )).rows[0].payload;
    expect(raw).toMatchObject({
      state: "unknown", input_tokens: null, output_tokens: null, reason: "provider_http_error",
      provider_error: { http_status: 403, provider_code: "insufficient_quota" },
    });
    expect(await readPilotAiStatus(pool, bucketKey)).toMatchObject({ count: 6, nextSlot: 7, blocked: false });

    const replay = await recoverPilotAiUsage(pool, evidence, allowed, true, new Date(now.getTime() + 1));
    expect(replay).toMatchObject({ ok: true, outcome: "already_reconciled", nextSlot: 7 });
    expect((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE event='pilot.ai_reconciled' AND entity_id=$1", [attemptId])).rows[0].n).toBe(1);
    const conflict = await recoverPilotAiUsage(pool, signedEvidence({ outputTokens: 12, evidenceSha256: "b".repeat(64) }), allowed, true, new Date(now.getTime() + 2));
    expect(conflict).toEqual({ ok: false, reason: "conflicting_reconciliation" });
    expect((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE event='pilot.ai_hold' AND payload->>'attempt_id'=$1", [attemptId])).rows[0].n).toBe(1);
    expect(await readPilotAiStatus(pool, bucketKey)).toMatchObject({ count: 6, nextSlot: null, blocked: true });
  });

  it("reconciles a pending reservation only with signed provider rejection confirmation and zero usage", async () => {
    const rejection = signedEvidence({
      evidenceSha256: "d".repeat(64), evidenceSource: "provider_rejection_confirmation",
      disposition: "rejected_unbilled", providerRequestId: undefined, inputTokens: 0, outputTokens: 0,
    });
    const now = new Date(Date.now() + 60_000);
    const allowed = { ...authority, operatorId, allowlist: operatorEmail, bucketKey };
    expect(await recoverPilotAiUsage(pool, rejection, allowed, true, now)).toMatchObject({
      ok: true, outcome: "applied", disposition: "rejected_unbilled", inputTokens: 0, outputTokens: 0, nextSlot: 7,
    });
    expect((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE event='pilot.ai_settled' AND entity_id=$1", [attemptId])).rows[0].n).toBe(0);
    expect(await readPilotAiStatus(pool, bucketKey)).toMatchObject({ count: 6, nextSlot: 7, blocked: false });
    expect(await recoverPilotAiUsage(pool, rejection, allowed, true, now)).toMatchObject({ ok: true, outcome: "already_reconciled" });
  });

  it("refuses an unassigned operator, mismatched attempt, and cross-budget evidence reuse without altering raw usage", async () => {
    await settleUnknown();
    const now = new Date(Date.now() + 60_000);
    const evidence = signedEvidence({ attemptId: randomUUID() });
    const base = { ...authority, operatorId, allowlist: operatorEmail, bucketKey };
    expect(await recoverPilotAiUsage(pool, evidence, { ...base, allowlist: "someone-else@example.test" }, true, now))
      .toEqual({ ok: false, reason: "operator_not_allowed" });
    expect(await recoverPilotAiUsage(pool, evidence, base, true, now))
      .toEqual({ ok: false, reason: "reservation_mismatch" });
    expect((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE event IN ('pilot.ai_reconciled','pilot.ai_hold') AND entity_id=$1", [attemptId])).rows[0].n).toBe(0);

    const first = signedEvidence({ attemptId });
    expect(await recoverPilotAiUsage(pool, first, base, true, now)).toMatchObject({ ok: true, outcome: "applied" });
    const secondBucketKey = pilotAiBucketKey(`recovery-${randomUUID().replaceAll("-", "").slice(0, 12)}`);
    await pool.query(
      "INSERT INTO rate_limit_buckets(bucket_key, window_started_at, request_count, updated_at, expires_at) VALUES($1, now(), 5, now(), 'infinity')",
      [secondBucketKey],
    );
    expect(await recordPilotAiBaseline(pool, { bucketKey: secondBucketKey, expectedCount: 5, evidenceDigest: "e".repeat(64), operatorCode: "IT-RECOVERY-2" })).toEqual({ ok: true });
    const secondAttempt = randomUUID();
    const secondScope = { ...scope, providerSessionId: randomUUID() };
    const secondReservation = await pilotAiLedger(pool).reserve({
      policy: {
        state: "active", bucketKey: secondBucketKey, budgetDigest: pilotAiBudgetDigest(secondBucketKey), allowedWorkspaceIds: [workspace], ownerMaxReservations: 20,
        sessionId: randomUUID(), sessionMaxReservations: 3,
      },
      scope: secondScope, attemptId: secondAttempt,
    });
    if (!secondReservation.ok) throw new Error("second_reservation_fixture_failed");
    const reusePayload = JSON.stringify({
      version: 1, budgetDigest: pilotAiBudgetDigest(secondBucketKey), slot: 6, attemptId: secondAttempt,
      workspaceId: workspace, providerSessionId: secondScope.providerSessionId, operatorId,
      provider: "opencode", model: "deepseek-v4.1-flash", issuedAt: new Date(Date.now() + 20).toISOString(),
      evidenceSha256: evidenceDigest, evidenceSource: "provider_usage_export", disposition: "reported",
      providerRequestId: "confirmed-request-other", inputTokens: 1, outputTokens: 1,
    });
    const reuse = sign(null, Buffer.from(reusePayload), keys.privateKey).toString("base64");
    expect(await recoverPilotAiUsage(pool, { payload: reusePayload, signature: reuse }, { ...base, bucketKey: secondBucketKey }, true, now))
      .toEqual({ ok: false, reason: "evidence_reused" });
    expect(await readPilotAiStatus(pool, secondBucketKey)).toMatchObject({ count: 6, nextSlot: null, blocked: true });
  });
});
