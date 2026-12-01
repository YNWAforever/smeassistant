import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Pool, type PoolClient } from "pg";
import { assertDatabaseUrl, assertTarget } from "../neon/target";
import { isPilotGateEligible, pilotGateCriteria, type PilotGateCriteria, PILOT_GATE_ELIGIBILITY_SQL, PILOT_GATE_LIMIT, PILOT_MATURITY_INTERVAL_SQL, pilotTimestampSql } from "./pilot-queries";
import { assertReportDatabase, ReportError } from "./value";
import { parseZonedTimestamp } from "./week";

/**
 * Narrow local operator import for the owner pilot. CSV in, one transaction out.
 * This is not an app route: it is run by the operator with the same explicit
 * target guard as the read-only report. It never stores a contact detail: the
 * operator resolves the verified owner, and the file carries only the app user
 * id plus anonymous owner code.
 *
 * Proof contract: the operator attests the declared ownership method. The CLI
 * checks a live accepted owner membership in a non-demo/internal workspace in
 * the row's market. Only `oauth_verified` and `staff_assigned` enter the gate;
 * `contact_preference`, `email_consent` and `unknown` are roll-up-only and must
 * never be described as verified ownership.
 *
 * Re-import rules: gate-defining columns (market, enrolled_at, onboarding_help,
 * ownership_claim) are frozen after the first import; unchanged rows are
 * idempotent; a real active -> withdrawn transition is allowed even after the
 * owner's membership was revoked. No contact columns are accepted.
 */
export const PILOT_ENROLLMENT_HEADERS = [
  "owner_code",
  "owner_user_id",
  "market",
  "enrolled_at",
  "acquisition_source",
  "onboarding_help",
  "ownership_claim",
  "contact_channel",
  "experiment_order",
] as const;
const OPTIONAL_HEADERS = ["status", "import_batch", "email_arm"] as const;
const ALLOWED_HEADERS = new Set<string>([...PILOT_ENROLLMENT_HEADERS, ...OPTIONAL_HEADERS, "cohort"]);
const FORBIDDEN_CONTACT_HEADERS = ["email", "phone", "whatsapp", "line", "contact", "contact_identifier", "name"] as const;

export type PilotCsvRow = Record<string, string>;
type PilotEnrollmentStatus = "active" | "withdrawn";

export interface PilotImportRow {
  sourceLine?: number;
  cohort: string;
  ownerCode: string;
  ownerUserId: string;
  market: "hk" | "tw";
  enrolledAt: string;
  /** An omitted status preserves an existing enrolment or starts a new one as active. */
  status: PilotEnrollmentStatus | null;
  acquisitionSource: string;
  onboardingHelp: string;
  ownershipClaim: string;
  contactChannel: string;
  experimentOrder: string;
  /** An omitted arm preserves an existing assignment or defaults a new owner to not_run. */
  emailArm: string | null;
  importBatch: string | null;
}

type PilotImportOutcome = "created" | "updated" | "unchanged";
type PilotImportChangedField = "status" | "contact_channel" | "email_arm" | "import_batch";

interface PilotImportPreviewRow {
  ownerCode: string;
  sourceLine: number | null;
  outcome: PilotImportOutcome;
  changedFields: PilotImportChangedField[];
  previousStatus: PilotEnrollmentStatus | null;
  status: PilotEnrollmentStatus;
  previousEmailArm: string | null;
  emailArm: string;
  gateCriteria: PilotGateCriteria;
}

export interface PilotImportResult {
  cohort: string;
  created: number;
  updated: number;
  unchanged: number;
  rows?: PilotImportPreviewRow[];
}

export const PILOT_OWNER_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/;
const COHORT = /^[a-z0-9][a-z0-9-]{1,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACQUISITION = ["direct", "partner", "unknown"] as const;
const ONBOARDING = ["none", "operator", "unknown"] as const;
const CLAIM = ["oauth_verified", "staff_assigned", "contact_preference", "email_consent", "unknown"] as const;
const CHANNEL = ["whatsapp", "line", "phone", "email", "in_person", "unknown"] as const;
const ORDER = ["ordinary_first", "guided_first", "not_run", "unknown"] as const;
const STATUS = ["active", "withdrawn"] as const;
const ARM = ["weekly_email", "control", "not_run"] as const;

class PilotImportError extends Error {
  constructor(readonly code: string, readonly line?: number, ownerCode?: string) {
    super(ownerCode ? `${code}:${ownerCode}` : line === undefined ? code : `row ${line}: ${code}`);
  }
}

export function formatPilotImportError(error: unknown): string {
  if (error instanceof ReportError) return error.category;
  if (!(error instanceof PilotImportError)) return "import_failed";
  return error.line === undefined ? error.code : `row ${error.line}: ${error.code}`;
}

/** RFC 4180 subset: quoted commas, doubled quotes, CRLF; no embedded newlines. */
export function parseCsv(text: string): { headers: string[]; rows: PilotCsvRow[]; lineNumbers: number[] } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/)
    .map((value, index) => ({ value, number: index + 1 })).filter(line => line.value.trim().length > 0);
  const [header, ...data] = lines;
  if (!header) throw new PilotImportError("csv_empty");
  const parseLine = ({ value: line, number }: typeof header): string[] => {
    const cells: string[] = [];
    let current = "";
    let quoted = false;
    let quoteClosed = false;
    for (let i = 0; i < line.length; i++) {
      const character = line[i];
      if (quoted) {
        if (character === '"') {
          if (line[i + 1] === '"') {
            current += '"';
            i += 1;
          } else {
            quoted = false;
            quoteClosed = true;
          }
        } else {
          current += character;
        }
      } else if (character === ",") {
        cells.push(current.trim());
        current = "";
        quoteClosed = false;
      } else if (quoteClosed) {
        if (character.trim()) throw new PilotImportError("csv_quote", number);
      } else if (character === '"') {
        if (current.trim().length > 0) throw new PilotImportError("csv_quote", number);
        quoted = true;
      } else {
        current += character;
      }
    }
    if (quoted) throw new PilotImportError("csv_quote", number);
    cells.push(current.trim());
    return cells;
  };
  const headers = parseLine(header).map(name => name.toLowerCase());
  const seen = new Set<string>();
  for (const name of headers) {
    if (!ALLOWED_HEADERS.has(name)) {
      if (FORBIDDEN_CONTACT_HEADERS.some(forbidden => name.includes(forbidden))) throw new PilotImportError("contact_detail_not_allowed", header.number);
      throw new PilotImportError("unknown_header", header.number);
    }
    if (seen.has(name)) throw new PilotImportError("duplicate_header", header.number);
    seen.add(name);
  }
  for (const required of PILOT_ENROLLMENT_HEADERS) {
    if (!seen.has(required)) throw new PilotImportError("missing_header", header.number);
  }
  const rows = data.map(line => {
    const cells = parseLine(line);
    if (cells.length !== headers.length) throw new PilotImportError("row_width", line.number);
    return Object.fromEntries(headers.map((name, index) => [name, cells[index] ?? ""]));
  });
  return { headers, rows, lineNumbers: data.map(line => line.number) };
}

export function parseEnrollmentRows(rows: PilotCsvRow[], input: { cohort: string; batch?: string; lineNumbers?: number[] }): PilotImportRow[] {
  if (!COHORT.test(input.cohort)) throw new PilotImportError("cohort");
  const ownerCodes = new Set<string>();
  const ownerUsers = new Set<string>();
  return rows.map((row, index) => {
    const sourceLine = input.lineNumbers?.[index] ?? index + 2;
    const fail = (reason: string): never => { throw new PilotImportError(reason, sourceLine); };
    if (row.cohort && row.cohort !== input.cohort) fail("cohort_mismatch");
    const ownerCode = row.owner_code ?? "";
    const ownerUserId = (row.owner_user_id ?? "").toLowerCase();
    const enrolledAt = parseZonedTimestamp(row.enrolled_at ?? "");
    if (!PILOT_OWNER_CODE.test(ownerCode)) fail("owner_code");
    if (!UUID.test(ownerUserId)) fail("owner_user_id");
    if (ownerCodes.has(ownerCode)) fail("duplicate_owner_code");
    if (ownerUsers.has(ownerUserId)) fail("duplicate_owner_user");
    ownerCodes.add(ownerCode);
    ownerUsers.add(ownerUserId);
    if (row.market !== "hk" && row.market !== "tw") fail("market");
    const normalizedEnrolledAt = enrolledAt ?? fail("enrolled_at");
    const status = row.status || null;
    if (status !== null && !STATUS.includes(status as PilotEnrollmentStatus)) fail("status");
    if (!ACQUISITION.includes((row.acquisition_source ?? "") as typeof ACQUISITION[number])) fail("acquisition_source");
    if (!ONBOARDING.includes((row.onboarding_help ?? "") as typeof ONBOARDING[number])) fail("onboarding_help");
    if (!CLAIM.includes((row.ownership_claim ?? "") as typeof CLAIM[number])) fail("ownership_claim");
    if (!CHANNEL.includes((row.contact_channel ?? "") as typeof CHANNEL[number])) fail("contact_channel");
    if (!ORDER.includes((row.experiment_order ?? "") as typeof ORDER[number])) fail("experiment_order");
    const emailArm = row.email_arm || null;
    if (emailArm !== null && !ARM.includes(emailArm as typeof ARM[number])) fail("email_arm");
    return {
      sourceLine,
      cohort: input.cohort,
      ownerCode,
      ownerUserId,
      market: row.market as "hk" | "tw",
      enrolledAt: normalizedEnrolledAt,
      status: status as PilotEnrollmentStatus | null,
      acquisitionSource: row.acquisition_source!,
      onboardingHelp: row.onboarding_help!,
      ownershipClaim: row.ownership_claim!,
      contactChannel: row.contact_channel!,
      experimentOrder: row.experiment_order!,
      emailArm,
      importBatch: input.batch || row.import_batch || null,
    };
  });
}

interface ExistingEnrollment {
  owner_code: string;
  market: string;
  enrolled_at: string;
  status: PilotEnrollmentStatus;
  acquisition_source: string;
  onboarding_help: string;
  ownership_claim: string;
  contact_channel: string;
  experiment_order: string;
  email_arm: string;
  import_batch: string | null;
}

const iso = (value: string): string => new Date(value).toISOString();

async function loadExisting(client: PoolClient, row: PilotImportRow, apply: boolean): Promise<ExistingEnrollment | null> {
  const result = await client.query<ExistingEnrollment>(`
    SELECT owner_code, market, ${pilotTimestampSql("enrolled_at")} AS enrolled_at, status,
           acquisition_source, onboarding_help, ownership_claim,
           contact_channel, experiment_order, email_arm, import_batch
      FROM public.owner_pilot_enrollments
     WHERE cohort = $1 AND owner_user_id = $2${apply ? " FOR UPDATE" : ""}`, [row.cohort, row.ownerUserId]);
  return result.rows[0] ?? null;
}

async function verifiedOwner(client: PoolClient, userId: string, market: "hk" | "tw"): Promise<boolean> {
  const row = (await client.query<{ verified: boolean }>(`
    SELECT EXISTS (
      SELECT 1
        FROM public.workspace_members wm
        JOIN public.workspaces w ON w.id = wm.workspace_id
       WHERE wm.user_id = $1
         AND wm.role = 'owner'
         AND wm.accepted_at IS NOT NULL
         AND NOT w.is_demo
         AND NOT w.is_internal
         AND w.market = $2
    ) AS verified`, [userId, market])).rows[0];
  return row?.verified === true;
}

async function ownerCodeTakenBy(client: PoolClient, row: PilotImportRow): Promise<boolean> {
  const result = await client.query<{ owner_user_id: string }>(
    "SELECT owner_user_id FROM public.owner_pilot_enrollments WHERE cohort=$1 AND owner_code=$2",
    [row.cohort, row.ownerCode],
  );
  return result.rows[0] !== undefined && result.rows[0].owner_user_id !== row.ownerUserId;
}

/**
 * Re-import is idempotent for unchanged rows. The gate-defining columns
 * (market, enrolled_at, onboarding_help, ownership_claim) are frozen after the
 * first import so a retry cannot move an owner between gate groups or move the
 * 30-day clock. A real status transition to withdrawn is allowed even after the
 * owner's accepted membership was revoked; other changes need a live accepted
 * owner membership in the row's market.
 */
async function importRows(client: PoolClient, rows: PilotImportRow[], apply: boolean, preview: boolean): Promise<PilotImportResult> {
  const result: PilotImportResult = { cohort: rows[0]?.cohort ?? "", created: 0, updated: 0, unchanged: 0 };
  if (preview) result.rows = [];
  function record(
    row: PilotImportRow,
    outcome: PilotImportOutcome,
    status: PilotEnrollmentStatus,
    emailArm: string,
    existing: ExistingEnrollment | null,
    changedFields: PilotImportChangedField[] = [],
  ) {
    result[outcome] += 1;
    result.rows?.push({
      ownerCode: row.ownerCode,
      sourceLine: row.sourceLine ?? null,
      outcome,
      changedFields,
      previousStatus: existing?.status ?? null,
      status,
      previousEmailArm: existing ? existing.email_arm ?? "not_run" : null,
      emailArm,
      gateCriteria: pilotGateCriteria(row),
    });
  }
  const gateBoundaries = new Map<string, string | null>();
  for (const row of rows) {
    const rowError = (code: string) => new PilotImportError(code, row.sourceLine, row.ownerCode);
    const existing = await loadExisting(client, row, apply);
    if (existing) {
      if (existing.owner_code !== row.ownerCode) throw rowError("owner_code_conflict");
      if (existing.market !== row.market
        || iso(existing.enrolled_at) !== row.enrolledAt
        || existing.acquisition_source !== row.acquisitionSource
        || existing.experiment_order !== row.experimentOrder
        || existing.onboarding_help !== row.onboardingHelp
        || existing.ownership_claim !== row.ownershipClaim) {
        throw rowError("gate_definition_frozen");
      }
      const status = row.status ?? existing.status;
      if (existing.status === "withdrawn" && status === "active") throw rowError("withdrawal_is_final");
      // Baseline CSVs may predate the experiment. Preserve the stored arm when
      // the cell is blank, and allow one explicit assignment from not_run.
      const existingArm = existing.email_arm ?? "not_run";
      const emailArm = row.emailArm ?? existingArm;
      if (existingArm !== "not_run" && existingArm !== emailArm) {
        throw rowError("email_arm_frozen");
      }
      // An omitted batch is "keep the prior batch label", not "clear it", so a
      // plain reimport of the same file stays unchanged.
      const importBatch = row.importBatch ?? existing.import_batch;
      const changedFields: PilotImportChangedField[] = [];
      if (existing.status !== status) changedFields.push("status");
      if (existing.contact_channel !== row.contactChannel) changedFields.push("contact_channel");
      if (existingArm !== emailArm) changedFields.push("email_arm");
      if (existing.import_batch !== importBatch) changedFields.push("import_batch");
      if (changedFields.length === 0) {
        record(row, "unchanged", status, emailArm, existing);
        continue;
      }
      const withdrawing = existing.status === "active" && status === "withdrawn";
      if (!withdrawing && !await verifiedOwner(client, row.ownerUserId, row.market)) {
        throw rowError("owner_not_verified");
      }
      if (apply) {
        await client.query(`
          UPDATE public.owner_pilot_enrollments
             SET status = $3,
                 contact_channel = $4,
                 import_batch = $5,
                 email_arm = $6,
                  email_arm_assigned_at = CASE WHEN email_arm = 'not_run' AND $6 <> 'not_run'
                    THEN greatest(statement_timestamp(), enrolled_at) ELSE email_arm_assigned_at END,
                 updated_at = now()
           WHERE cohort = $1 AND owner_user_id = $2`, [
          row.cohort, row.ownerUserId, status, row.contactChannel, importBatch, emailArm,
        ]);
      }
      record(row, "updated", status, emailArm, existing, changedFields);
      continue;
    }

    if (await ownerCodeTakenBy(client, row)) throw rowError("owner_code_conflict");
    if (!await verifiedOwner(client, row.ownerUserId, row.market)) throw rowError("owner_not_verified");
    if (isPilotGateEligible(row)) {
      // Read once before inserting any gate-eligible row from this cohort's batch.
      // A batch that fills the gate can be in any order. A later batch cannot
      // displace the selected owners, including enrolments tied at the cutoff.
      if (!gateBoundaries.has(row.cohort)) {
        const boundary = await client.query<{ boundary_at: string }>(`
          SELECT ${pilotTimestampSql("enrolled_at")} AS boundary_at FROM public.owner_pilot_enrollments
           WHERE cohort = $1 AND ${PILOT_GATE_ELIGIBILITY_SQL}
             AND enrolled_at + ${PILOT_MATURITY_INTERVAL_SQL} <= statement_timestamp()
           ORDER BY enrolled_at, id
           OFFSET $2 LIMIT 1`, [row.cohort, PILOT_GATE_LIMIT - 1]);
        gateBoundaries.set(row.cohort, boundary.rows[0]?.boundary_at ?? null);
      }
      const cutoff = gateBoundaries.get(row.cohort);
      if (cutoff && Date.parse(row.enrolledAt) <= Date.parse(cutoff)) {
        throw rowError("gate_denominator_frozen");
      }
    }
    const status = row.status ?? "active";
    const emailArm = row.emailArm ?? "not_run";
    if (apply) {
      await client.query(`
        INSERT INTO public.owner_pilot_enrollments (
          cohort, owner_code, owner_user_id, market, enrolled_at, status,
          acquisition_source, onboarding_help, ownership_claim, contact_channel,
          experiment_order, email_arm, import_batch, email_arm_assigned_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
          CASE WHEN $12 <> 'not_run' THEN greatest(statement_timestamp(), $5::timestamptz) END)`, [
        row.cohort, row.ownerCode, row.ownerUserId, row.market, row.enrolledAt, status,
        row.acquisitionSource, row.onboardingHelp, row.ownershipClaim, row.contactChannel,
        row.experimentOrder, emailArm, row.importBatch,
      ]).catch((error: { code?: string }) => {
        if (error.code === "23505") throw rowError("owner_code_conflict");
        throw error;
      });
    }
    record(row, "created", status, emailArm, null);
  }
  return result;
}

export interface PilotImportConfig {
  url: string;
  target: { host: string; database: string };
  cohort: string;
  file: string;
  apply: boolean;
  preview: boolean;
  batch: string | null;
}

export function configureImport(env: Record<string, string | undefined>, argv: string[]): PilotImportConfig {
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
  let file = "";
  let apply = false;
  let preview = false;
  let batch: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--apply") { apply = true; continue; }
    if (arg === "--preview") { preview = true; continue; }
    if (arg === "--cohort" || arg === "--file" || arg === "--batch") {
      const value = argv[++i];
      if (!value) throw new ReportError("configuration");
      if (arg === "--cohort") cohort = value;
      if (arg === "--file") file = value;
      if (arg === "--batch") batch = value;
      continue;
    }
    throw new ReportError("configuration");
  }
  if (!COHORT.test(cohort) || !file) throw new ReportError("configuration");
  if (preview && apply) throw new PilotImportError("preview_requires_dry_run");
  return { url: raw, target: { host, database }, cohort, file, apply, preview, batch };
}

export async function importEnrollments(
  pool: Pick<Pool, "connect" | "end">,
  rows: PilotImportRow[],
  apply: boolean,
  { preview = false, expectedDatabase }: { preview?: boolean; expectedDatabase?: string } = {},
): Promise<PilotImportResult> {
  if (preview && apply) throw new PilotImportError("preview_requires_dry_run");
  const client = await pool.connect();
  try {
    await client.query(apply ? "BEGIN ISOLATION LEVEL READ COMMITTED" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    if (expectedDatabase !== undefined) await assertReportDatabase(client, expectedDatabase);
    if (apply) {
      // A row lock cannot cover an owner who is not yet enrolled. Serialize
      // imports per cohort before reading either uniqueness key.
      const cohorts = [...new Set(rows.map(row => row.cohort))].sort();
      for (const cohort of cohorts) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`pilot-enrolment:${cohort}`]);
      }
    }
    const result = await importRows(client, rows, apply, preview);
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = configureImport(process.env, process.argv.slice(2));
    const text = await readFile(config.file, "utf8").catch(() => { throw new PilotImportError("file_unreadable"); });
    const { rows, lineNumbers } = parseCsv(text);
    const enrollments = parseEnrollmentRows(rows, { cohort: config.cohort, batch: config.batch ?? undefined, lineNumbers });
    const pool = new Pool({ connectionString: config.url, max: 1, connectionTimeoutMillis: 5000, query_timeout: 30_000 });
    try {
      const result = await importEnrollments(pool, enrollments, config.apply, {
        preview: config.preview, expectedDatabase: config.target.database,
      });
      if (config.preview) {
        let withdrawals = 0;
        const newEmailAssignments = { weekly_email: 0, control: 0 };
        for (const row of result.rows ?? []) {
          if (row.previousStatus === "active" && row.status === "withdrawn") withdrawals += 1;
          if ((row.previousEmailArm === null || row.previousEmailArm === "not_run")
            && (row.emailArm === "weekly_email" || row.emailArm === "control")) {
            newEmailAssignments[row.emailArm] += 1;
          }
        }
        console.log(JSON.stringify({
          mode: "dry_run", target: config.target, withdrawals, newEmailAssignments, ...result, cohort: config.cohort,
        }, null, 2));
      } else {
        console.log(`${config.apply ? "applied" : "dry run"} cohort=${config.cohort} created=${result.created} updated=${result.updated} unchanged=${result.unchanged}`);
        console.log(`target_host=${config.target.host} target_database=${config.target.database}`);
        if (!config.apply) console.log("no rows written; rerun with --apply");
      }
    } finally {
      await pool.end().catch(() => {});
    }
  } catch (error) {
    // Show only the importer's own diagnostic codes and physical CSV lines.
    console.error(`report:pilot-enroll failed: ${formatPilotImportError(error)}`);
    process.exitCode = 1;
  }
}
