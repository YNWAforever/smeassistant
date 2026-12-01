import { PILOT_LATER_TASK_MIN_DAYS, type PilotMailOutcomes, type PilotReport, type PilotSplit, type PilotTimedMailOutcomes } from "./pilot-queries";
import { acquisitionLines, type AcquisitionReview } from "./pilot-acquisition";
import { pilotCutoffLabel } from "./week";

const pad = (value: string | number, width: number) => String(value).padEnd(width);
const line = (label: string, value: string, note = "") => `  ${pad(label, 30)}  ${pad(value, 26)}  ${note}`.trimEnd();
const rate = (part: number, whole: number) => whole === 0 ? "—" : `${part}/${whole}`;
const ownerCount = (count: number) => `${count} ${count === 1 ? "owner" : "owners"}`;
const mailOutcomes = ({ sent, held, dead, expired }: PilotMailOutcomes) => `${sent} sent, ${held} held, ${dead} dead, ${expired} expired`;
function holdReasonLines({ heldByReason }: PilotTimedMailOutcomes, indent: string): string[] {
  return Object.entries(heldByReason).sort(([a], [b]) => a.localeCompare(b))
    .map(([reason, count]) => line(`${indent}${reason}`, `${count} held`));
}

function timedMailLines(label: string, outcomes: PilotTimedMailOutcomes): string[] {
  const { sent, held, dead, expired } = outcomes;
  if (sent + held + dead + expired === 0) return [];
  return [line(`    ${label}`, mailOutcomes(outcomes)), ...holdReasonLines(outcomes, "      ")];
}

function deliveryDiagnosisLines(diagnosis: PilotReport["gate"]["withoutOwnerDelivery"], indent = ""): string[] {
  return [
    line(`${indent}Delivery role evidence missing`, `${diagnosis.roleEvidenceMissing}`),
    line(`${indent}Delivery in another role`, `${diagnosis.otherRoleDelivery}`),
    line(`${indent}Owner draft attempt only`, `${diagnosis.ownerDraftOnly}`),
    line(`${indent}No recorded draft or delivery`, `${diagnosis.noRecordedDraftOrDelivery}`),
  ];
}

function gateDecisionNote(gate: PilotReport["gate"], enrolled: number): string {
  if (gate.decision !== "pending") return gate.decision;
  if (enrolled === 0) return "pending · no enrolments through this cutoff";
  if (gate.eligibleBeforeLimit === 0 && gate.exclusions.notMatured === 0) {
    return "pending · no enrolments meet the gate criteria";
  }
  const remaining = gate.limit - gate.selected;
  return `pending · ${remaining} more eligible ${remaining === 1 ? "owner needs" : "owners need"} to reach day 30`;
}

/** Counts only. No owner user ids, contact identifiers or business names. */
export function formatPilotText(report: PilotReport & { acquisition?: AcquisitionReview }): string {
  const { gate, rollup, enrollment, captionPaths, earlyCaptionPaths, weekActivity } = report;
  const eligibleEnrolments = gate.eligibleBeforeLimit + gate.exclusions.notMatured;
  const additionalEnrolments = Math.max(0, gate.limit - eligibleEnrolments);
  const { onboardingOnly, ownershipOnly, both } = gate.hkOnboardingOrOwnership;
  const median = gate.medianHoursToFirstCompletion;
  const medianNote = median === null ? "awaiting a first qualifying delivery" : "among selected owners who delivered";
  const captionPath = (label: string, path: PilotReport["captionPaths"]["photoBacked"]) =>
    line(label, `${path.saved} saved`, `${path.deliveredExactVersion} delivered generated version, ${path.deliveredManualEdit} delivered manual edit`);
  const split = (value: PilotSplit) =>
    `first ${rate(value.firstCompletionOwner, value.enrolled)}, two ${rate(value.twoQualifyingDeliveries, value.enrolled)}, unknown ${value.unknownHistory}`;
  return [
    `Owner pilot report · ${report.cohort} · as of ${report.asOf}`,
    `Pack week ${report.week.label} · ${report.timezone} · ${report.week.start} → ${report.week.end} (end exclusive)`,
    `  ${pilotCutoffLabel(new Date(report.week.end), report.asOf)}`,
    "  Cohort counts accumulate through the as-of cutoff shown above. Each owner has a 30-day delivery window.",
    "",
    "ACTIVITY DURING THE NAMED WEEK",
    ...(weekActivity === null ? ["  The as-of cutoff precedes the start of this week."] : [
      "  Counts use the week bounds and include activity through the as-of cutoff.",
      line("New enrolments", `${weekActivity.enrolled}`),
      line("First qualifying deliveries", `${weekActivity.firstOwnerDeliveries}`, "owners across the cohort"),
      line("First qualifying repeats", `${weekActivity.qualifyingRepeats}`, "owners across the cohort"),
      line("Eligible HK owners reaching day 30", `${weekActivity.eligibleHkMatured}`, "before the gate cap"),
    ]),
    "",
    "GATE — fixed, explicit denominator",
    line("Cohort", gate.definition),
    line("Expansion threshold", `${gate.target} of ${gate.limit}`, gateDecisionNote(gate, enrollment.total)),
    line("Eligible HK enrolments", `${eligibleEnrolments}`, "includes owners still under 30 days"),
    line("Matured eligible owners", `${gate.eligibleBeforeLimit}`, "before the cap"),
    line("Selected denominator", `${gate.selected}`, "withdrawn and non-activators included"),
    ...(gate.decision === "pending" ? [line("Additional eligible enrolments", `${additionalEnrolments}`, `needed to reach ${gate.limit} eligible enrolments`)] : []),
    ...(gate.projectedFullDenominatorAt ? [
      line("Projected full denominator", gate.projectedFullDenominatorAt, `day 30 for the ${gate.limit}th eligible enrolment known at the cutoff`),
    ] : []),
    line("First qualifying delivery", rate(gate.firstCompletionOwner, gate.denominator)),
    "  Owners without a qualifying delivery appear in the first matching row below.",
    ...deliveryDiagnosisLines(gate.withoutOwnerDelivery, "  "),
    line("Median time to first delivery", median === null ? "—" : `${median.toFixed(1)} h`, gate.selected === 0 ? "no selected owners" : medianNote),
    line("First delivery without a qualifying repeat", `${gate.firstCompletionOwner - gate.numerator}`, "recorded owner deliveries before day 30"),
    line("  Only one delivery recorded", `${gate.withoutQualifyingRepeat.firstDeliveryOnly}`),
    line("  More deliveries on the same task only", `${gate.withoutQualifyingRepeat.sameTaskOnly}`),
    line(`  Different task delivered before ${PILOT_LATER_TASK_MIN_DAYS * 24} hours`, `${gate.withoutQualifyingRepeat.differentTaskTooSoon}`),
    line("  Distinct task count unavailable", `${gate.withoutQualifyingRepeat.taskHistoryUnavailable}`),
    line("Two qualifying deliveries", `${gate.numerator}`, `rate ${gate.rate === null ? "—" : gate.rate.toFixed(3)}`),
    line("Gate owners with missing history", `${gate.missingHistory}`, "only known owner deliveries count"),
    "",
    "REPEAT WINDOW — selected owners with a first qualifying delivery",
    line("Time remained for a qualifying repeat", `${gate.repeatWindowAfterFirst.available}`),
    line("First delivery left no repeat window", `${gate.repeatWindowAfterFirst.closed}`, `the ${PILOT_LATER_TASK_MIN_DAYS * 24}-hour mark was at or after day 30`),
    ...(gate.repeatWindowAfterFirst.unknown > 0 ? [line("Repeat window timing unavailable", `${gate.repeatWindowAfterFirst.unknown}`)] : []),
    "",
    "GATE EXCLUSIONS — through the same cutoff",
    line("Enrolled owners outside the denominator", `${enrollment.total - gate.selected}`, "sum of the four main exclusion counts"),
    line("Outside HK", `${gate.exclusions.notHk}`),
    line("HK onboarding or verification", `${gate.exclusions.assistedOrUnknown}`),
    line("  Onboarding only", `${onboardingOnly}`, "assisted or unknown onboarding with verified ownership"),
    line("  Ownership only", `${ownershipOnly}`, "independent onboarding with unverified ownership"),
    line("  Both criteria unmet", `${both}`, "assisted or unknown onboarding and unverified ownership"),
    line("Eligible HK owners under 30 days", `${gate.exclusions.notMatured}`),
    line("Matured beyond first 100", `${gate.exclusions.outsideFirst100}`),
    ...(gate.selected > 0 ? [
      "",
      "GATE DELIVERY BY ACQUISITION SOURCE",
      "  Selected owners grouped by the acquisition source recorded at enrolment.",
      ...gate.byAcquisitionSource.map(source => line(source.key, ownerCount(source.enrolled), split(source))),
      "",
      "GATE DELIVERY BY EMAIL ARM",
      "  Selected owners grouped by original assignment at the cutoff. Draft attempts and deliveries in the first 30 days can predate assignment.",
      ...gate.byEmailArm.flatMap(arm => [
        line(arm.key, ownerCount(arm.enrolled), split(arm)),
        ...deliveryDiagnosisLines(arm.withoutOwnerDelivery, "    "),
      ]),
    ] : []),
    "",
    "DELIVERY ROLL-UP — owners who reached day 30",
    line("Matured 30 days", `${rollup.matured30d}`, `${rollup.activeMatured} active, ${rollup.withdrawnMatured} withdrawn`),
    line("Known owner first completion", `${rollup.firstCompletionOwner}`),
    line("Two qualifying deliveries", `${rollup.twoQualifyingDeliveries}`),
    line("No qualifying completion", `${rollup.noQualifyingCompletion}`),
    line("Owners with unknown history", `${rollup.unknownHistoryOwners}`, "includes owners who also have a known delivery"),
    line("Delivery in another role", `${rollup.otherRoleOnly}`, "owners without a qualifying owner delivery"),
    "",
    "ENROLMENT",
    line("Total", `${enrollment.total}`),
    line("Active / withdrawn", `${enrollment.active} / ${enrollment.withdrawn}`, "status at report time"),
    line("Matured / not yet matured", `${enrollment.matured30d} / ${enrollment.notYetMatured}`),
    line("First delivery before maturity", rate(rollup.earlyFirstCompletionOwner, enrollment.notYetMatured), "among owners still under 30 days"),
    line("Qualifying repeat before maturity", rate(rollup.earlyTwoQualifyingDeliveries, enrollment.notYetMatured), "among owners still under 30 days"),
    ...enrollment.byMarket.map(market => line(`Market ${market.key}`, `${market.total}`, `${market.active} active, ${market.matured30d} matured active`)),
    "",
    "PHOTO ROUND TRIP — all enrolled owners through the cutoff",
    "  Each row counts owners independently. Rights approval can involve a photo uploaded before enrolment.",
    line("Uploaded a photo", `${report.photoRoundTrip.uploaded}`, "from enrolment through the cutoff"),
    line("Photo rights approved", `${report.photoRoundTrip.rightsApproved}`, "approval recorded from enrolment through the cutoff"),
    line("Saved a photo-backed draft", `${report.photoRoundTrip.captionWithPhoto}`, "draft run started at or after enrolment and saved by the cutoff"),
    line("Then delivered any task", `${report.photoRoundTrip.captionThenDelivery}`, "qualifying owner delivery after that draft and before day 30"),
    "",
    "CAPTION PATHS — owners who reached day 30",
    `  ${ownerCount(enrollment.matured30d)}. Counts cover their first 30 days. An owner can use both paths.`,
    captionPath("Photo-backed caption", captionPaths.photoBacked),
    captionPath("Text-only caption", captionPaths.textOnly),
    ...(enrollment.notYetMatured > 0 ? [
      "",
      "CAPTION PATHS — owners still under 30 days",
      `  ${ownerCount(enrollment.notYetMatured)}. Counts cover partial observation windows through the cutoff. An owner can use both paths.`,
      captionPath("Photo-backed caption", earlyCaptionPaths.photoBacked),
      captionPath("Text-only caption", earlyCaptionPaths.textOnly),
    ] : []),
    ...(report.emailExperiment?.length
      ? [
          "",
          "EMAIL EXPERIMENT — mail facts by original assignment",
          "  Opt-ins and matching tasks are current. Weekly mail rows cover enrolment through the cutoff.",
          "  Outcome counts on the arm line start at assignment, or at enrolment for not_run.",
          ...report.emailExperiment.flatMap(row => [
            line(`  ${row.arm}`, ownerCount(row.owners), `${row.optedIn} opted in (${row.optedInWithTask} with a matching task), ${mailOutcomes(row)}`),
            line("    Weekly mail rows", String(row.recordedRows), `${row.recordedRows - row.withoutTerminalOutcome} with a terminal outcome, ${row.withoutTerminalOutcome} without by cutoff`),
            ...holdReasonLines(row, "    "),
            ...timedMailLines("Before assignment", row.beforeAssignment),
            ...timedMailLines("Assignment time unknown", row.unknownAssignmentTime),
          ]),
        ]
      : []),
    "",
    "DIMENSIONS — matured owners, roll-up only",
    ...report.dimensions.flatMap(dimension => [
      `  ${dimension.label}`,
      ...dimension.values
        .filter(value => value.enrolled > 0)
        .map(value => line(`  ${value.key}`, `${value.enrolled}`, split(value))),
    ]),
    "",
    ...(report.acquisition ? [...acquisitionLines(report.acquisition), ""] : []),
    "LIMITATIONS",
    ...report.limitations.map(text => `  - ${text}`),
    "",
    "Review owner outcomes and acquisition costs before funding a larger cohort.",
  ].join("\n");
}
