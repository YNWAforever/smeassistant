import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Pool, type PoolClient } from "pg";
import { assertDatabaseUrl, assertTarget } from "../neon/target";
import { ReportError } from "./value";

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
export interface PilotImportRow {
  cohort: string;
  ownerCode: string;
  ownerUserId: string;
  market: "hk" | "tw";
  enrolledAt: string;
  status: "active" | "withdrawn";
  acquisitionSource: string;
  onboardingHelp: string;
  ownershipClaim: string;
  contactChannel: string;
  experimentOrder: string;
  /** Phase 21: the weekly-email arm. Absent in the file means "not_run" (outside the experiment). */
  emailArm: string;
  importBatch: string | null;
}

export interface PilotImportResult {
  cohort: string;
  created: number;
  updated: number;
  unchanged: number;
}

const OWNER_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/;
const COHORT = /^[a-z0-9][a-z0-9-]{1,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const ACQUISITION = ["direct", "partner", "unknown"] as const;
const ONBOARDING = ["none", "operator", "unknown"] as const;
const CLAIM = ["oauth_verified", "staff_assigned", "contact_preference", "email_consent", "unknown"] as const;
const CHANNEL = ["whatsapp", "line", "phone", "email", "in_person", "unknown"] as const;
const ORDER = ["ordinary_first", "guided_first", "not_run", "unknown"] as const;
const STATUS = ["active", "withdrawn"] as const;
const ARM = ["weekly_email", "control", "not_run"] as const;

/** RFC 4180 subset: quoted commas, doubled quotes, CRLF; no embedded newlines. */
export function parseCsv(text: string): { headers: string[]; rows: PilotCsvRow[] } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(line => line.trim().length > 0);
  if (lines.length === 0) throw new Error("csv_empty");
  const parseLine = (line: string): string[] => {
    const cells: string[] = [];
    let current = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const character = line[i];
      if (quoted) {
        if (character === '"') {
          if (line[i + 1] === '"') {
            current += '"';
            i += 1;
          } else {
            quoted = false;
          }
        } else {
          current += character;
        }
      } else if (character === '"') {
        if (current.trim().length > 0) throw new Error("csv_quote");
        quoted = true;
      } else if (character === ",") {
        cells.push(current.trim());
        current = "";
      } else {
        current += character;
      }
    }
    if (quoted) throw new Error("csv_quote");
    cells.push(current.trim());
    return cells;
  };
  const headers = parseLine(lines[0]!).map(header => header.toLowerCase());
  const seen = new Set<string>();
  for (const header of headers) {
    if (!ALLOWED_HEADERS.has(header)) {
      if (FORBIDDEN_CONTACT_HEADERS.some(forbidden => header.includes(forbidden))) throw new Error("contact_detail_not_allowed");
      throw new Error("unknown_header");
    }
    if (seen.has(header)) throw new Error("duplicate_header");
    seen.add(header);
  }
  for (const required of PILOT_ENROLLMENT_HEADERS) {
    if (!seen.has(required)) throw new Error("missing_header");
  }
  const rows = lines.slice(1).map(line => {
    const cells = parseLine(line);
    if (cells.length !== headers.length) throw new Error("row_width");
    return Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ""]));
  });
  return { headers, rows };
}

export function parseEnrollmentRows(rows: PilotCsvRow[], input: { cohort: string; batch?: string }): PilotImportRow[] {
  if (!COHORT.test(input.cohort)) throw new Error("cohort");
  const ownerCodes = new Set<string>();
  const ownerUsers = new Set<string>();
  return rows.map((row, index) => {
    const fail = (reason: string): never => { throw new Error(`row ${index + 2}: ${reason}`); };
    if (row.cohort && row.cohort !== input.cohort) fail("cohort_mismatch");
    const ownerCode = row.owner_code ?? "";
    const ownerUserId = (row.owner_user_id ?? "").toLowerCase();
    const enrolledAt = row.enrolled_at ?? "";
    if (!OWNER_CODE.test(ownerCode)) fail("owner_code");
    if (!UUID.test(ownerUserId)) fail("owner_user_id");
    if (ownerCodes.has(ownerCode)) fail("duplicate_owner_code");
    if (ownerUsers.has(ownerUserId)) fail("duplicate_owner_user");
    ownerCodes.add(ownerCode);
    ownerUsers.add(ownerUserId);
    if (row.market !== "hk" && row.market !== "tw") fail("market");
    if (!ISO.test(enrolledAt) || Number.isNaN(Date.parse(enrolledAt))) fail("enrolled_at");
    const status = row.status || "active";
    if (!STATUS.includes(status as typeof STATUS[number])) fail("status");
    if (!ACQUISITION.includes((row.acquisition_source ?? "") as typeof ACQUISITION[number])) fail("acquisition_source");
    if (!ONBOARDING.includes((row.onboarding_help ?? "") as typeof ONBOARDING[number])) fail("onboarding_help");
    if (!CLAIM.includes((row.ownership_claim ?? "") as typeof CLAIM[number])) fail("ownership_claim");
    if (!CHANNEL.includes((row.contact_channel ?? "") as typeof CHANNEL[number])) fail("contact_channel");
    if (!ORDER.includes((row.experiment_order ?? "") as typeof ORDER[number])) fail("experiment_order");
    const emailArm = row.email_arm || "not_run";
    if (!ARM.includes(emailArm as typeof ARM[number])) fail("email_arm");
    return {
      cohort: input.cohort,
      ownerCode,
      ownerUserId,
      market: row.market as "hk" | "tw",
      enrolledAt: new Date(enrolledAt).toISOString(),
      status: status as "active" | "withdrawn",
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
  status: string;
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
    SELECT owner_code, market, enrolled_at::text AS enrolled_at, status,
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
async function importRows(client: PoolClient, rows: PilotImportRow[], apply: boolean): Promise<PilotImportResult> {
  const result: PilotImportResult = { cohort: rows[0]?.cohort ?? "", created: 0, updated: 0, unchanged: 0 };
  for (const row of rows) {
    const existing = await loadExisting(client, row, apply);
    if (existing) {
      if (existing.owner_code !== row.ownerCode) throw new Error(`owner_code_conflict:${row.ownerCode}`);
      if (existing.market !== row.market
        || iso(existing.enrolled_at) !== row.enrolledAt
        || existing.acquisition_source !== row.acquisitionSource
        || existing.experiment_order !== row.experimentOrder
        || existing.onboarding_help !== row.onboardingHelp
        || existing.ownership_claim !== row.ownershipClaim) {
        throw new Error(`gate_definition_frozen:${row.ownerCode}`);
      }
      if (existing.status === "withdrawn" && row.status === "active") throw new Error(`withdrawal_is_final:${row.ownerCode}`);
      // Phase 21: an arm may be assigned after enrolment (consenting owners are
      // randomised then), but once assigned it is frozen. Re-import can neither
      // move an owner between arms nor quietly clear one back to not_run. A row
      // that predates 0029 reads as not_run rather than as a frozen arm.
      const existingArm = existing.email_arm ?? "not_run";
      if (existingArm !== "not_run" && existingArm !== row.emailArm) {
        throw new Error(`email_arm_frozen:${row.ownerCode}`);
      }
      // An omitted batch is "keep the prior batch label", not "clear it", so a
      // plain reimport of the same file stays unchanged.
      const importBatch = row.importBatch ?? existing.import_batch;
      const changed = existing.status !== row.status
        || existing.contact_channel !== row.contactChannel
        || existingArm !== row.emailArm
        || existing.import_batch !== importBatch;
      if (!changed) {
        result.unchanged += 1;
        continue;
      }
      const withdrawing = existing.status === "active" && row.status === "withdrawn";
      if (!withdrawing && !await verifiedOwner(client, row.ownerUserId, row.market)) {
        throw new Error(`owner_not_verified:${row.ownerCode}`);
      }
      if (apply) {
        await client.query(`
          UPDATE public.owner_pilot_enrollments
             SET status = $3,
                 contact_channel = $4,
                 import_batch = $5,
                 email_arm = $6,
                 updated_at = now()
           WHERE cohort = $1 AND owner_user_id = $2`, [
          row.cohort, row.ownerUserId, row.status, row.contactChannel, importBatch, row.emailArm,
        ]);
      }
      result.updated += 1;
      continue;
    }

    if (await ownerCodeTakenBy(client, row)) throw new Error(`owner_code_conflict:${row.ownerCode}`);
    if (!await verifiedOwner(client, row.ownerUserId, row.market)) throw new Error(`owner_not_verified:${row.ownerCode}`);
    if (apply) {
      await client.query(`
        INSERT INTO public.owner_pilot_enrollments (
          cohort, owner_code, owner_user_id, market, enrolled_at, status,
          acquisition_source, onboarding_help, ownership_claim, contact_channel,
          experiment_order, email_arm, import_batch
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [
        row.cohort, row.ownerCode, row.ownerUserId, row.market, row.enrolledAt, row.status,
        row.acquisitionSource, row.onboardingHelp, row.ownershipClaim, row.contactChannel,
        row.experimentOrder, row.emailArm, row.importBatch,
      ]).catch((error: { code?: string }) => {
        if (error.code === "23505") throw new Error(`owner_code_conflict:${row.ownerCode}`);
        throw error;
      });
    }
    result.created += 1;
  }
  return result;
}

export interface PilotImportConfig {
  url: string;
  target: { host: string; database: string };
  cohort: string;
  file: string;
  apply: boolean;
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
  let batch: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--apply") { apply = true; continue; }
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
  return { url: raw, target: { host, database }, cohort, file, apply, batch };
}

export async function importEnrollments(
  pool: Pick<Pool, "connect" | "end">,
  rows: PilotImportRow[],
  apply: boolean,
): Promise<PilotImportResult> {
  const client = await pool.connect();
  try {
    await client.query(apply ? "BEGIN" : "BEGIN TRANSACTION READ ONLY");
    const result = await importRows(client, rows, apply);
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
    const { rows } = parseCsv(await readFile(config.file, "utf8"));
    const enrollments = parseEnrollmentRows(rows, { cohort: config.cohort, batch: config.batch ?? undefined });
    const pool = new Pool({ connectionString: config.url, max: 1, connectionTimeoutMillis: 5000, query_timeout: 30_000 });
    try {
      const result = await importEnrollments(pool, enrollments, config.apply);
      console.log(`${config.apply ? "applied" : "dry run"} cohort=${result.cohort} created=${result.created} updated=${result.updated} unchanged=${result.unchanged}`);
      if (!config.apply) console.log("no rows written; rerun with --apply");
    } finally {
      await pool.end().catch(() => {});
    }
  } catch (error) {
    // CSV/validation errors are fixed codes (optionally with the anonymous
    // owner_code). Driver errors are collapsed to import_failed so a URL,
    // credential or row value is never printed.
    const message = error instanceof Error ? error.message : "";
    const code = /^(row \d+: )?[a-z_]+(?:$|:)/.test(message) ? message.split(":")[0] : "import_failed";
    console.error(`report:pilot-enroll failed: ${code}`);
    process.exitCode = 1;
  }
}
