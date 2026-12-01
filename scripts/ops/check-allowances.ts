import { pathToFileURL } from "node:url";

import { Pool } from "pg";

import { summariseAllowanceHealth, type AllowanceHealth } from "../../lib/ops/allowance-health";
import { parseUsageRow, USAGE_QUERY } from "../../lib/ops/allowance-health-sql";
import { exitCodeFor } from "../../lib/ops/exit-code";
import { assertDatabaseUrl, assertTarget } from "../neon/target";

/**
 * P25.1: one read-only pass over the current period's usage rows. Attention
 * exits non-zero so a scheduler can alert; nothing here writes.
 */

export class AllowanceHealthError extends Error {
  constructor(readonly kind: "configuration" | "target" | "query_failed", options?: { cause?: unknown }) {
    super(kind, options);
    this.name = "AllowanceHealthError";
  }
}

type Env = Record<string, string | undefined>;

export type AllowanceConfig = { url: URL; host: string; database: string; period: string };

export function configureAllowances(env: Env, args: string[]): AllowanceConfig {
  const host = readFlag(args, "--host");
  const database = readFlag(args, "--database");
  const period = readFlag(args, "--period");
  if (!host || !database || !period || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(period)) throw new AllowanceHealthError("configuration");

  const raw = env.DATABASE_URL?.trim();
  if (!raw) throw new AllowanceHealthError("configuration");
  let url: URL;
  try {
    url = new URL(raw);
  } catch (cause) {
    throw new AllowanceHealthError("configuration", { cause });
  }
  try {
    assertDatabaseUrl(url);
    assertTarget([url], host, database);
  } catch (cause) {
    throw new AllowanceHealthError("target", { cause });
  }
  return { url, host, database, period };
}

function readFlag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1]?.trim();
  return value && !value.startsWith("--") ? value : undefined;
}

export async function runAllowanceCheck(
  config: AllowanceConfig,
  connect: (url: string) => Pick<Pool, "connect" | "end"> = url =>
    new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000, query_timeout: 30_000 }),
): Promise<AllowanceHealth> {
  const pool = connect(config.url.href);
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const usage = await client.query<{
        workspace_id: string;
        period: string;
        approved_deliveries: number;
        stored_allowance: number | null;
        tier: string;
      }>(USAGE_QUERY, [config.period]);
      return summariseAllowanceHealth({ period: config.period, rows: usage.rows.map(parseUsageRow) });
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  } catch (cause) {
    if (cause instanceof AllowanceHealthError) throw cause;
    throw new AllowanceHealthError("query_failed", { cause });
  } finally {
    await pool.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = configureAllowances(process.env, process.argv.slice(2));
    const health = await runAllowanceCheck(config);
    console.log(`Allowance health for ${config.host}/${config.database} in ${config.period}: ${health.status} (${health.checked} usage rows)`);
    for (const finding of health.findings) console.log(`  - ${finding}`);
    process.exitCode = exitCodeFor(health.status);
  } catch (error) {
    const kind = error instanceof AllowanceHealthError ? error.kind : "query_failed";
    console.error(
      kind === "configuration"
        ? "Usage: OPS check-allowances --host <db-host> --database <db-name> --period YYYY-MM with DATABASE_URL set."
        : kind === "target"
          ? "DATABASE_URL does not point at the host and database you named. Nothing was queried."
          : "The allowance check could not complete. Nothing was written.",
    );
    process.exitCode = 2;
  }
}
