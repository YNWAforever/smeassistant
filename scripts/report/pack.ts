import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ReportWeek } from "./week";

/**
 * A decision pack is the weekly artifact the G2 decision is read from. It is
 * deliberately a file on disk, not a console print: the meeting needs one
 * dated document per week whose numbers and reproduction command travel
 * together. The pack is never rewritten, because a decision pack that changes
 * afterwards cannot be evidence of a decision.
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

export interface PackMetadata {
  cohort: string;
  week: ReportWeek;
  asOf: Date;
  generatedAt: Date;
  target: { host: string; database: string };
}

export function packFileName(cohort: string, week: ReportWeek): string {
  return `pilot-${cohort}-${week.label}.md`;
}

const iso = (value: Date): string => value.toISOString();

export function renderPack(meta: PackMetadata, text: string): string {
  return [
    `# Pilot decision pack — ${meta.cohort} — ${meta.week.label}`,
    "",
    "| Field | Value |",
    "|---|---|",
    `| Cohort | \`${meta.cohort}\` |`,
    `| Week | \`${meta.week.label}\` — ${iso(meta.week.start)} inclusive to ${iso(meta.week.end)} exclusive (Asia/Hong_Kong) |`,
    `| As of | ${iso(meta.asOf)} |`,
    `| Generated | ${iso(meta.generatedAt)} |`,
    `| Target | database \`${meta.target.database}\` on host \`${meta.target.host}\` |`,
    "",
    "**Decision gate.** 40 of the first 100 matured, independently onboarded Hong Kong owners must deliver a different",
    "task at least 168 hours after their first, before day 30. The denominator is frozen at the first 100 matured owners;",
    "exclusions stay recorded in the report rather than removed from it.",
    "",
    "## Report",
    "",
    "```text",
    text.trimEnd(),
    "```",
    "",
    "## Reproduce",
    "",
    "The report runs in a `READ ONLY` transaction. The connection string is supplied by the operator's environment and is",
    "never written here; host and database are named so the artifact cannot be mistaken for another target.",
    "",
    "```bash",
    `DATABASE_URL="$DATABASE_URL" \\`,
    `VALUE_REPORT_HOST="${meta.target.host}" \\`,
    `VALUE_REPORT_DATABASE="${meta.target.database}" \\`,
    `PILOT_COHORT="${meta.cohort}" \\`,
    `corepack pnpm report:pilot --week ${meta.week.label} --as-of ${iso(meta.asOf)}`,
    "```",
    "",
    "## What this pack does not claim",
    "",
    "- It does not measure opens, clicks or reads: the weekly email deliberately tracks none.",
    "- It does not attribute delivered work to the email; the arm split is an experiment dimension, not a causal claim.",
    "- It does not change the gate. If a number disagrees with the gate query, the query wins and this file is superseded,",
    "  not edited.",
    "",
  ].join("\n");
}

export interface PackDeps {
  stat: typeof stat;
  writeFile: typeof writeFile;
}

export interface WritePackOptions {
  /** Overwrite an existing pack. Only a mistaken filename should need this. */
  force?: boolean;
  generatedAt?: Date;
}

/**
 * Writes `<directory>/pilot-<cohort>-<week>.md` and returns its path. The file
 * is opened with `wx`, so an existing pack is refused rather than replaced
 * unless the operator explicitly forces it.
 */
export async function writePilotPack(
  directory: string,
  meta: PackMetadata,
  text: string,
  options: WritePackOptions = {},
  deps: PackDeps = { stat, writeFile },
): Promise<string> {
  const info = await deps.stat(directory).catch(() => null);
  if (!info?.isDirectory()) throw new PackError("directory_missing");
  const path = join(directory, packFileName(meta.cohort, meta.week));
  const body = renderPack({ ...meta, generatedAt: options.generatedAt ?? meta.generatedAt }, text);
  try {
    await deps.writeFile(path, body, { encoding: "utf8", flag: options.force ? "w" : "wx" });
  } catch (cause) {
    const code = (cause as { code?: string }).code;
    throw new PackError(code === "EEXIST" ? "exists" : "write_failed", { cause });
  }
  return path;
}
