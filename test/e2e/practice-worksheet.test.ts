import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writeObservationTemplate } from "./practice-observation";
import { PILOT_OWNER_CODE } from "../../scripts/report/pilot-enroll";
import { formatHkt, formatHktClock, sessionReadyLine, sessionWindowLine } from "./practice-time";
import { checkWorksheet, checkWorksheetFile, formatWorksheetReport, readWorksheetShape, type WorksheetShape } from "./practice-worksheet";
import { formatTallyReport, tallyWorksheetDirectory } from "./practice-tally";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const launcher = fileURLToPath(new URL("./pilot-session.ts", import.meta.url));
let folder: string;
let shape: WorksheetShape;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "kinnso-worksheet-check-"));
  shape = await readWorksheetShape();
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const worksheetPath = () => join(folder, "practice.md");

function setRow(text: string, label: string, ...cells: string[]): string {
  return text.split("\n").map(line => {
    if (!line.startsWith(`| ${label} |`)) return line;
    const parts = line.split("|");
    return parts.map((part, index) => index >= 2 && index <= 1 + cells.length ? ` ${cells[index - 2]} ` : part).join("|");
  }).join("\n");
}

function completed(base: string, { owner = "practice-01", cohort = "local practice" } = {}): string {
  let text = base;
  for (const [label, value] of Object.entries({
    "Owner code": owner,
    "Market / locale": "HK · zh-HK",
    "Industry": "餐飲",
    "Device": "operator laptop, 375 px",
    "Date and handoff time": "2026-11-25 20:45 HKT",
    "Operator": "WL",
    "Consent to observe": "yes",
    "Cohort week": cohort,
  })) text = setRow(text, label, value);

  shape.milestoneLabels.forEach((label, index) => {
    if (label.endsWith("delivered")) {
      text = setRow(text, label, `${String(10 + index).padStart(2, "0")}:05`, "copy, v2");
      return;
    }
    const outcome = index < 8 ? `${String(index + 1).padStart(2, "0")}:20` : index === 8 ? "unfinished" : "not shown";
    text = setRow(text, label, outcome);
  });

  shape.conditionalLabels.forEach((label, index) => {
    const opportunity = index === 0 ? "available" : index === 1 ? "unavailable" : "unknown";
    text = setRow(text, label, opportunity, index === 0 ? "04:10" : "");
  });

  for (const field of shape.footerFields) {
    const value = field.startsWith("Highest help") ? "hint"
      : field === "First successful approved delivery by the owner" ? "caption, copy, v2, 09:40"
        : field === "Session ended" ? "18:20, finished both tasks"
          : "none";
    text = setRow(text, field, value);
  }

  return setRow(text, "1", "06:30", "Assets", "Opened Add photo", "hint", "Wanted the caption link", "first time", "「喺邊度？」");
}

async function prepared(): Promise<string> {
  await writeObservationTemplate(worksheetPath());
  const text = completed(await readFile(worksheetPath(), "utf8"));
  await writeFile(worksheetPath(), text, "utf8");
  return text;
}

async function writeRecord(name: string, owner: string, tweak: (text: string) => string = text => text, cohort?: string): Promise<string> {
  const path = join(folder, name);
  await writeObservationTemplate(path);
  const text = tweak(completed(await readFile(path, "utf8"), { owner, ...(cohort ? { cohort } : {}) }));
  await writeFile(path, text, "utf8");
  return path;
}

function runLauncher(...args: string[]) {
  return spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), launcher, ...args], {
    cwd: repoRoot, encoding: "utf8", timeout: 60_000, windowsHide: true,
    env: { ...process.env, TSX_TSCONFIG_PATH: join(repoRoot, "tsconfig.json") },
  });
}

it("reads the current guide's rows as the record shape", () => {
  expect(shape.headerFields).toHaveLength(8);
  expect(shape.conditionalLabels).toHaveLength(3);
  expect(shape.footerFields).toHaveLength(15);
  expect(shape.milestoneLabels).toHaveLength(15);
  expect(shape.milestoneLabels).toContain("Photo uploaded");
  expect(shape.milestoneLabels.filter(label => label.endsWith("delivered"))).toHaveLength(2);
});

it("accepts a completed local record and summarises it", async () => {
  await prepared();
  const report = await checkWorksheetFile(worksheetPath());
  expect(report).toMatchObject({
    status: "valid", ownerCode: "practice-01", cohortWeek: "local practice",
    handoffAt: "2026-11-25 20:45 HKT", problems: [],
    conditionalControls: { available: 1, unavailable: 1, unknown: 1, missing: 0 },
  });
  const { milestones } = report;
  expect(milestones.timed).toBe(10);
  expect(milestones.unfinished).toBe(1);
  expect(milestones.notShown).toBe(4);
  expect(milestones.missing).toBe(0);
  expect(milestones.timed + milestones.unfinished + milestones.notReached + milestones.notShown)
    .toBe(shape.milestoneLabels.length);

  const summary = formatWorksheetReport(report, worksheetPath());
  expect(summary).toContain("Result: complete");
  expect(summary).toContain("run pilot:local --worksheet-tally on its folder");
  expect(summary).toContain("1 available, 1 unavailable, 1 unknown");
  expect(summary).toContain("10 timed, 1 unfinished");
});

it("reports an untouched template as incomplete", async () => {
  await writeObservationTemplate(worksheetPath());
  const report = await checkWorksheetFile(worksheetPath());
  expect(report.status).toBe("incomplete");
  expect(report.ownerCode).toBeNull();
  expect(report.milestones.missing).toBe(15);
  expect(report.conditionalControls.missing).toBe(3);
  expect(report.problems.map(problem => problem.field)).toEqual(expect.arrayContaining([
    "Owner code", "Consent to observe", "Photo uploaded", "Session ended", "1",
  ]));
  expect(formatWorksheetReport(report, worksheetPath())).toContain("Result: not complete yet");
  const summary = formatWorksheetReport(report, worksheetPath());
  expect(summary).toMatch(/and \d+ more\. Fix these, then run the check again\./);
  expect(summary.split("\n").filter(line => line.startsWith("  - ")).length).toBeLessThanOrEqual(21);
});

it.each([
  ["Consent to observe", "no", "Consent to observe"],
  ["Owner code", "shop-1", "Owner code"],
  ["Date and handoff time", "25 Nov 8pm", "Date and handoff time"],
  ["Cohort week", "week 48", "Cohort week"],
])("rejects the %s value %j", async (label, value, field) => {
  const text = await prepared();
  const report = checkWorksheet(setRow(text, label, value), shape);
  expect(report.status).toBe("incomplete");
  expect(report.problems).toContainEqual(expect.objectContaining({ section: "Session header", field }));
});

it("rejects outcomes, delivery details and opportunities outside the recorded vocabulary", async () => {
  let text = await prepared();
  const [first, , third] = shape.milestoneLabels as [string, string, string];
  text = setRow(text, first, "later");
  text = setRow(text, "Approved caption delivered", "12:00", "copied it");
  text = setRow(text, third, "unfinished", "copy, v2");
  text = setRow(text, shape.conditionalLabels[2]!, "maybe");
  const report = checkWorksheet(text, shape);

  expect(report.status).toBe("incomplete");
  expect(report.milestones.missing).toBe(1);
  expect(report.milestones.unfinished).toBe(2);
  expect(report.conditionalControls.missing).toBe(1);
  expect(report.problems).toEqual(expect.arrayContaining([
    expect.objectContaining({ section: "Task milestones", field: first, message: expect.stringContaining("`later`") }),
    expect.objectContaining({ section: "Task milestones", field: "Approved caption delivered", message: expect.stringContaining("`copy, v2`") }),
    expect.objectContaining({ section: "Task milestones", field: third, message: expect.stringContaining("Clear the delivery column") }),
    expect.objectContaining({ section: "Conditional controls", message: expect.stringContaining("`maybe`") }),
  ]));
});

it("rejects an unexplained hesitation row and unknown help levels", async () => {
  let text = await prepared();
  text = setRow(text, "1", "", "", "", "", "", "", "");
  text = setRow(text, "Highest help during review reply", "typed");
  const report = checkWorksheet(text, shape);

  expect(report.problems).toEqual(expect.arrayContaining([
    expect.objectContaining({ section: "Hesitation rows", message: expect.stringContaining("no hesitation occurred") }),
    expect.objectContaining({ section: "Session footer", field: "Highest help during review reply", message: expect.stringContaining("`hint`") }),
  ]));
});

it("names the missing row when a record comes from a different guide version", async () => {
  const text = await prepared();
  const victim = shape.milestoneLabels[4]!;
  const report = checkWorksheet(text.split("\n").filter(line => !line.startsWith(`| ${victim} |`)).join("\n"), shape);
  expect(report.status).toBe("shape_mismatch");
  expect(report.problems).toContainEqual(expect.objectContaining({ section: "Task milestones", field: victim, message: "This row is missing from the worksheet." }));
});

it("explains an unreadable worksheet path", async () => {
  await expect(checkWorksheetFile(join(folder, "missing.md"))).rejects.toThrow("Could not read the worksheet file");
  await expect(checkWorksheetFile(folder)).rejects.toThrow("That path is a folder");
});

it("prints a handoff time the worksheet check accepts", async () => {
  const handoff = new Date("2026-11-24T23:05:00Z");
  expect(formatHkt(handoff)).toBe("2026-11-25 07:05 HKT");
  expect(formatHktClock(handoff)).toBe("2026-11-25 07:05");
  expect(formatHkt(new Date("2026-11-25T16:30:00Z"))).toBe("2026-11-26 00:30 HKT");

  const ready = sessionReadyLine(handoff);
  expect(ready).toBe("Session ready at 2026-11-25 07:05 HKT. Record the handover time in Session header → Date and handoff time.");
  const window = sessionWindowLine(handoff, new Date("2026-11-24T23:42:00Z"));
  expect(window).toBe("Session window: 2026-11-25 07:05 to 2026-11-25 07:42 HKT. Record the end time and reason in Session footer → Session ended, then run pilot:local --worksheet-check on the record.");

  // The cue and the check agree: the printed value is a valid header entry.
  const report = checkWorksheet(setRow(await prepared(), "Date and handoff time", formatHkt(handoff)), shape);
  expect(report.status).toBe("valid");
  expect(report.problems).toEqual([]);
});

it("requires a local practice code for a local session and the importer's rule otherwise", async () => {
  const localShopCode = checkWorksheet(setRow(await prepared(), "Owner code", "shop-01"), shape);
  expect(localShopCode.problems).toContainEqual(expect.objectContaining({
    field: "Owner code", message: expect.stringContaining("practice-01"),
  }));

  const enrolled = await writeRecord("enrolled.md", "shop-01", text => text, "2026-W48");
  expect(await checkWorksheetFile(enrolled)).toMatchObject({ status: "valid", ownerCode: "shop-01", cohortWeek: "2026-W48" });

  for (const code of ["hk_food_1", "KLN-02", "o_014", "practice-07"]) {
    const path = await writeRecord(`${code}.md`, code, text => text, "2026-W48");
    expect(await checkWorksheetFile(path)).toMatchObject({ status: "valid", ownerCode: code });
  }
  const spaced = await writeRecord("spaced.md", "shop 01", text => text, "2026-W48");
  expect(await checkWorksheetFile(spaced)).toMatchObject({ status: "incomplete", ownerCode: null });
  expect((await checkWorksheetFile(spaced)).problems).toContainEqual(expect.objectContaining({ field: "Owner code" }));
});

it("keeps the worksheet's enrolled owner-code rule identical to the importer's", async () => {
  const samples = [
    "shop-01", "hk_food_1", "KLN-02", "o_014", "owner-a", "practice-07", "11111111-1111-4111-8111-111111111111",
    "a", "A_", "_leading", "-leading", "shop 01", "shop.01", "店舖01", "x".repeat(33), "9lives",
  ];
  const enrolledRecord = setRow(await prepared(), "Cohort week", "2026-W48");
  for (const code of samples) {
    const report = checkWorksheet(setRow(enrolledRecord, "Owner code", code), shape);
    const accepted = !report.problems.some(problem => problem.field === "Owner code");
    expect({ code, accepted }).toEqual({ code, accepted: PILOT_OWNER_CODE.test(code) });
  }
});

it("rejects a row written with the wrong number of columns", async () => {
  const text = (await prepared()).split("\n")
    .map(line => line.startsWith("| Consent to observe |") ? "| Consent to observe | yes |" : line)
    .join("\n");
  const report = checkWorksheet(text, shape);
  expect(report.status).toBe("shape_mismatch");
  expect(report.problems).toContainEqual(expect.objectContaining({
    section: "Session header", field: "Consent to observe", message: expect.stringContaining("columns"),
  }));
});

function addHesitationRow(text: string, values: string[]): string {
  const rows = text.split("\n");
  const index = rows.findIndex(line => line.startsWith("| 2 |"));
  if (index < 0) throw new Error("The worksheet has no second hesitation row");
  rows.splice(index + 1, 0, `| 3 | ${values.join(" | ")} |`);
  return rows.join("\n");
}

it("accepts extra hesitation rows and counts them in the tally", async () => {
  const text = addHesitationRow(await prepared(), ["11:40", "Caption form", "Skipped the description", "hint", "Expected a prefilled field", "first time", ""]);
  await writeFile(worksheetPath(), text, "utf8");
  const report = await checkWorksheetFile(worksheetPath());
  expect(report.status).toBe("valid");
  expect(report.problems).toEqual([]);

  const tally = await tallyWorksheetDirectory(folder);
  expect(tally.sets[0]!.hesitation).toEqual({ records: 1, rows: 2, firstTime: 2, seenAgain: 0, furtherOccurrences: 0 });
});

it("requires hesitation rows to stay numbered in order", async () => {
  const text = (await prepared()).split("\n").map(line => line.startsWith("| 2 |") ? line.replace("| 2 |", "| 3 |") : line).join("\n");
  const report = checkWorksheet(text, shape);
  expect(report.status).toBe("shape_mismatch");
  expect(report.problems).toContainEqual(expect.objectContaining({
    section: "Hesitation rows", field: "3", message: expect.stringContaining("Expected row 2 here"),
  }));
});

it("checks a saved record from the launcher command", async () => {
  await prepared();
  const complete = runLauncher("--worksheet-check", worksheetPath());
  expect(complete.status).toBe(0);
  expect(complete.stdout).toContain("Result: complete");

  const json = runLauncher("--worksheet-check", worksheetPath(), "--json");
  expect(json.status).toBe(0);
  expect(JSON.parse(json.stdout)).toMatchObject({ status: "valid", ownerCode: "practice-01" });

  await writeObservationTemplate(join(folder, "blank.md"));
  const blank = runLauncher("--worksheet-check", join(folder, "blank.md"));
  expect(blank.status).toBe(1);
  expect(blank.stdout).toContain("Result: not complete yet");
  expect(blank.stdout).toContain("Consent to observe");

  const unused = runLauncher("--worksheet-check");
  expect(unused.status).toBe(1);
  expect(unused.stderr).toContain("Usage: corepack pnpm pilot:local --worksheet-check <file> [--json]");
}, 120_000);

it("flags links and credential words anywhere in the recorded values", async () => {
  const base = await prepared();
  const footer = shape.footerFields.find(field => field === "Anything the owner asked for that we do not have")!;
  const withLink = setRow(base, footer, "A link to https://app.example.test/unsubscribe?token=abc");
  const linkReport = checkWorksheet(withLink, shape);
  expect(linkReport.status).toBe("incomplete");
  expect(linkReport.problems).toContainEqual(expect.objectContaining({
    section: "Session footer", field: footer, message: expect.stringContaining("Remove links and credentials"),
  }));

  const withWord = setRow(base, "1", "06:30", "Assets", "Owner shared the magic link", "hint", "Wanted the link", "first time", "");
  expect(checkWorksheet(withWord, shape).problems).toContainEqual(expect.objectContaining({
    section: "Hesitation rows", message: expect.stringContaining("Remove links and credentials"),
  }));

  const cleaned = setRow(withLink, footer, "A link to the shop page");
  expect(checkWorksheet(cleaned, shape).status).toBe("valid");
});

it("explains a file passed where the tally expects a folder", async () => {
  const record = await writeRecord("practice-01.md", "practice-01");
  await expect(tallyWorksheetDirectory(record)).rejects.toThrow("Could not read the worksheet folder");
});

it("refuses a copied record instead of counting the session twice", async () => {
  const original = await writeRecord("practice-01.md", "practice-01");
  // Sorts after the original, so the copy is the record that gets refused.
  const copy = join(folder, "practice-01copy.md");
  await writeFile(copy, await readFile(original, "utf8"), "utf8");
  await writeRecord("practice-01-later.md", "practice-01", text => setRow(text, "Date and handoff time", "2026-11-25 21:40 HKT"));

  const report = await tallyWorksheetDirectory(folder);
  expect(report).toMatchObject({ status: "incomplete", reviewed: 2 });
  expect(report.sets[0]!.owners).toEqual(["practice-01", "practice-01"]);
  expect(report.excluded).toEqual([{ path: copy, status: "duplicate", problems: 0 }]);
  const summary = formatTallyReport(report);
  expect(summary).toContain("Not counted (1 record):");
  expect(summary).toContain("duplicate of another record with the same owner code and handoff time");
});

it("tallies a local-practice set and derives each opportunity from the recorded outcome", async () => {
  await writeRecord("practice-01.md", "practice-01");
  await writeRecord("practice-02.md", "practice-02", text => setRow(text, "Photo uploaded", "not reached"));
  await writeRecord("practice-03.md", "practice-03", text => setRow(text, "1", "07:10", "Tasks", "Chose a review", "none", "Knew the task", "seen again (2)", ""));

  const report = await tallyWorksheetDirectory(folder);
  expect(report).toMatchObject({ status: "ready", reviewed: 3, excluded: [] });
  expect(report.sets).toHaveLength(1);
  const [set] = report.sets;
  expect(set!.cohortWeek).toBe("local practice");
  expect(set!.owners).toEqual(["practice-01", "practice-02", "practice-03"]);
  expect(set!.milestones.find(row => row.label === "Photo uploaded"))
    .toEqual({ label: "Photo uploaded", reviewed: 3, available: 2, unavailable: 1, unknown: 0 });
  expect(set!.milestones.find(row => row.label === "Assets upload dialog opened"))
    .toMatchObject({ reviewed: 3, available: 3, unavailable: 0 });
  expect(set!.conditionalControls.map(row => [row.available, row.unavailable, row.unknown]))
    .toEqual([[3, 0, 0], [0, 3, 0], [0, 0, 3]]);
  expect(set!.hesitation).toEqual({ records: 3, rows: 3, firstTime: 2, seenAgain: 1, furtherOccurrences: 2 });
  for (const row of set!.milestones) expect(row.available + row.unavailable).toBe(row.reviewed);

  const summary = formatTallyReport(report);
  expect(summary).toContain("Set: local practice (3 records; the guide counts ten per set)");
  expect(summary).toContain("Conditional controls");
  expect(summary).toContain("Hesitation rows: 3 across 3 records (2 first time, 1 seen again, 2 repeats inside those sessions)");
  expect(summary).toContain("Reviewed records: 3. Conditional controls with unclear opportunity: 3.");
});

it("keeps enrolment weeks in their own sets", async () => {
  await writeRecord("local.md", "practice-01");
  await writeRecord("week.md", "o-014", text => text, "2026-W48");
  const report = await tallyWorksheetDirectory(folder);
  expect(report.sets.map(set => [set.cohortWeek, set.owners])).toEqual([
    ["2026-W48", ["o-014"]],
    ["local practice", ["practice-01"]],
  ]);
  expect(formatTallyReport(report)).toContain("Review each set separately");
});

it("excludes records that fail the check instead of averaging them in", async () => {
  await writeRecord("practice-01.md", "practice-01");
  await writeObservationTemplate(join(folder, "unfinished.md"));
  const report = await tallyWorksheetDirectory(folder);

  expect(report).toMatchObject({ status: "incomplete", reviewed: 1 });
  expect(report.sets[0]!.owners).toEqual(["practice-01"]);
  expect(report.excluded).toEqual([{ path: join(folder, "unfinished.md"), status: "incomplete", problems: expect.any(Number) }]);
  const summary = formatTallyReport(report);
  expect(summary).toContain("Not counted (1 record failed the check):");
  expect(summary).toContain("unfinished.md: not complete");
});

it("reports a folder where every record failed the check as incomplete, not empty", async () => {
  await writeObservationTemplate(join(folder, "blank-a.md"));
  await writeObservationTemplate(join(folder, "blank-b.md"));
  const report = await tallyWorksheetDirectory(folder);

  expect(report).toMatchObject({ status: "incomplete", reviewed: 0, sets: [] });
  expect(report.excluded).toHaveLength(2);
  const summary = formatTallyReport(report);
  expect(summary).toContain("No record passed the check");
  expect(summary).toContain("Not counted (2 records failed the check):");
  expect(summary).not.toContain("No worksheet records found");
});

it("reports an empty folder", async () => {
  const report = await tallyWorksheetDirectory(folder);
  expect(report).toMatchObject({ status: "empty", reviewed: 0, sets: [], excluded: [] });
  expect(formatTallyReport(report)).toContain("No worksheet records found");
});

it("tallies a folder from the launcher command", async () => {
  await writeRecord("practice-01.md", "practice-01");
  await writeRecord("practice-02.md", "practice-02");

  const text = runLauncher("--worksheet-tally", folder);
  expect(text.status).toBe(0);
  expect(text.stdout).toContain("Set: local practice (2 records; the guide counts ten per set)");

  const json = runLauncher("--worksheet-tally", folder, "--json");
  expect(json.status).toBe(0);
  expect(JSON.parse(json.stdout)).toMatchObject({ status: "ready", reviewed: 2 });

  const empty = join(folder, "empty");
  await mkdir(empty);
  const emptyRun = runLauncher("--worksheet-tally", empty);
  expect(emptyRun.status).toBe(1);
  expect(emptyRun.stdout).toContain("No worksheet records found");

  const missing = runLauncher("--worksheet-tally", join(folder, "missing"));
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("Could not read the worksheet folder");

  const unused = runLauncher("--worksheet-tally");
  expect(unused.status).toBe(1);
  expect(unused.stderr).toContain("Usage: corepack pnpm pilot:local --worksheet-tally <directory> [--json]");
}, 120_000);
