import { readFile } from "node:fs/promises";

import { PILOT_OWNER_CODE } from "../../scripts/report/pilot-enroll";

/**
 * Checks a filled local-practice worksheet against the facilitator guide.
 *
 * The guide is the source of truth for the row labels, so a record written
 * from an older template is reported as a shape mismatch instead of being
 * silently accepted. The checks only cover what can be read back from the
 * worksheet: vocabulary, the required outcomes and the pseudonymous fields.
 * They cannot judge whether the notes are accurate.
 */
const guidePath = new URL("../../docs/operations/pilot-observation-log.md", import.meta.url);

const HEADING = /^#{2,3} /m;
const OUTCOME = /^\d{1,3}:[0-5]\d$/;
const UNRESOLVED_OUTCOMES = new Set(["unfinished", "not reached", "not shown"]);
const OPPORTUNITIES = new Set(["available", "unavailable", "unknown"]);
const HELP_LEVELS = new Set(["none", "hint", "facilitator acted", "not shown"]);
const DELIVERY = /^(copy|saved file), v\d+$/i;
const REPEAT = /^(first time|seen again \(\d+\))$/;
// A local practice record uses its own `practice-01` style code; an enrolled
// session uses whatever `owner_code` the enrolment CSV accepted, so this check
// reuses the importer's rule instead of inventing a second one.
const PRACTICE_CODE = /^practice-\d{2,}$/;
const HANDOFF_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} HKT$/;
const COHORT_WEEK = /^(local practice|\d{4}-W(0[1-9]|[1-4]\d|5[0-3]))$/;
const HELP_FIELDS = ["Highest help during photo and caption", "Highest help during review reply"];
const PROBLEM_LIMIT = 20;
// Links, tokens and credential words must not reach a record that is quoted in
// the decision pack; the guide's rule 6 says so and this makes it checkable.
const SENSITIVE = /https?:\/\/|\b(?:password|passwd|secret|api[_ -]?key|cookie|bearer|magic[_ -]?link)\b/i;

export interface WorksheetTable {
  header: string[];
  rows: string[][];
}

export interface WorksheetShape {
  headerFields: string[];
  milestoneLabels: string[];
  conditionalLabels: string[];
  footerFields: string[];
  widths: { header: number; hesitation: number; milestones: number; conditional: number; footer: number };
}

export interface WorksheetProblem {
  section: string;
  field: string;
  message: string;
}

export interface WorksheetReport {
  status: "valid" | "incomplete" | "shape_mismatch";
  ownerCode: string | null;
  cohortWeek: string | null;
  handoffAt: string | null;
  milestones: { timed: number; unfinished: number; notReached: number; notShown: number; missing: number };
  conditionalControls: { available: number; unavailable: number; unknown: number; missing: number };
  problems: WorksheetProblem[];
}

const normalise = (text: string): string => text.replace(/\r\n/g, "\n");

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function sliceSection(text: string, heading: string): string | null {
  const found = new RegExp(`^#{2,3} ${escapeRegExp(heading)}[ \\t]*$`, "m").exec(text);
  if (!found) return null;
  const rest = text.slice(found.index + found[0].length);
  const next = HEADING.exec(rest);
  return (next ? rest.slice(0, next.index) : rest).trim();
}

export function readTables(section: string | null): WorksheetTable[] {
  if (!section) return [];
  const tables: WorksheetTable[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length >= 3) {
      const parsed = lines.map(line => line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim()));
      tables.push({ header: parsed[0]!, rows: parsed.slice(2) });
    }
    lines = [];
  };
  for (const line of section.split("\n")) {
    if (line.trimStart().startsWith("|")) lines.push(line);
    else flush();
  }
  flush();
  return tables;
}

function tableByHeader(tables: WorksheetTable[], firstHeader: string): WorksheetTable | null {
  return tables.find(table => table.header[0] === firstHeader) ?? null;
}

function labelsOf(table: WorksheetTable | null): string[] {
  return (table?.rows ?? []).map(row => (row[0] ?? "").trim());
}

function valueOf(table: WorksheetTable | null, label: string): string {
  return (table?.rows.find(row => (row[0] ?? "").trim() === label)?.[1] ?? "").trim();
}

function compareRows(
  section: string,
  expected: string[],
  width: number,
  actual: WorksheetTable | null,
  report: (field: string, message: string) => void,
): boolean {
  if (!actual) {
    report("table", `Missing the ${section} table.`);
    return true;
  }
  const labels = labelsOf(actual);
  let mismatch = false;
  for (const label of expected) {
    if (!labels.includes(label)) {
      mismatch = true;
      report(label, "This row is missing from the worksheet.");
    }
  }
  for (const label of labels) {
    if (!expected.includes(label)) {
      mismatch = true;
      report(label, "This row is not in the current facilitator guide.");
    }
  }
  for (const row of actual.rows) {
    if (row.length !== width) {
      mismatch = true;
      report((row[0] ?? "").trim() || "table", `This row has ${row.length} columns; the guide has ${width}.`);
    }
  }
  return mismatch;
}

export async function readWorksheetShape(): Promise<WorksheetShape> {
  const guide = normalise(await readFile(guidePath, "utf8"));
  const header = tableByHeader(readTables(sliceSection(guide, "Session header")), "Field");
  const hesitation = tableByHeader(readTables(sliceSection(guide, "Hesitation rows")), "#");
  const milestones = tableByHeader(readTables(sliceSection(guide, "Task milestones")), "Milestone");
  const conditional = tableByHeader(readTables(sliceSection(guide, "Conditional controls")), "Task and control");
  const footer = tableByHeader(readTables(sliceSection(guide, "Session footer")), "Field");
  if (!header || !hesitation || !milestones || !conditional || !footer) {
    throw new Error("The facilitator guide is missing a worksheet table.");
  }
  return {
    headerFields: labelsOf(header),
    milestoneLabels: labelsOf(milestones),
    conditionalLabels: labelsOf(conditional),
    footerFields: labelsOf(footer),
    widths: {
      header: header.header.length,
      hesitation: hesitation.header.length,
      milestones: milestones.header.length,
      conditional: conditional.header.length,
      footer: footer.header.length,
    },
  };
}

export interface WorksheetTables {
  header: WorksheetTable | null;
  hesitation: WorksheetTable | null;
  milestones: WorksheetTable | null;
  conditional: WorksheetTable | null;
  footer: WorksheetTable | null;
}

export function readWorksheetTables(worksheet: string): WorksheetTables {
  const text = normalise(worksheet);
  return {
    header: tableByHeader(readTables(sliceSection(text, "Session header")), "Field"),
    hesitation: tableByHeader(readTables(sliceSection(text, "Hesitation rows")), "#"),
    milestones: tableByHeader(readTables(sliceSection(text, "Task milestones")), "Milestone"),
    conditional: tableByHeader(readTables(sliceSection(text, "Conditional controls")), "Task and control"),
    footer: tableByHeader(readTables(sliceSection(text, "Session footer")), "Field"),
  };
}

/** The value cell for one row label, trimmed; empty when the row or table is absent. */
export function tableValue(table: WorksheetTable | null, label: string): string {
  return valueOf(table, label);
}

export function checkWorksheet(worksheet: string, shape: WorksheetShape): WorksheetReport {
  const text = normalise(worksheet);
  const problems: WorksheetProblem[] = [];
  let shapeMismatch = false;
  const record = (section: string, field: string, message: string) => problems.push({ section, field, message });
  const shapeProblem = (section: string, field: string, message: string) => {
    shapeMismatch = true;
    record(section, field, message);
  };

  const { header: headerTable, hesitation: hesitationTable, milestones: milestoneTable, conditional: conditionalTable, footer: footerTable } = readWorksheetTables(text);

  compareRows("Session header", shape.headerFields, shape.widths.header, headerTable, (field, message) => shapeProblem("Session header", field, message));
  // The guide asks for one row per hesitation, so a session may need more rows
  // than the template's two. The numbering has to stay consecutive and each row
  // keeps the guide's width; the count is not part of the shape.
  const hesitationRows = hesitationTable?.rows ?? [];
  if (!hesitationTable) {
    shapeProblem("Hesitation rows", "table", "Missing the Hesitation rows table.");
  } else {
    if (!hesitationRows.length) shapeProblem("Hesitation rows", "1", "The table needs at least one numbered row.");
    hesitationRows.forEach((row, index) => {
      const expected = String(index + 1);
      if ((row[0] ?? "").trim() !== expected) {
        shapeProblem("Hesitation rows", (row[0] ?? "").trim() || "table", `Expected row ${expected} here; rows are numbered in order from 1.`);
      }
      if (row.length !== shape.widths.hesitation) {
        shapeProblem("Hesitation rows", expected, `This row has ${row.length} columns; the guide has ${shape.widths.hesitation}.`);
      }
    });
  }
  compareRows("Task milestones", shape.milestoneLabels, shape.widths.milestones, milestoneTable, (field, message) => shapeProblem("Task milestones", field, message));
  compareRows("Conditional controls", shape.conditionalLabels, shape.widths.conditional, conditionalTable, (field, message) => shapeProblem("Conditional controls", field, message));
  compareRows("Session footer", shape.footerFields, shape.widths.footer, footerTable, (field, message) => shapeProblem("Session footer", field, message));

  for (const field of shape.headerFields) {
    if (field === "Consent to observe") continue;
    if (!valueOf(headerTable, field)) record("Session header", field, "Record a value for this field.");
  }
  const cohortWeek = valueOf(headerTable, "Cohort week");
  const cohortWeekValid = COHORT_WEEK.test(cohortWeek);
  const localPractice = cohortWeek === "local practice";
  if (cohortWeek && !cohortWeekValid) {
    record("Session header", "Cohort week", "Use `local practice` or the enrolment week as `YYYY-Www`.");
  }
  const ownerCode = valueOf(headerTable, "Owner code");
  // An unreadable cohort week cannot say which code shape is expected, so
  // either accepted shape is allowed rather than reporting two problems.
  const ownerCodeValid = ownerCode !== "" && (
    localPractice ? PRACTICE_CODE.test(ownerCode)
      : cohortWeekValid ? PILOT_OWNER_CODE.test(ownerCode)
        : PRACTICE_CODE.test(ownerCode) || PILOT_OWNER_CODE.test(ownerCode));
  if (ownerCode && !ownerCodeValid) {
    record("Session header", "Owner code", localPractice
      ? "Use a practice code such as `practice-01` for a local session."
      : "Use the enrolment CSV’s owner_code: 2–32 letters, digits, `_` or `-`, starting with a letter or digit.");
  }
  const consent = valueOf(headerTable, "Consent to observe");
  if (consent !== "yes") record("Session header", "Consent to observe", "Record `yes` only after the owner consents, or stop the session.");
  const handoff = valueOf(headerTable, "Date and handoff time");
  if (handoff && !HANDOFF_TIME.test(handoff)) {
    record("Session header", "Date and handoff time", "Use `YYYY-MM-DD HH:mm HKT`, for example `2026-11-25 09:30 HKT`.");
  }

  const milestones = { timed: 0, unfinished: 0, notReached: 0, notShown: 0, missing: 0 };
  for (const label of shape.milestoneLabels) {
    const row = milestoneTable?.rows.find(entry => (entry[0] ?? "").trim() === label);
    const outcome = (row?.[1] ?? "").trim();
    const delivery = (row?.[2] ?? "").trim();
    const delivered = label.endsWith("delivered");
    if (!outcome) {
      milestones.missing += 1;
      record("Task milestones", label, "Record a time, `unfinished`, `not reached` or `not shown`.");
      continue;
    }
    if (OUTCOME.test(outcome)) {
      milestones.timed += 1;
      if (delivered && !DELIVERY.test(delivery)) {
        record("Task milestones", label, "Record the owner’s method and version, such as `copy, v2` or `saved file, v3`.");
      }
      continue;
    }
    if (UNRESOLVED_OUTCOMES.has(outcome)) {
      if (outcome === "unfinished") milestones.unfinished += 1;
      if (outcome === "not reached") milestones.notReached += 1;
      if (outcome === "not shown") milestones.notShown += 1;
      if (delivery && delivery !== "—") {
        record("Task milestones", label, "Clear the delivery column: this step was not delivered.");
      }
      continue;
    }
    milestones.missing += 1;
    record("Task milestones", label, "`" + outcome + "` is not one of the recorded outcomes.");
  }

  const conditionalControls = { available: 0, unavailable: 0, unknown: 0, missing: 0 };
  for (const label of shape.conditionalLabels) {
    const row = conditionalTable?.rows.find(entry => (entry[0] ?? "").trim() === label);
    const opportunity = (row?.[1] ?? "").trim();
    const firstSeen = (row?.[2] ?? "").trim();
    if (!opportunity) {
      conditionalControls.missing += 1;
      record("Conditional controls", label, "Record whether the control appeared as `available`, `unavailable` or `unknown`.");
      continue;
    }
    if (!OPPORTUNITIES.has(opportunity)) {
      conditionalControls.missing += 1;
      record("Conditional controls", label, "`" + opportunity + "` is not one of the recorded opportunities.");
      continue;
    }
    conditionalControls[opportunity as "available" | "unavailable" | "unknown"] += 1;
    if (firstSeen && !OUTCOME.test(firstSeen)) {
      record("Conditional controls", label, "Record the first time you saw the control as `mm:ss`, or leave it blank.");
    }
  }

  for (const field of shape.footerFields) {
    if (!valueOf(footerTable, field)) record("Session footer", field, "Record a value; use `not asked` or `none` where the guide allows it.");
  }
  for (const field of HELP_FIELDS) {
    const value = valueOf(footerTable, field);
    if (value && !HELP_LEVELS.has(value)) {
      record("Session footer", field, "Use `none`, `hint`, `facilitator acted` or `not shown`.");
    }
  }

  const filledHesitation = (hesitationTable?.rows ?? []).filter(row =>
    [1, 2, 3, 4].some(index => (row[index] ?? "").trim()));
  if (!filledHesitation.length) {
    record("Hesitation rows", "1", "Record each hesitation or moment of help, or one row saying no hesitation occurred.");
  }
  for (const row of filledHesitation) {
    const field = `Row ${(row[0] ?? "").trim() || "?"}`;
    if (!OUTCOME.test((row[1] ?? "").trim())) record("Hesitation rows", field, "Record the elapsed time as `mm:ss` from handoff.");
    if (!(row[2] ?? "").trim()) record("Hesitation rows", field, "Name the screen or control.");
    if (!(row[3] ?? "").trim()) record("Hesitation rows", field, "Record what the owner did, separate from any interpretation.");
    if (!REPEAT.test((row[6] ?? "").trim())) record("Hesitation rows", field, "Mark `first time` or `seen again (n)`.");
  }

  // Rule 6: the record holds notes, not links or credentials. Flagging them
  // here keeps a magic link or a pasted token out of the set that later gets
  // copied into the decision pack. Only value columns are scanned, so the
  // guide's own prompt text can never trip the check.
  const scanValues = (section: string, rows: string[][] | undefined, columns: number[]) => {
    for (const row of rows ?? []) {
      const label = (row[0] ?? "").trim() || "table";
      if (columns.some(index => SENSITIVE.test(row[index] ?? ""))) {
        record(section, label, "Remove links and credentials from the record; keep them in private storage.");
      }
    }
  };
  scanValues("Session header", headerTable?.rows, [1]);
  scanValues("Hesitation rows", hesitationTable?.rows, [1, 2, 3, 4, 5, 6, 7]);
  scanValues("Task milestones", milestoneTable?.rows, [1, 2]);
  scanValues("Conditional controls", conditionalTable?.rows, [1, 2, 3]);
  scanValues("Session footer", footerTable?.rows, [1]);

  return {
    status: shapeMismatch ? "shape_mismatch" : problems.length ? "incomplete" : "valid",
    ownerCode: ownerCodeValid ? ownerCode : null,
    cohortWeek: COHORT_WEEK.test(cohortWeek) ? cohortWeek : null,
    handoffAt: HANDOFF_TIME.test(handoff) ? handoff : null,
    milestones,
    conditionalControls,
    problems,
  };
}

export async function checkWorksheetFile(path: string): Promise<WorksheetReport> {
  const [shape, worksheet] = await Promise.all([
    readWorksheetShape(),
    readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        throw new Error("Could not read the worksheet file. Check the path and that the record was saved.");
      }
      if (error.code === "EISDIR") {
        throw new Error("That path is a folder. Give the saved worksheet file, then run the tally on the folder.");
      }
      if (error.code === "EACCES" || error.code === "EPERM") {
        throw new Error("Could not read the worksheet file. Check access to that folder.");
      }
      throw error;
    }),
  ]);
  return checkWorksheet(worksheet, shape);
}

export function formatWorksheetReport(report: WorksheetReport, path: string): string {
  const { milestones, conditionalControls } = report;
  const lines = [
    `Worksheet check: ${path}`,
    `Owner code: ${report.ownerCode ?? "(missing or invalid)"}`,
    `Milestones: ${milestones.timed} timed, ${milestones.unfinished} unfinished, ${milestones.notReached} not reached, ${milestones.notShown} not shown` +
      (milestones.missing ? `, ${milestones.missing} unanswered` : ""),
    `Conditional controls: ${conditionalControls.available} available, ${conditionalControls.unavailable} unavailable, ${conditionalControls.unknown} unknown` +
      (conditionalControls.missing ? `, ${conditionalControls.missing} unanswered` : ""),
  ];
  if (report.status === "valid") {
    lines.push("Result: complete. Keep the record private. When the set is ready, run pilot:local --worksheet-tally on its folder.");
  } else {
    lines.push(`Result: ${report.status === "shape_mismatch" ? "written from a different guide version" : "not complete yet"}. ${report.problems.length} item${report.problems.length === 1 ? "" : "s"} to fix:`);
    const shown = report.problems.slice(0, PROBLEM_LIMIT);
    for (const problem of shown) lines.push(`  - ${problem.section} · ${problem.field}: ${problem.message}`);
    if (report.problems.length > shown.length) {
      lines.push(`  - … and ${report.problems.length - shown.length} more. Fix these, then run the check again. Use --json for the full list.`);
    }
  }
  return lines.join("\n");
}
