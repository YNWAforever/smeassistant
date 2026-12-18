import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  pilotAiLedger,
  readPilotAiSessionBudgetFromOperatorViews,
  readPilotAiStatusFromOperatorViews,
  recordPilotAiBaseline,
} from "../../lib/repositories/pilot-ai-ledger";
import {
  pilotAiBudgetDigest,
  pilotAiBucketKey,
  pilotAiIdempotencyKey,
  type PilotAiPolicy,
  type PilotAiScope,
} from "../../lib/studio/pilot-ai";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

describe.runIf(process.env.NEON_INTEGRATION === "1")("Pilot AI operator read-only ledger status", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let reader: Pool;
  let bucketKey: string;
  let workspaceA: string;
  let workspaceB: string;
  let actor: string;
  let conversation: string;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await owner.query("CREATE ROLE pilot_session_reader LOGIN password 'fixture_reader' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await applyMigrations(owner);
    await owner.query(readFileSync(new URL("../../scripts/ops/pilot-ai-operator-views.sql", import.meta.url), "utf8"));
    const workspaces = await owner.query<{ id: string }>(
      `INSERT INTO workspaces(slug, market, timezone)
       VALUES($1,'hk','Asia/Hong_Kong'),($2,'tw','Asia/Taipei')
       RETURNING id`,
      [randomUUID(), randomUUID()],
    );
    [workspaceA, workspaceB] = workspaces.rows.map(row => row.id);
    const user = await owner.query<{ id: string }>(
      "INSERT INTO app_users(email) VALUES($1) RETURNING id", [`${randomUUID()}@pilot-session.test`],
    );
    actor = user.rows[0].id;
    const chat = await owner.query<{ id: string }>(
      "INSERT INTO studio_conversations(workspace_id, created_by, title) VALUES($1,$2,'Pilot session') RETURNING id",
      [workspaceA, actor],
    );
    conversation = chat.rows[0].id;
    const readerUrl = new URL(fixture.databaseUrl);
    readerUrl.username = "pilot_session_reader";
    readerUrl.password = "fixture_reader";
    reader = new Pool({ connectionString: readerUrl.toString(), max: 1 });
  }, 180_000);

  afterAll(async () => {
    await reader?.end();
    await owner?.end();
    fixture?.stop();
  });

  beforeEach(async () => {
    bucketKey = pilotAiBucketKey(`readonly-${randomUUID().replaceAll("-", "").slice(0, 12)}`);
    await owner.query(
      `INSERT INTO rate_limit_buckets(bucket_key, window_started_at, request_count, updated_at, expires_at)
       VALUES($1, now(), 7, now(), 'infinity')`, [bucketKey],
    );
    expect(await recordPilotAiBaseline(owner, {
      bucketKey, expectedCount: 7, evidenceDigest: "a".repeat(64), operatorCode: "IT-READONLY",
    })).toEqual({ ok: true });
  });

  it("reads only pilot rows through narrow views without base-table or write privileges", async () => {
    const unrelatedBucket = `unrelated-${randomUUID()}`;
    const unrelatedEvent = `unrelated-event-${randomUUID()}`;
    await owner.query(
      `INSERT INTO rate_limit_buckets(bucket_key, window_started_at, request_count, updated_at, expires_at)
       VALUES($1, now(), 9, now(), 'infinity')`, [unrelatedBucket],
    );
    await owner.query(
      `INSERT INTO audit_events(idempotency_key, workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
       VALUES($1,NULL,'system',NULL,'unrelated.event','workspace',NULL,'{"private":"not pilot"}')`,
      [unrelatedEvent],
    );
    const diagnostic = await reader.connect();
    try {
      await expect(diagnostic.query("SELECT request_count FROM rate_limit_buckets"))
        .rejects.toMatchObject({ code: "42501" });
      await expect(diagnostic.query("SELECT event FROM audit_events"))
        .rejects.toMatchObject({ code: "42501" });
      await diagnostic.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
      await diagnostic.query("SET LOCAL statement_timeout = '5000ms'");
      const buckets = await diagnostic.query<{ bucket_key: string; request_count: number }>(
        "SELECT bucket_key, request_count FROM pilot_ops.pilot_ai_budget ORDER BY bucket_key",
      );
      expect(buckets.rows).toEqual([{ bucket_key: bucketKey, request_count: 7 }]);
      const digest = pilotAiBudgetDigest(bucketKey);
      const events = await diagnostic.query(
        "SELECT idempotency_key FROM pilot_ops.pilot_ai_ledger_events WHERE idempotency_key LIKE $1",
        [`pilot-ai:v1:${digest}:%`],
      );
      expect(events.rows).toHaveLength(1);
      await expect(diagnostic.query("DELETE FROM pilot_ops.pilot_ai_budget"))
        .rejects.toMatchObject({ code: "42501" });
      await diagnostic.query("ROLLBACK");
    } finally {
      diagnostic.release();
    }
    const privileges = await owner.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
    }>(
      `SELECT has_table_privilege('pilot_session_reader','rate_limit_buckets','SELECT') AS base_select,
              has_table_privilege('pilot_session_reader','audit_events','SELECT') AS audit_select,
              has_table_privilege('pilot_session_reader','pilot_ops.pilot_ai_budget','SELECT') AS budget_view,
              has_table_privilege('pilot_session_reader','pilot_ops.pilot_ai_ledger_events','SELECT') AS ledger_view,
              has_table_privilege('pilot_session_reader','pilot_ops.pilot_ai_budget','INSERT') AS can_insert,
              has_table_privilege('pilot_session_reader','pilot_ops.pilot_ai_budget','UPDATE') AS can_update,
              has_table_privilege('pilot_session_reader','pilot_ops.pilot_ai_budget','DELETE') AS can_delete,
              has_schema_privilege('pilot_session_reader','pilot_ops','USAGE') AS schema_usage`,
    );
    expect(privileges.rows[0]).toEqual({
      base_select: false, audit_select: false, budget_view: true, ledger_view: true,
      can_insert: false, can_update: false, can_delete: false, schema_usage: true,
    });
    const role = await owner.query<{ rolcanlogin: boolean; rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'pilot_session_reader'",
    );
    expect(role.rows[0]).toEqual({ rolcanlogin: true, rolsuper: false, rolbypassrls: false });
    expect(await readPilotAiStatusFromOperatorViews(reader, bucketKey)).toEqual({
      count: 7, startingCount: 7, nextSlot: 8, blocked: false,
    });
    expect(await readPilotAiStatusFromOperatorViews(reader, pilotAiBucketKey("missing-budget"))).toEqual({
      count: 0, startingCount: null, nextSlot: null, blocked: true,
    });
    await owner.query(
      `INSERT INTO audit_events(idempotency_key, workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
       VALUES($1,NULL,'system',NULL,'pilot.ai_hold','pilot_ai_budget',NULL,$2::jsonb)`,
      [
        pilotAiIdempotencyKey(pilotAiBudgetDigest(bucketKey), "hold"),
        JSON.stringify({
          version: 1,
          budget_digest: pilotAiBudgetDigest(bucketKey),
          slot: 7,
          attempt_id: "11111111-1111-4111-8111-111111111111",
          reason: "integration_hold",
        }),
      ],
    );
    expect(await readPilotAiStatusFromOperatorViews(reader, bucketKey)).toMatchObject({
      count: 7, startingCount: 7, nextSlot: null, blocked: true,
    });
  });

  it("returns only the requested workspace's reservation count in the same restricted budget snapshot", async () => {
    const ledger = pilotAiLedger(owner);
    const policy: Extract<PilotAiPolicy, { state: "active" }> = {
      state: "active",
      bucketKey,
      budgetDigest: pilotAiBudgetDigest(bucketKey),
      allowedWorkspaceIds: [workspaceA, workspaceB],
      ownerMaxReservations: 6,
      sessionId: randomUUID(),
      sessionMaxReservations: 3,
    };
    const scope = (workspaceId: string): PilotAiScope => ({
      workspaceId, actorId: actor, purpose: "studio_answer", providerSessionId: randomUUID(),
      ...(workspaceId === workspaceA ? { conversationId: conversation } : {}),
    });
    for (const workspaceId of [workspaceA, workspaceA, workspaceB]) {
      const reserved = await ledger.reserve({ policy, scope: scope(workspaceId), attemptId: randomUUID() });
      if (!reserved.ok) throw new Error("expected reservation");
      expect(await ledger.settle({
        reservation: reserved.reservation,
        observation: {
          attemptId: reserved.reservation.attemptId, state: "reported", inputTokens: 8, outputTokens: 3,
          providerRequestId: `provider-${reserved.reservation.slot}`, reason: "ok",
        },
      })).toEqual({ ok: true });
    }
    await expect(readPilotAiSessionBudgetFromOperatorViews(reader, bucketKey, workspaceA)).resolves.toEqual({
      count: 10, startingCount: 7, nextSlot: 11, blocked: false, ownerReservations: 2,
    });
    await expect(readPilotAiSessionBudgetFromOperatorViews(reader, bucketKey, workspaceB)).resolves.toEqual({
      count: 10, startingCount: 7, nextSlot: 11, blocked: false, ownerReservations: 1,
    });
    await expect(readPilotAiSessionBudgetFromOperatorViews(reader, bucketKey, randomUUID())).resolves.toEqual({
      count: 10, startingCount: 7, nextSlot: 11, blocked: false, ownerReservations: 0,
    });
  });
});
