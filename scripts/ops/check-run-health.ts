import { pathToFileURL } from "node:url";

import { Pool } from "pg";

import {
  MAIL_WEDGED_INTERVAL,
  OUTBOX_QUERY,
  RUNS_QUERY,
  parseOutboxRow,
  parseRunRow,
  summariseRunHealth,
  type RunHealth,
} from "../../lib/ops/run-health-sql";
import { RUN_STALE_AFTER_MS } from "../../lib/workspace/run-stale";
import { exitCodeFor } from "../../lib/ops/exit-code";
import { assertDatabaseUrl, assertTarget } from "../neon/target";

/**
 * P25.3: one command an operator or a scheduler runs to answer "is anything
 * silently stuck?" without reading dashboards. Attention exits non-zero so an
 * alert can be wired to the exit code; a clean run exits zero.
 */

export class RunHealthError extends Error {
  constructor(readonly kind: "configuration" | "target" | "query_failed", options?: { cause?: unknown }) {
    super(kind, options);
    this.name = "RunHealthError";
  }
}

type Env = Record<string, string | undefined>;

export type RunHealthConfig = { url: URL; host: string; database: string };

export function configureRunHealth(env: Env, args: string[]): RunHealthConfig {
  const host = readFlag(args, "--host");
  const database = readFlag(args, "--database");
  if (!host || !database) throw new RunHealthError("configuration");

  const raw = env.DATABASE_URL?.trim();
  if (!raw) throw new RunHealthError("configuration");
  let url: URL;
  try {
    url = new URL(raw);
  } catch (cause) {
    throw new RunHealthError("configuration", { cause });
  }
  try {
    assertDatabaseUrl(url);
    assertTarget([url], host, database);
  } catch (cause) {
    throw new RunHealthError("target", { cause });
  }
  return { url, host, database };
}

function readFlag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1]?.trim();
  return value && !value.startsWith("--") ? value : undefined;
}

export async function runRunHealthCheck(
  config: RunHealthConfig,
  connect: (url: string) => Pick<Pool, "connect" | "end"> = url =>
    new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000, query_timeout: 30_000 }),
  now: () => Date = () => new Date(),
): Promise<RunHealth> {
  const pool = connect(config.url.href);
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const outbox = await client.query<{ state: string; attempts: number; kind: string; updated_at: string; last_error: string | null }>(
        OUTBOX_QUERY,
        [MAIL_WEDGED_INTERVAL],
      );
      const runs = await client.query<{ state: string; started_at: string | null; created_at: string }>(RUNS_QUERY, [
        `${Math.ceil(RUN_STALE_AFTER_MS / 1000)} seconds`,
      ]);
      return summariseRunHealth({
        now: now(),
        mail: outbox.rows.map(parseOutboxRow),
        runs: runs.rows.map(parseRunRow),
      });
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  } catch (cause) {
    if (cause instanceof RunHealthError) throw cause;
    throw new RunHealthError("query_failed", { cause });
  } finally {
    await pool.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = configureRunHealth(process.env, process.argv.slice(2));
    const health = await runRunHealthCheck(config);
    console.log(`Run health for ${config.host}/${config.database}: ${health.status}`);
    console.log(
      `  dead mail ${health.deadMail} · retrying ${health.retryingMail} · wedged ${health.wedgedMail} · open runs past ${Math.round(RUN_STALE_AFTER_MS / 60_000)} min ${health.stuckRuns}`,
    );
    for (const finding of health.findings) console.log(`  - ${finding}`);
    process.exitCode = exitCodeFor(health.status);
  } catch (error) {
    const kind = error instanceof RunHealthError ? error.kind : "query_failed";
    console.error(
      kind === "configuration"
        ? "Usage: OPS check-run-health --host <db-host> --database <db-name> with DATABASE_URL set."
        : kind === "target"
          ? "DATABASE_URL does not point at the host and database you named. Nothing was queried."
          : "The run health check could not complete. Nothing was written.",
    );
    process.exitCode = 2;
  }
}
