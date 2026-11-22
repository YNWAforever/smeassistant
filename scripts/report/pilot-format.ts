import type { PilotReport, PilotSplit } from "./pilot-queries";

const pad = (value: string | number, width: number) => String(value).padEnd(width);
const line = (label: string, value: string, note = "") => `  ${pad(label, 30)}  ${pad(value, 26)}  ${note}`.trimEnd();
const rate = (part: number, whole: number) => whole === 0 ? "—" : `${part}/${whole}`;

/** Counts only. No owner user ids, contact identifiers or business names. */
export function formatPilotText(report: PilotReport): string {
  const { gate, rollup, enrollment } = report;
  const split = (value: PilotSplit) =>
    `first ${rate(value.firstCompletionOwner, value.enrolled)}, two ${rate(value.twoQualifyingDeliveries, value.enrolled)}, unknown ${value.unknownHistory}`;
  return [
    `Owner pilot report · ${report.cohort} · as of ${report.asOf}`,
    `Week: ${report.week.label} · ${report.timezone} · window ${report.week.start} → ${report.week.end} (end exclusive)`,
    "",
    "GATE — fixed, explicit denominator",
    line("Cohort", gate.definition),
    line("Expansion threshold", `${gate.target} of ${gate.limit}`, gate.decision),
    line("Eligible before limit", `${gate.eligibleBeforeLimit}`, `limit ${gate.limit}`),
    line("Selected denominator", `${gate.selected}`, "withdrawn and non-activators included"),
    line("Two qualifying deliveries", `${gate.numerator}`, `rate ${gate.rate === null ? "—" : gate.rate.toFixed(3)}`),
    line("Excluded: not HK", `${gate.exclusions.notHk}`),
    line("Excluded: assisted/unknown", `${gate.exclusions.assistedOrUnknown}`, "not in gate denominator"),
    line("Excluded: not matured", `${gate.exclusions.notMatured}`),
    line("Excluded: outside first 100", `${gate.exclusions.outsideFirst100}`),
    line("Gate owners with missing history", `${gate.missingHistory}`, "excluded from successes"),
    "",
    "ROLL-UP — descriptive, outside the gate",
    line("Enrolled", `${rollup.enrolled}`),
    line("Matured 30 days", `${rollup.matured30d}`, `${rollup.activeMatured} active, ${rollup.withdrawnMatured} withdrawn`),
    line("Known owner first completion", `${rollup.firstCompletionOwner}`),
    line("Two qualifying deliveries", `${rollup.twoQualifyingDeliveries}`),
    line("No qualifying completion", `${rollup.noQualifyingCompletion}`, "non-activators or unknown history"),
    line("Owners with unknown history", `${rollup.unknownHistoryOwners}`),
    line("Only non-owner completions", `${rollup.otherRoleOnly}`),
    "",
    "ENROLMENT",
    line("Total", `${enrollment.total}`),
    line("Active / withdrawn", `${enrollment.active} / ${enrollment.withdrawn}`),
    line("Matured / not yet matured", `${enrollment.matured30d} / ${enrollment.notYetMatured}`),
    ...enrollment.byMarket.map(market => line(`Market ${market.key}`, `${market.total}`, `${market.active} active, ${market.matured30d} matured active`)),
    "",
    "PHOTO ROUND TRIP — the owner's own uploads, not a delivery",
    line("Uploaded a photo", `${report.photoRoundTrip.uploaded}`),
    line("Confirmed its rights", `${report.photoRoundTrip.rightsApproved}`),
    line("Used it in a caption", `${report.photoRoundTrip.captionWithPhoto}`),
    line("Then delivered any task", `${report.photoRoundTrip.captionThenDelivery}`, "counted delivery by the same owner"),
    ...(report.emailExperiment?.length
      ? [
          "",
          "EMAIL EXPERIMENT — mail facts by original assignment",
          ...report.emailExperiment.map(row =>
            line(`  ${row.arm}`, `${row.owners} owners`, `${row.optedIn} opted in, ${row.sent} sent, ${row.held} held`),
          ),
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
    "LIMITATIONS",
    ...report.limitations.map(text => `  - ${text}`),
    "",
    "Review owner outcomes and acquisition costs before funding a larger cohort.",
  ].join("\n");
}
