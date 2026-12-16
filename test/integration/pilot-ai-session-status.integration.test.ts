import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  readPilotAiStatus,
  recordPilotAiBaseline,
} from "../../lib/repositories/pilot-ai-ledger";
import { pilotAiBudgetDigest, pilotAiBucketKey, pilotAiIdempotencyKey } from "../../lib/studio/pilot-ai";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

describe.runIf(process.env.NEON_INTEGRATION === "1")("Pilot AI operator read-only ledger status", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;
  let reader: Pool;
  let bucketKey: string;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl });
    await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await applyMigrations(owner);
    await owner.query("CREATE ROLE pilot_session_reader LOGIN password 'fixture_reader' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
    await owner.query("GRANT USAGE ON SCHEMA public TO pilot_session_reader");
    await owner.query("GRANT SELECT ON rate_limit_buckets, audit_events TO pilot_session_reader");
    await owner.query(`CREATE POLICY pilot_session_reader_buckets ON rate_limit_buckets
      FOR SELECT TO pilot_session_reader USING (true)`);
    await owner.query(`CREATE POLICY pilot_session_reader_audit ON audit_events
      FOR SELECT TO pilot_session_reader USING (true)`);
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

  it("reads the exact ledger state through a SELECT-only role without row-lock or UPDATE privileges", async () => {
    const diagnostic = await reader.connect();
    try {
      await diagnostic.query("SELECT 1");
      await diagnostic.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
      await diagnostic.query("SET LOCAL statement_timeout = '5000ms'");
      const bucket = await diagnostic.query<{ request_count: number }>(
        "SELECT request_count FROM rate_limit_buckets WHERE bucket_key = $1", [bucketKey],
      );
      expect(Number(bucket.rows[0]?.request_count)).toBe(7);
      const digest = pilotAiBudgetDigest(bucketKey);
      const events = await diagnostic.query(
        "SELECT idempotency_key FROM audit_events WHERE idempotency_key LIKE $1",
        [`pilot-ai:v1:${digest}:%`],
      );
      expect(events.rows.length).toBeGreaterThan(0);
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
      `SELECT has_table_privilege('pilot_session_reader','rate_limit_buckets','SELECT') AS can_select,
              has_table_privilege('pilot_session_reader','rate_limit_buckets','INSERT') AS can_insert,
              has_table_privilege('pilot_session_reader','rate_limit_buckets','UPDATE') AS can_update,
              has_table_privilege('pilot_session_reader','rate_limit_buckets','DELETE') AS can_delete`,
    );
    expect(privileges.rows[0]).toEqual({
      can_select: true, can_insert: false, can_update: false, can_delete: false,
    });
    expect(await readPilotAiStatus(reader, bucketKey)).toEqual({
      count: 7, startingCount: 7, nextSlot: 8, blocked: false,
    });
    expect(await readPilotAiStatus(reader, pilotAiBucketKey("missing-budget"))).toEqual({
      count: 0, startingCount: null, nextSlot: null, blocked: true,
    });
  });

  it("fails closed on a hold using the same read-only snapshot", async () => {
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
    expect(await readPilotAiStatus(reader, bucketKey)).toMatchObject({
      count: 7, startingCount: 7, nextSlot: null, blocked: true,
    });
  });
});
