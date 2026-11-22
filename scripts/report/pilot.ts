import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { assertDatabaseUrl, assertTarget } from "../neon/target";
import { lastCompleteWeek, parseIsoWeek, type ReportWeek } from "./week";
import { collectPilotReport, type PilotReport } from "./pilot-queries";
import { formatPilotText } from "./pilot-format";
import { PackError, writePilotPack } from "./pack";
import { ReportError } from "./value";

type Env = Record<string, string | undefined>;

export interface PilotConfig {
  url: string;
  target: { host: string; database: string };
  cohort: string;
  week: ReportWeek;
  asOf: Date;
  json: boolean;
  /** Directory for the weekly decision pack, or null when not requested. */
  pack: string | null;
  force: boolean;
}

const COHORT = /^[a-z0-9][a-z0-9-]{1,39}$/;

/**
 * Same target guard as the weekly value report: an explicit host and database
 * must match the URL, so a stray DATABASE_URL cannot be read for pilot data.
 */
export function configurePilot(env: Env, argv: string[], now: Date = new Date()): PilotConfig {
  const raw = env.DATABASE_URL?.trim();
  const host = env.VALUE_REPORT_HOST?.trim();
  const database = env.VALUE_REPORT_DATABASE?.trim();
  if (!raw || !host || !database) throw new ReportError("configuration");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ReportError("configuration");
  }
  try {
    assertDatabaseUrl(url);
    assertTarget([url], host, database);
  } catch (cause) {
    throw new ReportError(cause instanceof Error && cause.message === "target" ? "target" : "configuration", { cause });
  }

  let cohort = env.PILOT_COHORT?.trim() ?? "";
  let requestedWeek: ReportWeek | null = null;
  let explicitAsOf: Date | null = null;
  let json = false;
  let pack: string | null = null;
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--force") {
      force = true;
      continue;
    }
    if (arg === "--cohort" || arg === "--week" || arg === "--as-of" || arg === "--pack") {
      const value = argv[++i];
      if (!value) throw new ReportError("configuration");
      try {
        if (arg === "--cohort") cohort = value;
        if (arg === "--week") requestedWeek = parseIsoWeek(value);
        if (arg === "--pack") pack = value;
        if (arg === "--as-of") {
          const parsed = new Date(value);
          if (Number.isNaN(parsed.getTime())) throw new Error("configuration");
          explicitAsOf = parsed;
        }
      } catch (cause) {
        throw new ReportError("configuration", { cause });
      }
      continue;
    }
    throw new ReportError("configuration");
  }
  if (!COHORT.test(cohort)) throw new ReportError("configuration");
  // Forcing a pack write without naming a directory would silently do nothing.
  if (force && !pack) throw new ReportError("configuration");
  // A report without --as-of is the requested week's final instant (default:
  // the last complete week). --as-of is deliberately an explicit preview knob;
  // otherwise old runbooks would silently report a different decision clock.
  const week = requestedWeek ?? lastCompleteWeek(now);
  const asOf = explicitAsOf ?? new Date(Math.min(now.getTime(), week.end.getTime() - 1));
  return { url: raw, target: { host, database }, cohort, week, asOf, json, pack, force };
}

export async function runPilotReport(
  config: PilotConfig,
  connect: (url: string) => Pick<Pool, "connect" | "end"> = (url) =>
    new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000, query_timeout: 30_000 }),
): Promise<PilotReport> {
  const pool = connect(config.url);
  try {
    const client = await pool.connect();
    try {
      // A write in this transaction is rejected by PostgreSQL, not merely unused.
      await client.query("BEGIN TRANSACTION READ ONLY");
      const identity = (await client.query<{ database: string }>("SELECT current_database() AS database")).rows[0];
      if (identity?.database !== config.target.database) throw new ReportError("target");
      return await collectPilotReport(client, { cohort: config.cohort, asOf: config.asOf, week: config.week });
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  } catch (cause) {
    if (cause instanceof ReportError) throw cause;
    throw new ReportError("query_failed", { cause });
  } finally {
    await pool.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = configurePilot(process.env, process.argv.slice(2));
    const report = await runPilotReport(config);
    const text = config.json ? JSON.stringify(report, null, 2) : formatPilotText(report);
    console.log(text);
    if (config.pack) {
      const path = await writePilotPack(config.pack, {
        cohort: config.cohort,
        week: config.week,
        asOf: config.asOf,
        generatedAt: new Date(),
        target: config.target,
      }, text, { force: config.force });
      // stderr keeps stdout a clean report for pipes and `--json` consumers.
      console.error(`pack: ${path}`);
    }
  } catch (error) {
    // Fixed categories/error codes only: never echo a URL, driver message or
    // cause, which can contain connection details.
    const category = error instanceof ReportError || error instanceof PackError ? error.category : "query_failed";
    console.error(`report:pilot failed: ${category}`);
    process.exitCode = 1;
  }
}
