import { link, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  PILOT_GATE_ELIGIBILITY_SQL, PILOT_GATE_LIMIT, PILOT_GATE_TARGET, PILOT_LATER_TASK_MIN_DAYS,
  PILOT_MAIL_SQL, PILOT_MATURITY_DAYS, PILOT_MATURITY_INTERVAL_SQL, PILOT_OWNER_SQL,
} from "./pilot-queries";
import { parseZonedTimestamp, pilotCutoffLabel, weekCloseCutoff, type ReportWeek } from "./week";

/**
 * A decision pack is the weekly artifact the G2 decision is read from. It is
 * deliberately a file on disk, not a console print: the meeting needs one
 * dated document per week whose numbers and reproduction command travel
 * together. Publication preserves the existing pack by default. An explicit
 * correction replaces it only after the new report is fully written.
 */
export type PackFailure = "directory_missing" | "exists" | "write_failed";

export class PackError extends Error {
  readonly category: PackFailure;
  constructor(category: PackFailure, options?: { cause?: unknown }) {
    super(category, options);
    this.name = "PackError";
    this.category = category;
  }
}

export function packRecoveryAdvice(error: PackError): string {
  if (error.category === "directory_missing") return "Choose an existing directory for --pack.";
  if (error.category === "exists") return "Open the existing pack or use another directory for the new copy.";

  const cause = error.cause as NodeJS.ErrnoException | undefined;
  if (cause?.code === "ENOSPC" || cause?.code === "EDQUOT") {
    return "Free space in the pack directory or choose a directory with available space.";
  }
  if (cause?.syscall === "link" && ["ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EPERM", "EMLINK"].includes(cause.code ?? "")) {
    return "Choose a writable directory on a local filesystem that supports hard links.";
  }
  if (cause?.code === "EACCES" || cause?.code === "EPERM" || cause?.code === "EROFS") {
    return "Check write access to the pack directory or choose another directory.";
  }
  return "Check that the pack directory is available and writable, then retry at the same cutoff.";
}

export interface PackMetadata {
  cohort: string;
  week: ReportWeek;
  asOf: Date | string;
  generatedAt: Date;
  acquisitionSha256?: string;
  target: { host: string; database: string; port: number };
}

const iso = (value: Date): string => value.toISOString();

function packCutoff(asOf: PackMetadata["asOf"]): string {
  const cutoff = parseZonedTimestamp(typeof asOf === "string" ? asOf : iso(asOf), 6);
  if (!cutoff) throw new PackError("write_failed");
  return cutoff;
}

export function packFileName(cohort: string, week: ReportWeek, asOf: PackMetadata["asOf"] = weekCloseCutoff(week.end)): string {
  const cutoff = packCutoff(asOf);
  const suffix = cutoff === weekCloseCutoff(week.end) ? "" : `-as-of-${cutoff.replaceAll(":", "-")}`;
  return `pilot-${cohort}-${week.label}${suffix}.md`;
}

function gateReplaySql(week: ReportWeek): string {
  const start = `'${iso(week.start)}'::timestamptz`;
  const end = `'${iso(week.end)}'::timestamptz`;
  return `WITH owner_outcomes AS (
${PILOT_OWNER_SQL}
), owner_activity AS (
   SELECT gate_rank,
          market = 'hk' AS is_hk,
          (${PILOT_GATE_ELIGIBILITY_SQL}) AS meets_gate_criteria,
          enrolled_at::timestamptz AS enrolled_at,
          first_completion_at::timestamptz AS first_delivery_at,
          second_completion_at::timestamptz AS repeat_at,
          known_owner_completion_count >= 2 AND second_completion_at IS NOT NULL AS has_repeat
     FROM owner_outcomes
), totals AS (
   SELECT count(*)::int AS enrolled_total,
          count(*) FILTER (WHERE gate_rank <= ${PILOT_GATE_LIMIT})::int AS selected,
          count(*) FILTER (WHERE gate_rank <= ${PILOT_GATE_LIMIT} AND has_repeat)::int AS numerator,
          jsonb_build_object(
            'notHk', count(*) FILTER (WHERE NOT is_hk),
            'assistedOrUnknown', count(*) FILTER (WHERE is_hk AND NOT meets_gate_criteria),
            'notMatured', count(*) FILTER (WHERE meets_gate_criteria AND gate_rank IS NULL),
            'outsideFirst100', count(*) FILTER (WHERE gate_rank > ${PILOT_GATE_LIMIT})
          ) AS exclusions,
          jsonb_build_object(
            'enrolled', count(*) FILTER (WHERE named_week @> enrolled_at),
            'firstOwnerDeliveries', count(*) FILTER (WHERE named_week @> first_delivery_at),
            'qualifyingRepeats', count(*) FILTER (WHERE has_repeat AND named_week @> repeat_at),
            'eligibleHkMatured', count(*) FILTER (
              WHERE gate_rank IS NOT NULL AND named_week @> (enrolled_at + ${PILOT_MATURITY_INTERVAL_SQL})
            )
          ) AS week_activity
     FROM owner_activity
    CROSS JOIN (SELECT tstzrange(${start}, ${end}, '[)') AS named_week) bounds
)
SELECT selected, numerator, numerator::double precision / nullif(selected, 0) AS rate,
       CASE
         WHEN selected < ${PILOT_GATE_LIMIT} THEN 'pending'
         WHEN numerator >= ${PILOT_GATE_TARGET} THEN 'met'
         ELSE 'missed'
       END AS decision,
       CASE WHEN $2::timestamptz >= ${start} THEN week_activity END AS week_activity,
       enrolled_total, exclusions
  FROM totals`;
}

export function renderPack(meta: PackMetadata, text: string): string {
  const cutoff = packCutoff(meta.asOf);
  const replay = `corepack pnpm report:pilot --week ${meta.week.label} --as-of ${cutoff} --cohort ${meta.cohort} --target-port ${meta.target.port}`;
  return [
    `# Pilot decision pack — ${meta.cohort} — ${meta.week.label}`,
    "",
    "| Field | Value |",
    "|---|---|",
    `| Cohort | \`${meta.cohort}\` |`,
    `| Week | \`${meta.week.label}\` — ${iso(meta.week.start)} inclusive to ${iso(meta.week.end)} exclusive (Asia/Hong_Kong) |`,
    `| As of | ${cutoff} |`,
    `| Cutoff status | ${pilotCutoffLabel(meta.week.end, cutoff)} |`,
    `| Generated | ${iso(meta.generatedAt)} |`,
    `| Target | database \`${meta.target.database}\` on host \`${meta.target.host}\`, port \`${meta.target.port}\` |`,
    "",
    `**G2 expansion threshold.** ${PILOT_GATE_TARGET} of the first ${PILOT_GATE_LIMIT} eligible Hong Kong owners must make two qualifying deliveries.`,
    `Eligible owners completed onboarding independently, had ownership verified by OAuth or staff assignment, and reached day ${PILOT_MATURITY_DAYS}.`,
    `Day ${PILOT_MATURITY_DAYS} begins ${PILOT_MATURITY_DAYS * 24} elapsed hours after enrolment.`,
    `The second delivery must be on a different task at least ${PILOT_LATER_TASK_MIN_DAYS * 24} hours after the first and before day ${PILOT_MATURITY_DAYS}.`,
    "Both deliveries must be counted within the enrolment window, with evidence of the owner role and exact version approval at delivery time.",
    "Withdrawn owners and owners with zero deliveries stay in the selected denominator.",
    "The selected denominator and the four main exclusion rows account for all enrolments through the cutoff.",
    "The three indented onboarding and ownership counts break down their parent row.",
    "The named-week activity section uses an inclusive start, an exclusive end, and the inclusive as-of cutoff. The gate and cohort totals accumulate through that cutoff.",
    "",
    "## Report",
    "",
    "```text",
    text.trimEnd(),
    "```",
    "",
    "## Rerun at the same cutoff",
    "",
    "This file preserves the original report. A rerun reads the current database in one `REPEATABLE READ READ ONLY` transaction.",
    "The cutoff limits dated activity. Enrolment status, opt-ins and matching tasks reflect the database at read time.",
    "Later changes to those fields or to source records can change the results at the same cutoff.",
    "Set `DATABASE_URL` in your environment for the host, database and port listed above, then use the block for your shell.",
    "If the URL omits a port, the command uses `PGPORT` when set and otherwise uses 5432. A port mismatch stops the replay before connecting.",
    "",
    ...(meta.acquisitionSha256 ? [`Set ACQUISITION_FILE to the original private aggregate file. Its SHA-256 is ${meta.acquisitionSha256}. Verify the digest before comparing a replay.`, ""] : []),
    "```bash",
    `DATABASE_URL="$DATABASE_URL" \\`,
    `VALUE_REPORT_HOST="${meta.target.host}" \\`,
    `VALUE_REPORT_DATABASE="${meta.target.database}" \\`,
    meta.acquisitionSha256 ? replay + ' --acquisition "${ACQUISITION_FILE:?Set ACQUISITION_FILE}"' : replay,
    "```",
    "",
    "```powershell",
    "& {",
    "  $reportHost = $env:VALUE_REPORT_HOST",
    "  $reportDatabase = $env:VALUE_REPORT_DATABASE",
    "  try {",
    `    $env:VALUE_REPORT_HOST = '${meta.target.host}'`,
    `    $env:VALUE_REPORT_DATABASE = '${meta.target.database}'`,
    `    ${replay}${meta.acquisitionSha256 ? ' --acquisition "$env:ACQUISITION_FILE"' : ""}`,
    "  } finally {",
    "    $env:VALUE_REPORT_HOST = $reportHost",
    "    $env:VALUE_REPORT_DATABASE = $reportDatabase",
    "  }",
    "}",
    "```",
    "",
    "## Source queries",
    "",
    `All queries bind \`$1\` to cohort \`${meta.cohort}\` and \`$2\` to the cutoff \`${cutoff}\` (inclusive).`,
    "The first two queries supply owner outcomes and the weekly mail figures. The final query returns one aggregate row with the G2 decision and named-week activity.",
    "",
    "### Owner outcomes and photo round trip",
    "",
    "```sql",
    PILOT_OWNER_SQL,
    "```",
    "",
    "### Weekly mail by original assignment",
    "",
    "```sql",
    PILOT_MAIL_SQL,
    "```",
    "",
    "### Verify the G2 decision",
    "",
    "Compare `selected` with the selected denominator and `numerator` with the two-qualifying-deliveries count in the saved report. The text report rounds `rate` to three decimal places.",
    "Add `selected` to the four counts in `exclusions` to reconcile `enrolled_total`. Those counts match Gate exclusions in the saved report.",
    "Compare `week_activity` with Activity during the named week. Its four counts cover the saved week through the cutoff. A cutoff before the week returns `null` for this field.",
    "",
    "```sql",
    gateReplaySql(meta.week),
    "```",
    "",
    "## What this pack does not claim",
    "",
    "- It does not measure opens, clicks or reads: the weekly email deliberately tracks none.",
    "- It does not attribute delivered work to the email; the arm split is an experiment dimension, not a causal claim.",
    "- Keep this dated report as the record of the original read. If an error requires a correction, save the corrected pack",
    "  alongside this one and record what changed.",
    "",
  ].join("\n");
}

export interface PackDeps {
  stat: typeof stat;
  writeFile: typeof writeFile;
  link?: typeof link;
}

export interface WritePackOptions {
  /** Overwrite an existing pack. Only a mistaken filename should need this. */
  force?: boolean;
  generatedAt?: Date;
}

/**
 * Writes a pack named for the cohort and week, with a cutoff suffix for snapshots.
 * A hard link publishes the completed file without replacing an existing pack.
 * An explicit correction uses a same-filesystem rename.
 */
export async function writePilotPack(
  directory: string,
  meta: PackMetadata,
  text: string,
  options: WritePackOptions = {},
  deps: PackDeps = { stat, writeFile },
): Promise<string> {
  const info = await deps.stat(directory).catch((cause: unknown) => {
    const code = (cause as NodeJS.ErrnoException | undefined)?.code;
    throw new PackError(code === "ENOENT" || code === "ENOTDIR" ? "directory_missing" : "write_failed", { cause });
  });
  if (!info.isDirectory()) throw new PackError("directory_missing");
  const path = join(directory, packFileName(meta.cohort, meta.week, meta.asOf));
  const body = renderPack({ ...meta, generatedAt: options.generatedAt ?? meta.generatedAt }, text);
  let temporaryDirectory: string | undefined;
  try {
    temporaryDirectory = await mkdtemp(join(directory, ".pilot-pack-"));
    const staged = join(temporaryDirectory, "pack.md");
    await deps.writeFile(staged, body, { encoding: "utf8", flag: "wx", flush: true });
    if (options.force) await rename(staged, path);
    else await (deps.link ?? link)(staged, path);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException | undefined)?.code;
    throw new PackError(code === "EEXIST" ? "exists" : "write_failed", { cause });
  } finally {
    if (temporaryDirectory) {
      // Cleanup must not mask the write error or turn a published pack into a failure.
      await rm(temporaryDirectory, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
  }
  return path;
}
