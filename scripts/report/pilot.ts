import { pathToFileURL } from "node:url";
import { acquisitionReview, readAcquisition, type AcquisitionReview } from "./pilot-acquisition";
import { Pool } from "pg";
import { assertDatabaseUrl, assertTarget } from "../neon/target";
import { lastCompleteWeek, parseIsoWeek, parseZonedTimestamp, weekCloseCutoff, type ReportWeek } from "./week";
import { collectPilotReport, type PilotReport } from "./pilot-queries";
import { formatPilotText } from "./pilot-format";
import { PackError, packRecoveryAdvice, writePilotPack } from "./pack";
import { assertReportDatabase, ReportError } from "./value";

type Env = Record<string, string | undefined>;

export interface PilotConfig {
  url: string;
  target: { host: string; database: string; port: number };
  cohort: string;
  week: ReportWeek;
  asOf: string;
  json: boolean;
  /** Directory for the weekly decision pack, or null when not requested. */
  pack: string | null;
  force: boolean;
  acquisition?: string;
}

const COHORT = /^[a-z0-9][a-z0-9-]{1,39}$/;

function parseTargetPort(value: string): number {
  const port = Number(value);
  if (!/^[0-9]{1,5}$/.test(value) || port < 1 || port > 65_535) throw new ReportError("configuration");
  return port;
}

/**
 * The host and database must match the URL. A pack replay also names the
 * expected port so a different service on the same host fails before connection.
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

  const port = parseTargetPort(url.port || env.PGPORT || "5432");
  // Pin the value that pg will use, including its fallback when the URL omits a port.
  url.port = String(port);
  let expectedPort: number | undefined;
  let cohort = env.PILOT_COHORT?.trim() ?? "";
  let requestedWeek: ReportWeek | null = null;
  let explicitAsOf: string | null = null;
  let json = false;
  let pack: string | null = null;
  let force = false;
  let acquisition: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--acquisition") {
      const file = argv[++i];
      if (acquisition || !file?.trim() || file.startsWith("--")) throw new ReportError("configuration");
      acquisition = file;
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--force") {
      force = true;
      continue;
    }
    if (arg === "--cohort" || arg === "--week" || arg === "--as-of" || arg === "--pack" || arg === "--target-port") {
      const value = argv[++i];
      if (!value) throw new ReportError("configuration");
      try {
        if (arg === "--cohort") cohort = value;
        if (arg === "--week") requestedWeek = parseIsoWeek(value);
        if (arg === "--pack") pack = value;
        if (arg === "--target-port") expectedPort = parseTargetPort(value);
        if (arg === "--as-of") {
          explicitAsOf = parseZonedTimestamp(value, 6);
          if (!explicitAsOf) throw new Error("configuration");
        }
      } catch (cause) {
        throw new ReportError("configuration", { cause });
      }
      continue;
    }
    throw new ReportError("configuration");
  }
  if (!COHORT.test(cohort)) throw new ReportError("configuration");
  if (expectedPort !== undefined && expectedPort !== port) throw new ReportError("target");
  // Forcing a pack write without naming a directory would silently do nothing.
  if (force && !pack) throw new ReportError("configuration");
  const nowIso = now.toISOString();
  if (explicitAsOf) {
    const cutoffMs = Date.parse(explicitAsOf);
    // The normalizer emits extra digits only for a nonzero sub-millisecond part.
    if (cutoffMs > now.getTime() || (cutoffMs === now.getTime() && explicitAsOf.length > nowIso.length)) {
      throw new ReportError("future_cutoff");
    }
  }
  // Use the last complete week by default. For a week still in progress,
  // default to the current observation time and leave week-close reporting for later.
  const week = requestedWeek ?? lastCompleteWeek(now);
  const asOf = explicitAsOf ?? (now < week.end ? nowIso : weekCloseCutoff(week.end));
  return { url: url.href, target: { host, database, port }, cohort, week, asOf, json, pack, force, ...(acquisition && { acquisition }) };
}

export async function runPilotReport(
  config: PilotConfig,
  connect: (url: string) => Pick<Pool, "connect" | "end"> = (url) =>
    new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000, query_timeout: 30_000 }),
): Promise<PilotReport & { acquisition?: AcquisitionReview }> {
  const input = config.acquisition ? await readAcquisition(config.acquisition, config) : null;
  const pool = connect(config.url);
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await assertReportDatabase(client, config.target.database);
      const report = await collectPilotReport(client, { cohort: config.cohort, asOf: config.asOf, week: config.week });
      return input ? { ...report, acquisition: acquisitionReview(input, report.gate) } : report;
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
    const summary = formatPilotText(report);
    console.log(config.json ? JSON.stringify(report, null, 2) : summary);
    if (config.pack) {
      const path = await writePilotPack(config.pack, {
        cohort: config.cohort,
        week: config.week,
        asOf: config.asOf,
        generatedAt: new Date(),
        target: config.target,
        acquisitionSha256: report.acquisition?.sha256,
      }, summary, { force: config.force });
      // stderr keeps stdout a clean report for pipes and `--json` consumers.
      console.error(`pack: ${path}`);
    }
  } catch (error) {
    // Use fixed codes and recovery text because raw causes can contain private details.
    const category = error instanceof ReportError || error instanceof PackError ? error.category : "query_failed";
    console.error(`report:pilot failed: ${category}`);
    if (error instanceof PackError) console.error(packRecoveryAdvice(error));
    process.exitCode = 1;
  }
}
