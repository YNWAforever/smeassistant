import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  checkWorksheet,
  readWorksheetShape,
  readWorksheetTables,
  tableValue,
  type WorksheetShape,
} from "./practice-worksheet";

/**
 * Counts a folder of local-practice records for the ten-session tally.
 *
 * Only the deterministic columns are computed: the guide says a milestone is
 * `available` when it has a time or `unfinished`, and `unavailable` when it is
 * `not reached` or `not shown`. Whether a pattern actually appeared is a
 * reading of the notes, so that column and the decision stay manual. Records
 * that fail the worksheet check are excluded and named instead of being
 * silently averaged into a set.
 */
const TIMED = /^\d{1,3}:[0-5]\d$/;
const REPEAT = /^(first time|seen again \((\d+)\))$/;

export interface TallyRow {
  label: string;
  reviewed: number;
  available: number;
  unavailable: number;
  unknown: number;
}

export interface TallySet {
  cohortWeek: string;
  owners: string[];
  milestones: TallyRow[];
  conditionalControls: TallyRow[];
  hesitation: { records: number; rows: number; firstTime: number; seenAgain: number; furtherOccurrences: number };
}

export interface TallyReport {
  status: "ready" | "incomplete" | "empty";
  directory: string;
  reviewed: number;
  sets: TallySet[];
  excluded: { path: string; status: string; problems: number }[];
}

function emptyRows(labels: string[]): TallyRow[] {
  return labels.map(label => ({ label, reviewed: 0, available: 0, unavailable: 0, unknown: 0 }));
}

export function tallyWorksheets(
  records: { path: string; worksheet: string }[],
  shape: WorksheetShape,
  directory: string,
): TallyReport {
  const sets = new Map<string, TallySet>();
  const excluded: TallyReport["excluded"] = [];
  const seenSessions = new Map<string, string>();

  for (const record of records) {
    const report = checkWorksheet(record.worksheet, shape);
    if (report.status !== "valid" || !report.cohortWeek) {
      excluded.push({ path: record.path, status: report.status, problems: report.problems.length });
      continue;
    }
    // One worksheet per session, identified by owner code and handoff time. A
    // copied record would otherwise count the same session twice in Reviewed.
    const sessionKey = `${report.cohortWeek}|${report.ownerCode ?? ""}|${report.handoffAt ?? ""}`;
    if (seenSessions.has(sessionKey)) {
      excluded.push({ path: record.path, status: "duplicate", problems: 0 });
      continue;
    }
    seenSessions.set(sessionKey, record.path);
    const tables = readWorksheetTables(record.worksheet);
    const set = sets.get(report.cohortWeek) ?? {
      cohortWeek: report.cohortWeek,
      owners: [],
      milestones: emptyRows(shape.milestoneLabels),
      conditionalControls: emptyRows(shape.conditionalLabels),
      hesitation: { records: 0, rows: 0, firstTime: 0, seenAgain: 0, furtherOccurrences: 0 },
    };
    sets.set(report.cohortWeek, set);
    set.owners.push(report.ownerCode ?? "(unknown owner)");

    for (const row of set.milestones) {
      const outcome = tableValue(tables.milestones, row.label);
      row.reviewed += 1;
      if (TIMED.test(outcome) || outcome === "unfinished") row.available += 1;
      else row.unavailable += 1;
    }

    for (const row of set.conditionalControls) {
      const opportunity = tableValue(tables.conditional, row.label) as "available" | "unavailable" | "unknown";
      row.reviewed += 1;
      if (opportunity === "available" || opportunity === "unavailable" || opportunity === "unknown") row[opportunity] += 1;
    }

    const rows = (tables.hesitation?.rows ?? []).filter(row => [1, 2, 3, 4].some(index => (row[index] ?? "").trim()));
    if (rows.length) set.hesitation.records += 1;
    for (const row of rows) {
      set.hesitation.rows += 1;
      const repeat = REPEAT.exec((row[6] ?? "").trim());
      if (repeat?.[1] === "first time") set.hesitation.firstTime += 1;
      // A row is one recorded occurrence, so the count stays in rows. The
      // number inside "seen again (n)" is detail about that session and is
      // reported separately instead of being added to the row count.
      if (repeat?.[2]) {
        set.hesitation.seenAgain += 1;
        set.hesitation.furtherOccurrences += Number(repeat[2]);
      }
    }
  }

  const ordered = [...sets.values()].sort((a, b) => a.cohortWeek.localeCompare(b.cohortWeek));
  return {
    // A folder of records that all failed the check is incomplete, not empty:
    // the failures have to stay visible instead of reading as "nothing here".
    status: excluded.length ? "incomplete" : ordered.length ? "ready" : "empty",
    directory,
    reviewed: ordered.reduce((total, set) => total + set.owners.length, 0),
    sets: ordered,
    excluded,
  };
}

export async function tallyWorksheetDirectory(directory: string): Promise<TallyReport> {
  const [shape, entries] = await Promise.all([
    readWorksheetShape(),
    readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        throw new Error("Could not read the worksheet folder. Check the path and that it exists.");
      }
      if (error.code === "EACCES" || error.code === "EPERM") {
        throw new Error("Could not read the worksheet folder. Check access to that folder.");
      }
      throw error;
    }),
  ]);
  const names = entries.filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
    .map(entry => entry.name)
    .sort();
  const records = await Promise.all(names.map(async name => ({
    path: join(directory, name),
    worksheet: await readFile(join(directory, name), "utf8"),
  })));
  return tallyWorksheets(records, shape, directory);
}

function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const wide = (code >= 0x1100 && code <= 0x115f)
      || (code >= 0x2e80 && code <= 0xa4cf)
      || (code >= 0xac00 && code <= 0xd7a3)
      || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xfe30 && code <= 0xfe6f)
      || (code >= 0xff00 && code <= 0xff60)
      || (code >= 0xffe0 && code <= 0xffe6);
    width += wide ? 2 : 1;
  }
  return width;
}

/** Pads by terminal width so mixed Chinese and English labels line up. */
function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - displayWidth(text)));
}

function columns(label: string, values: (number | string)[], width: number): string {
  return `${pad(label, width)}  ${values.map(value => String(value).padStart(4)).join("  ")}`;
}

function formatSet(set: TallySet): string[] {
  const labels = [...set.milestones, ...set.conditionalControls].map(row => row.label);
  const width = Math.max(24, ...labels.map(displayWidth));
  const lines = [
    `Set: ${set.cohortWeek} (${set.owners.length} record${set.owners.length === 1 ? "" : "s"}; the guide counts ten per set)`,
    `  Owner codes: ${set.owners.join(", ")}`,
    `  ${columns("Step or control", ["Rev", "Avail", "Unav", "Unk"], width)}`,
  ];
  for (const row of set.milestones) lines.push(`  ${columns(row.label, [row.reviewed, row.available, row.unavailable, row.unknown], width)}`);
  lines.push("  Conditional controls");
  for (const row of set.conditionalControls) lines.push(`  ${columns(row.label, [row.reviewed, row.available, row.unavailable, row.unknown], width)}`);
  lines.push(`  Hesitation rows: ${set.hesitation.rows} across ${set.hesitation.records} record${set.hesitation.records === 1 ? "" : "s"} (${set.hesitation.firstTime} first time, ${set.hesitation.seenAgain} seen again${set.hesitation.furtherOccurrences ? `, ${set.hesitation.furtherOccurrences} repeats inside those sessions` : ""})`);
  return lines;
}

export function formatTallyReport(report: TallyReport): string {
  const lines = [`Worksheet tally: ${report.directory}`];
  if (report.status === "empty") {
    lines.push("No worksheet records found. Save each session’s record in this folder and run the check again.");
    return lines.join("\n");
  }
  if (report.sets.length) {
    lines.push("Review each set separately. Local practice and each enrolment week are different sets.");
    for (const set of report.sets) {
      lines.push("", ...formatSet(set));
    }
  } else {
    lines.push("No record passed the check, so there is nothing to count yet.");
  }
  const unknownConditional = report.sets.reduce((total, set) =>
    total + set.conditionalControls.reduce((sum, row) => sum + row.unknown, 0), 0);
  lines.push("", `Reviewed records: ${report.reviewed}. Conditional controls with unclear opportunity: ${unknownConditional}.`);
  lines.push("Milestone `unknown` and “Showed the pattern” stay review-time judgements; the recorded outcomes already separate available from unavailable.");
  if (report.excluded.length) {
    const failedCheck = report.excluded.every(record => record.status !== "duplicate");
    lines.push("", `Not counted (${report.excluded.length} record${report.excluded.length === 1 ? "" : "s"}${failedCheck ? " failed the check" : ""}):`);
    for (const record of report.excluded) {
      const reason = record.status === "duplicate"
        ? "duplicate of another record with the same owner code and handoff time"
        : `${record.status === "shape_mismatch" ? "different guide version" : "not complete"}, ${record.problems} item${record.problems === 1 ? "" : "s"} to fix`;
      lines.push(`  - ${record.path}: ${reason}`);
    }
    lines.push("Fix and re-check those records before treating the set as complete.");
  }
  return lines.join("\n");
}
