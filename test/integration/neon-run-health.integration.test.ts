import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseUsageRow, USAGE_QUERY } from "../../lib/ops/allowance-health-sql";
import { summariseAllowanceHealth } from "../../lib/ops/allowance-health";
import { OUTBOX_QUERY, RUNS_QUERY } from "../../lib/ops/run-health-sql";
import { applyMigrations } from "../../scripts/neon/migrations";
import { configureAllowances, AllowanceHealthError } from "../../scripts/ops/check-allowances";
import { configureRunHealth, RunHealthError } from "../../scripts/ops/check-run-health";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "./neon-database";

/**
 * The ops checks are the only part of P25.1/P25.3 that touches the real schema.
 * Proving them against a migrated database catches a renamed column before an
 * operator's alert quietly stops working. Behaviour is covered by the unit
 * tests; this file proves the SQL against the real catalog.
 */
describe.runIf(process.env.NEON_INTEGRATION === "1")("Ops checks against a migrated database", () => {
  let fixture: NeonDatabaseFixture;
  let owner: Pool;

  beforeAll(async () => {
    fixture = await startNeonDatabaseFixture("test");
    owner = new Pool({ connectionString: fixture.databaseUrl, connectionTimeoutMillis: 5_000 });
    await owner.query(
      "CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS; CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime",
    );
    await applyMigrations(owner);
  }, 180_000);

  afterAll(async () => {
    await owner?.end().catch(() => {});
    fixture?.stop();
  });

  it("reads the run-health queries and the partial index on the real schema", async () => {
    const client = await owner.connect();
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      expect((await client.query(OUTBOX_QUERY, ["1440 minutes"])).rows).toEqual([]);
      expect((await client.query(RUNS_QUERY, ["180 seconds"])).rows).toEqual([]);
      // P25.4: the alerting pass must stay cheap as run history grows.
      const index = await client.query("select indexname from pg_indexes where schemaname = 'public' and indexname = 'action_runs_open_idx'");
      expect(index.rows).toHaveLength(1);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  });

  it("reads the allowance query and reports clear on an empty period", async () => {
    const client = await owner.connect();
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const usage = await client.query(USAGE_QUERY, ["2026-11"]);
      expect(usage.rows).toEqual([]);
      const health = summariseAllowanceHealth({ period: "2026-11", rows: usage.rows.map(parseUsageRow) });
      expect(health).toMatchObject({ status: "clear", checked: 0 });
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  });

  it("refuses a database URL that does not match the named target", () => {
    const env = { DATABASE_URL: "postgres://fixture:fixture-only@127.0.0.1:6543/expected_db" };
    expect(() => configureRunHealth(env, ["--host", "127.0.0.1", "--database", "other_db"])).toThrow(RunHealthError);
    expect(() => configureRunHealth(env, ["--database", "expected_db"])).toThrow(RunHealthError);
    expect(configureRunHealth(env, ["--host", "127.0.0.1", "--database", "expected_db"])).toMatchObject({ database: "expected_db" });

    expect(() => configureAllowances(env, ["--host", "127.0.0.1", "--database", "expected_db"])).toThrow(AllowanceHealthError);
    expect(() => configureAllowances(env, ["--host", "127.0.0.1", "--database", "expected_db", "--period", "2026-13"])).toThrow(AllowanceHealthError);
    expect(configureAllowances(env, ["--host", "127.0.0.1", "--database", "expected_db", "--period", "2026-11"])).toMatchObject({
      period: "2026-11",
    });
  });
});
