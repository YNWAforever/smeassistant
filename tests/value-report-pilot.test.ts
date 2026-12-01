import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { configurePilot, runPilotReport } from "../scripts/report/pilot";
import { formatPilotText } from "../scripts/report/pilot-format";
import {
  PILOT_GATE_LIMIT,
  PILOT_LIMITATIONS,
  PILOT_MAIL_SQL,
  summarizePilotRows,
  type PilotOwnerRow,
} from "../scripts/report/pilot-queries";
import { parseIsoWeek } from "../scripts/report/week";
import { ReportError } from "../scripts/report/value";
import {
  configureImport,
  formatPilotImportError,
  importEnrollments,
  parseCsv,
  parseEnrollmentRows,
  PILOT_ENROLLMENT_HEADERS,
} from "../scripts/report/pilot-enroll";

const URL_ = "postgresql://app:pw@ep-cool-name-pooler.ap-southeast-1.aws.neon.tech/smeassistant?sslmode=require";
const ENV = { DATABASE_URL: URL_, VALUE_REPORT_HOST: "ep-cool-name.ap-southeast-1.aws.neon.tech", VALUE_REPORT_DATABASE: "smeassistant" };
const NOW = new Date("2026-11-20T04:00:00.000Z");
const WEEK = parseIsoWeek("2026-W46");
const AS_OF = "2026-11-20T04:00:00.000Z";

const row = (overrides: Partial<PilotOwnerRow> = {}): PilotOwnerRow => ({
  owner_code: "owner-a",
  market: "hk",
  status: "active",
  enrolled_at: "2026-10-01T00:00:00.000Z",
  acquisition_source: "direct",
  onboarding_help: "none",
  ownership_claim: "oauth_verified",
  contact_channel: "whatsapp",
  experiment_order: "ordinary_first",
  gate_rank: 1,
  first_completion_at: "2026-10-03T00:00:00.000Z",
  second_completion_at: "2026-10-20T00:00:00.000Z",
  known_owner_completion_count: 2,
  other_role_completion_count: 0,
  unknown_qualifying_delivery_count: 0,
  ...overrides,
});

const summarize = (rows: PilotOwnerRow[]) => summarizePilotRows(rows, { cohort: "pilot-1", asOf: new Date(AS_OF), week: WEEK });

describe("pilot gate and roll-up aggregation", () => {
  it("counts two qualifying deliveries in the explicit gate and keeps unknown evidence out of the numerator", () => {
    const report = summarize([
      row({ owner_code: "a" }),
      row({
        owner_code: "b",
        first_completion_at: null,
        second_completion_at: null,
        known_owner_completion_count: 0,
        unknown_qualifying_delivery_count: 1,
      }),
      row({ owner_code: "c", first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0, unknown_qualifying_delivery_count: 0 }),
    ]);
    expect(report.gate).toMatchObject({ denominator: 3, numerator: 1, missingHistory: 1, rate: 1 / 3 });
    expect(report.rollup).toMatchObject({ firstCompletionOwner: 1, twoQualifyingDeliveries: 1, noQualifyingCompletion: 2, unknownHistoryOwners: 1 });
    expect(report.owners[1]!.unknownQualifyingDeliveryCount).toBe(1);
    expect(report.limitations).toContain(PILOT_LIMITATIONS[0]);
  });

  it("preserves sub-millisecond owner timestamps and reads older PostgreSQL text", () => {
    const report = summarize([
      row({
        enrolled_at: "2026-10-01T08:00:00.125001+08:00",
        first_owner_task_started_at: "2026-10-02T00:00:00.000002Z",
        first_completion_at: "2026-10-03T00:00:00.999999Z",
        second_completion_at: "2026-10-10T00:00:00.999999Z",
      }),
      row({ owner_code: "legacy", first_completion_at: "2026-10-03 00:00:00+00", second_completion_at: null }),
    ]);
    expect(report.owners[0]).toMatchObject({
      enrolledAt: "2026-10-01T00:00:00.125001Z",
      firstOwnerTaskStartedAt: "2026-10-02T00:00:00.000002Z",
      firstCompletionAt: "2026-10-03T00:00:00.999999Z",
      secondCompletionAt: "2026-10-10T00:00:00.999999Z",
      twoQualifyingDeliveries: true,
    });
    expect(report.owners[1]).toMatchObject({ firstCompletionAt: "2026-10-03T00:00:00.000Z", secondCompletionAt: null });
    expect(report.gate.numerator).toBe(1);
  });

  it("keeps withdrawn and non-activator owners in the fixed gate denominator", () => {
    const report = summarize([
      row({ owner_code: "active" }),
      row({ owner_code: "withdrawn", status: "withdrawn", first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0 }),
      row({ owner_code: "non-activator", first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0 }),
    ]);
    expect(report.gate).toMatchObject({ selected: 3, denominator: 3, numerator: 1 });
    expect(report.enrollment).toMatchObject({ total: 3, active: 2, withdrawn: 1 });
    expect(report.rollup.withdrawnMatured).toBe(1);
  });

  it("waits for all 100 and applies the 40-owner repeat threshold", () => {
    const cohort = (size: number, repeats: number) => Array.from({ length: size }, (_, index) => row({
      owner_code: `owner-${index}`, gate_rank: index + 1,
      second_completion_at: index < repeats ? "2026-10-20T00:00:00.000Z" : null,
    }));
    const awaitingMaturity = summarize([
      ...cohort(99, 40),
      row({ owner_code: "owner-99", gate_rank: null, enrolled_at: "2026-11-15T00:00:00.000Z", first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0 }),
    ]);
    expect(awaitingMaturity.gate.decision).toBe("pending");
    const text = formatPilotText(awaitingMaturity);
    expect(text).toContain("pending · 1 more eligible owner needs to reach day 30");
    expect(text).toMatch(/Eligible HK enrolments\s+100\s/);
    expect(text).toMatch(/Matured eligible owners\s+99\s/);
    expect(text).toMatch(/Additional eligible enrolments\s+0\s/);
    expect(summarize(cohort(100, 39)).gate.decision).toBe("missed");
    expect(summarize(cohort(100, 40)).gate.decision).toBe("met");
  });

  it("makes the first 100 cap explicit and reports owners outside the cap", () => {
    const owners = Array.from({ length: PILOT_GATE_LIMIT + 1 }, (_, index) => row({ owner_code: `owner-${index}`, gate_rank: index + 1 }));
    const report = summarize(owners);
    expect(report.gate).toMatchObject({ selected: PILOT_GATE_LIMIT, denominator: PILOT_GATE_LIMIT, eligibleBeforeLimit: PILOT_GATE_LIMIT + 1 });
    expect(report.gate.exclusions.outsideFirst100).toBe(1);
  });

  it("assigns each excluded owner one reason and keeps all owners in the roll-up", () => {
    const recent = { gate_rank: null, enrolled_at: "2026-11-10T00:00:00.000Z", first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0 };
    const report = summarize([
      row({ owner_code: "independent", gate_rank: 1 }),
      row({ owner_code: "first-only", gate_rank: 2, second_completion_at: null, known_owner_completion_count: 1 }),
      row({ owner_code: "assisted", gate_rank: null, onboarding_help: "operator", ownership_claim: "staff_assigned" }),
      row({ owner_code: "claimed-contact", gate_rank: null, ownership_claim: "contact_preference" }),
      row({ ...recent, owner_code: "young-assisted", onboarding_help: "unknown", ownership_claim: "unknown" }),
      row({ ...recent, owner_code: "young-tw", market: "tw", onboarding_help: "operator", ownership_claim: "unknown" }),
      row({ ...recent, owner_code: "young-eligible" }),
    ]);
    expect(report.gate).toMatchObject({
      selected: 2, denominator: 2, numerator: 1,
      exclusions: { notHk: 1, assistedOrUnknown: 3, notMatured: 1, outsideFirst100: 0 },
      hkOnboardingOrOwnership: { onboardingOnly: 1, ownershipOnly: 1, both: 1 },
    });
    expect(report.enrollment).toMatchObject({ total: 7, notYetMatured: 3 });
    const text = formatPilotText(report);
    expect(text).toMatch(/First delivery without a qualifying repeat\s+1\s+recorded owner deliveries before day 30/);
    expect(text).toMatch(/Only one delivery recorded\s+1\n/);
    expect(text).toMatch(/Enrolled owners outside the denominator\s+5\s/);
    expect(text).toMatch(/Onboarding only\s+1\s/);
    expect(text).toMatch(/Ownership only\s+1\s/);
    expect(text).toMatch(/Both criteria unmet\s+1\s/);
  });

  it("reconciles the recorded repeat outcomes and handles older query rows", () => {
    const noRepeat = { second_completion_at: null };
    const report = summarize([
      row({ owner_code: "single", gate_rank: 1, ...noRepeat, known_owner_completion_count: 1, repeat_window_available: false }),
      row({ owner_code: "same-task", gate_rank: 2, ...noRepeat, known_owner_task_count: 1, repeat_window_available: true }),
      row({ owner_code: "too-soon", gate_rank: 3, ...noRepeat, known_owner_task_count: 2, repeat_window_available: true }),
      row({ owner_code: "legacy", gate_rank: 4, ...noRepeat }),
      row({ owner_code: "qualified", gate_rank: 5, known_owner_task_count: 2 }),
      row({ owner_code: "no-delivery", gate_rank: 6, ...noRepeat, first_completion_at: null, known_owner_completion_count: 0, known_owner_task_count: 0 }),
      row({ owner_code: "excluded", gate_rank: null, ...noRepeat, onboarding_help: "operator", known_owner_task_count: 1 }),
    ]);
    expect(report.gate).toMatchObject({
      selected: 6, firstCompletionOwner: 5, numerator: 1,
      withoutQualifyingRepeat: { firstDeliveryOnly: 1, sameTaskOnly: 1, differentTaskTooSoon: 1, taskHistoryUnavailable: 1 },
      repeatWindowAfterFirst: { available: 3, closed: 1, unknown: 1 },
    });
    const text = formatPilotText(report);
    expect(text).toMatch(/Time remained for a qualifying repeat\s+3\n/);
    expect(text).toMatch(/First delivery left no repeat window\s+1\s+the 168-hour mark was at or after day 30/);
    expect(text).toMatch(/Repeat window timing unavailable\s+1\n/);
    expect(text).toMatch(/First delivery without a qualifying repeat\s+4\s/);
    expect(text).toMatch(/More deliveries on the same task only\s+1\n/);
    expect(text).toMatch(/Different task delivered before 168 hours\s+1\n/);
    expect(text).toMatch(/Distinct task count unavailable\s+1\n/);
  });

  it("reports time to first delivery for selected owners with known owner completions", () => {
    const noDelivery = { first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0 };
    const report = summarize([
      row({ owner_code: "first", gate_rank: 1, first_completion_at: "2026-10-01T12:00:00Z" }),
      row({ owner_code: "second", gate_rank: 2, first_completion_at: "2026-10-03T12:30:00Z", status: "withdrawn" }),
      row({ owner_code: "unknown", gate_rank: 3, ...noDelivery, unknown_qualifying_delivery_count: 1 }),
      row({ owner_code: "assisted", gate_rank: null, onboarding_help: "operator", first_completion_at: "2026-10-01T01:00:00Z" }),
    ]);
    expect(report.gate).toMatchObject({ firstCompletionOwner: 2, medianHoursToFirstCompletion: 36.25, denominator: 3 });
    expect(formatPilotText(report)).toMatch(/Median time to first delivery\s+36\.3 h\s+among selected owners who delivered/);
    expect(summarize([row(noDelivery)]).gate).toMatchObject({ firstCompletionOwner: 0, medianHoursToFirstCompletion: null });
    expect(summarize([]).gate).toMatchObject({ firstCompletionOwner: 0, medianHoursToFirstCompletion: null });
  });

  it("shows first deliveries and qualifying repeats for owners still under 30 days", () => {
    const report = summarize([
      row({ owner_code: "exactly-30-days", enrolled_at: "2026-10-21T04:00:00Z", first_completion_at: "2026-10-22T04:00:00Z", second_completion_at: null, known_owner_completion_count: 1 }),
      row({ owner_code: "new-with-delivery", enrolled_at: "2026-10-21T04:00:00.001Z", first_completion_at: "2026-10-22T04:00:00Z", second_completion_at: null, known_owner_completion_count: 1, gate_rank: null }),
      row({ owner_code: "new-with-unknown", enrolled_at: "2026-11-10T04:00:00Z", first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0, unknown_qualifying_delivery_count: 1, gate_rank: null }),
      row({ owner_code: "new-with-repeat", enrolled_at: "2026-11-01T04:00:00Z", first_completion_at: "2026-11-02T04:00:00Z",
        second_completion_at: "2026-11-09T04:00:00Z", market: "tw", status: "withdrawn", gate_rank: null }),
    ]);
    expect(report.rollup).toMatchObject({
      matured30d: 1, firstCompletionOwner: 1, earlyFirstCompletionOwner: 2, earlyTwoQualifyingDeliveries: 1, twoQualifyingDeliveries: 0,
    });
    expect(report.enrollment.notYetMatured).toBe(3);
    expect(report.gate).toMatchObject({ selected: 1, numerator: 0 });
    const text = formatPilotText(report);
    expect(text).toContain("Cohort counts accumulate through the as-of cutoff");
    expect(text).toMatch(/First delivery before maturity\s+2\/3\s+among owners still under 30 days/);
    expect(text).toMatch(/Qualifying repeat before maturity\s+1\/3\s+among owners still under 30 days/);
    expect(formatPilotText(summarize([]))).toMatch(/Qualifying repeat before maturity\s+—\s+among owners still under 30 days/);
  });

  it("counts activity in the named reporting week even when the cutoff is later", () => {
    const week = parseIsoWeek("2026-W47");
    const noDelivery = { first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0, gate_rank: null };
    const rows = [
      row({ owner_code: "new-at-start", ...noDelivery, enrolled_at: "2026-11-15T16:00:00Z" }),
      row({ owner_code: "new-at-end", ...noDelivery, enrolled_at: "2026-11-22T16:00:00Z" }),
      row({ owner_code: "first-at-start", enrolled_at: "2026-11-15T15:59:59.999999Z", gate_rank: null,
        first_completion_at: "2026-11-15T16:00:00Z", second_completion_at: "2026-11-22T16:00:00Z" }),
      row({ owner_code: "repeat-before-end", enrolled_at: "2026-10-16T16:00:00Z",
        first_completion_at: "2026-11-01T16:00:00Z", second_completion_at: "2026-11-22T15:59:59.999999Z" }),
      row({ owner_code: "matures-at-end", ...noDelivery, enrolled_at: "2026-10-23T16:00:00Z", gate_rank: 2 }),
      row({ owner_code: "another-market", ...noDelivery, enrolled_at: "2026-10-17T16:00:00Z", market: "tw" }),
    ];
    const report = summarizePilotRows(rows, { cohort: "pilot-1", asOf: "2026-11-24T00:00:00Z", week });
    expect(report.weekActivity).toEqual({ enrolled: 1, firstOwnerDeliveries: 1, qualifyingRepeats: 1, eligibleHkMatured: 1 });
    expect(report.enrollment.total).toBe(6);
    expect(report.gate.numerator).toBe(1);
    expect(formatPilotText(report)).toMatch(/ACTIVITY DURING THE NAMED WEEK[\s\S]*First qualifying repeats\s+1\s+owners across the cohort/);
  });

  it("reports caption paths separately for complete and partial observation windows", () => {
    const report = summarize([
      row({ owner_code: "matured", photo_caption_in_window: true, photo_caption_delivered: true }),
      row({ owner_code: "new", enrolled_at: "2026-11-10T04:00:00Z", gate_rank: null,
        photo_caption_in_window: true, photo_caption_edit_delivered: true, text_caption_in_window: true }),
    ]);
    expect(report.captionPaths).toEqual({
      photoBacked: { saved: 1, deliveredExactVersion: 1, deliveredManualEdit: 0 },
      textOnly: { saved: 0, deliveredExactVersion: 0, deliveredManualEdit: 0 },
    });
    expect(report.earlyCaptionPaths).toEqual({
      photoBacked: { saved: 1, deliveredExactVersion: 0, deliveredManualEdit: 1 },
      textOnly: { saved: 1, deliveredExactVersion: 0, deliveredManualEdit: 0 },
    });
    const text = formatPilotText(report);
    expect(text).toContain("CAPTION PATHS — owners who reached day 30\n  1 owner. Counts cover their first 30 days.");
    expect(text).toContain("CAPTION PATHS — owners still under 30 days\n  1 owner. Counts cover partial observation windows through the cutoff.");
    expect(report.gate).toMatchObject({ selected: 1, decision: "pending" });
  });

  it("reports a later owner delivery after a non-owner first completion as a first owner completion", () => {
    const report = summarize([
      row({
        owner_code: "role-change",
        first_completion_at: "2026-10-10T00:00:00.000Z",
        other_role_completion_count: 1,
        known_owner_completion_count: 2,
      }),
    ]);
    expect(report.owners[0]!.firstCompletionAt).toBe("2026-10-10T00:00:00.000Z");
    expect(report.owners[0]!.otherRoleCompletionCount).toBe(1);
    expect(report.gate.numerator).toBe(1);
  });

  it("splits the roll-up by acquisition, onboarding help, claim, channel and experiment order", () => {
    const report = summarize([
      row({ owner_code: "a", acquisition_source: "direct", experiment_order: "ordinary_first" }),
      row({ owner_code: "b", acquisition_source: "partner", experiment_order: "guided_first", gate_rank: null, onboarding_help: "operator" }),
    ]);
    const acquisition = report.dimensions.find(dimension => dimension.key === "acquisitionSource")!;
    expect(acquisition.values.find(value => value.key === "direct")).toMatchObject({ enrolled: 1, firstCompletionOwner: 1, twoQualifyingDeliveries: 1 });
    expect(acquisition.values.find(value => value.key === "partner")).toMatchObject({ enrolled: 1, firstCompletionOwner: 1 });
  });

  it("compares the weekly email arms by original assignment and defaults an unassigned owner to not_run", () => {
    const report = summarize([
      row({ owner_code: "emailed", email_arm: "weekly_email" }),
      row({ owner_code: "held", email_arm: "control", first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0 }),
      row({ owner_code: "legacy" }),
    ]);
    const arm = report.dimensions.find(dimension => dimension.key === "emailArm")!;
    expect(arm.label).toBe("Email arm");
    expect(arm.values.find(value => value.key === "weekly_email")).toMatchObject({ enrolled: 1, twoQualifyingDeliveries: 1 });
    expect(arm.values.find(value => value.key === "control")).toMatchObject({ enrolled: 1, twoQualifyingDeliveries: 0 });
    expect(arm.values.find(value => value.key === "not_run")).toMatchObject({ enrolled: 1 });
    expect(report.owners.find(owner => owner.ownerCode === "legacy")!.emailArm).toBe("not_run");
  });

  it("reconciles the acquisition source breakdown with the selected gate totals", () => {
    const noDelivery = { first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0 };
    const report = summarize([
      row({ owner_code: "direct", gate_rank: 1 }),
      row({ owner_code: "withdrawn-partner", acquisition_source: "partner", gate_rank: 2, status: "withdrawn", ...noDelivery }),
      row({ owner_code: "unknown-source", acquisition_source: "unknown", gate_rank: 3, second_completion_at: null,
        known_owner_completion_count: 1, unknown_qualifying_delivery_count: 1 }),
      row({ owner_code: "assisted", acquisition_source: "partner", gate_rank: null, onboarding_help: "operator" }),
      row({ owner_code: "over-limit", acquisition_source: "partner", gate_rank: PILOT_GATE_LIMIT + 1 }),
      row({ owner_code: "new", acquisition_source: "partner", gate_rank: null, enrolled_at: "2026-11-10T00:00:00Z", ...noDelivery }),
    ]);
    expect(report.gate).toMatchObject({ denominator: 3, firstCompletionOwner: 2, numerator: 1, missingHistory: 1 });
    expect(report.gate.byAcquisitionSource).toEqual([
      { key: "direct", enrolled: 1, firstCompletionOwner: 1, twoQualifyingDeliveries: 1, unknownHistory: 0 },
      { key: "partner", enrolled: 1, firstCompletionOwner: 0, twoQualifyingDeliveries: 0, unknownHistory: 0 },
      { key: "unknown", enrolled: 1, firstCompletionOwner: 1, twoQualifyingDeliveries: 0, unknownHistory: 1 },
    ]);
    const text = formatPilotText(report).split("GATE DELIVERY BY ACQUISITION SOURCE\n")[1]?.split("\n\n")[0];
    expect(text).toMatch(/unknown\s+1 owner\s+first 1\/1, two 0\/1, unknown 1/);
    expect(formatPilotText(summarize([]))).not.toContain("GATE DELIVERY BY ACQUISITION SOURCE");
  });

  it("reconciles the email-arm breakdown with the fixed gate totals", () => {
    const noDelivery = { first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0 };
    const report = summarize([
      row({ owner_code: "selected-email", email_arm: "weekly_email", gate_rank: 1, first_owner_task_started_at: "2026-10-02T00:00:00Z" }),
      row({ owner_code: "withdrawn-control", email_arm: "control", gate_rank: 2, status: "withdrawn", ...noDelivery,
        first_owner_task_started_at: "2026-10-02T00:00:00Z", unknown_qualifying_delivery_count: 1, other_role_completion_count: 1 }),
      row({ owner_code: "unassigned", gate_rank: 3, second_completion_at: null, known_owner_completion_count: 1, unknown_qualifying_delivery_count: 1 }),
      row({ owner_code: "no-events", email_arm: "weekly_email", gate_rank: 4, ...noDelivery }),
      row({ owner_code: "other-role", email_arm: "weekly_email", gate_rank: 5, ...noDelivery, other_role_completion_count: 1,
        first_owner_task_started_at: "2026-10-02T00:00:00Z" }),
      row({ owner_code: "draft-only", email_arm: "control", gate_rank: 6, ...noDelivery, first_owner_task_started_at: "2026-10-02T00:00:00Z" }),
      row({ owner_code: "assisted", email_arm: "control", gate_rank: null, onboarding_help: "operator" }),
      row({ owner_code: "over-limit", email_arm: "weekly_email", gate_rank: PILOT_GATE_LIMIT + 1 }),
      row({ owner_code: "new", email_arm: "weekly_email", gate_rank: null, enrolled_at: "2026-11-10T00:00:00Z", ...noDelivery }),
    ]);
    const { gate } = report;
    expect(gate.byEmailArm).toEqual([
      { key: "weekly_email", enrolled: 3, firstCompletionOwner: 1, twoQualifyingDeliveries: 1, unknownHistory: 0,
        attemptedWithoutDelivery: 1, noRecordedAttemptOrDelivery: 1,
        withoutOwnerDelivery: { roleEvidenceMissing: 0, otherRoleDelivery: 1, ownerDraftOnly: 0, noRecordedDraftOrDelivery: 1 } },
      { key: "control", enrolled: 2, firstCompletionOwner: 0, twoQualifyingDeliveries: 0, unknownHistory: 1,
        attemptedWithoutDelivery: 2, noRecordedAttemptOrDelivery: 0,
        withoutOwnerDelivery: { roleEvidenceMissing: 1, otherRoleDelivery: 0, ownerDraftOnly: 1, noRecordedDraftOrDelivery: 0 } },
      { key: "not_run", enrolled: 1, firstCompletionOwner: 1, twoQualifyingDeliveries: 0, unknownHistory: 1,
        attemptedWithoutDelivery: 0, noRecordedAttemptOrDelivery: 0,
        withoutOwnerDelivery: { roleEvidenceMissing: 0, otherRoleDelivery: 0, ownerDraftOnly: 0, noRecordedDraftOrDelivery: 0 } },
    ]);
    expect(gate).toMatchObject({ denominator: 6, numerator: 1, firstCompletionOwner: 2, missingHistory: 2,
      attemptedWithoutDelivery: 3, noRecordedAttemptOrDelivery: 1,
      withoutOwnerDelivery: { roleEvidenceMissing: 1, otherRoleDelivery: 1, ownerDraftOnly: 1, noRecordedDraftOrDelivery: 1 } });
    const text = formatPilotText(report);
    expect(text).toContain("Draft attempts and deliveries in the first 30 days can predate assignment.");
    expect(text).toMatch(/control\s+2 owners\s+first 0\/2, two 0\/2, unknown 1\n\s+Delivery role evidence missing\s+1\n\s+Delivery in another role\s+0\n\s+Owner draft attempt only\s+1\n\s+No recorded draft or delivery\s+0/);
    expect(text).not.toContain("withdrawn-control");
  });

  it("counts the photo round trip from the owner's uploads and caption runs, not from deliveries", () => {
    const report = summarize([
      row({ owner_code: "uploaded-only", photo_uploaded: true }),
      row({ owner_code: "approved", photo_uploaded: true, photo_approved: true, first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0 }),
      row({ owner_code: "caption", photo_uploaded: true, photo_approved: true, photo_caption_run: true, photo_caption_then_delivery: true }),
      row({ owner_code: "earlier-delivery-only", photo_caption_run: true }),
      row({ owner_code: "untouched" }),
    ]);
    expect(report.photoRoundTrip).toEqual({ uploaded: 3, rightsApproved: 2, captionWithPhoto: 2, captionThenDelivery: 1 });
    expect(formatPilotText(report)).toContain("PHOTO ROUND TRIP");
  });

  it("prints the per-arm mail facts when the database query supplied them", () => {
    const report = {
      ...summarize([row({ owner_code: "a", email_arm: "control" })]),
      emailExperiment: [{
        arm: "control", owners: 1, optedIn: 1, optedInWithTask: 1, recordedRows: 7, withoutTerminalOutcome: 1,
        sent: 0, held: 1, dead: 0, expired: 0,
        heldByReason: { experiment_control: 1 },
        beforeAssignment: { sent: 1, held: 1, dead: 0, expired: 0, heldByReason: { not_allowlisted: 1 } },
        unknownAssignmentTime: { sent: 0, held: 1, dead: 1, expired: 1, heldByReason: { opted_out: 1 } },
      }],
    };
    const text = formatPilotText(report);
    expect(text).toContain("EMAIL EXPERIMENT");
    expect(text).toContain("control");
    expect(text).toMatch(/control\s+1 owner\s+1 opted in \(1 with a matching task\), 0 sent, 1 held, 0 dead, 0 expired/);
    expect(text).toMatch(/Weekly mail rows\s+7\s+6 with a terminal outcome, 1 without by cutoff/);
    expect(text).toMatch(/experiment_control\s+1 held/);
    expect(text).toMatch(/Before assignment\s+1 sent, 1 held, 0 dead, 0 expired\n\s+not_allowlisted\s+1 held/);
    expect(text).toMatch(/Assignment time unknown\s+0 sent, 1 held, 1 dead, 1 expired\n\s+opted_out\s+1 held/);
    // With no arm data (a unit-level summary), the section simply does not appear.
    expect(formatPilotText(summarize([row()]))).not.toContain("EMAIL EXPERIMENT");
  });

  it("explains a pending gate for empty, ineligible, and early cohorts", () => {
    const empty = summarize([]);
    expect(empty.gate).toMatchObject({ decision: "pending", denominator: 0, rate: null, medianHoursToFirstCompletion: null });
    const emptyText = formatPilotText(empty);
    expect(emptyText).toContain("pending · no enrolments through this cutoff");
    expect(emptyText).toMatch(/Additional eligible enrolments\s+100\s/);
    expect(emptyText).toMatch(/Two qualifying deliveries\s+0\s+rate —/);
    expect(emptyText).toMatch(/Median time to first delivery\s+—\s+no selected owners/);

    const excluded = summarize([row({ onboarding_help: "operator", gate_rank: null })]);
    const excludedText = formatPilotText(excluded);
    expect(excludedText).toContain("pending · no enrolments meet the gate criteria");
    expect(excludedText).toMatch(/Additional eligible enrolments\s+100\s/);
    const early = summarize([row({ enrolled_at: "2026-11-15T00:00:00.000Z", gate_rank: null })]);
    const earlyText = formatPilotText(early);
    expect(earlyText).toContain("pending · 100 more eligible owners need to reach day 30");
    expect(earlyText).toMatch(/Additional eligible enrolments\s+99\s/);

    const noDelivery = summarize([row({ first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0 })]);
    expect(formatPilotText(noDelivery)).toContain("pending · 99 more eligible owners need to reach day 30");
    expect(formatPilotText(noDelivery)).toMatch(/Median time to first delivery\s+—\s+awaiting a first qualifying delivery/);
    expect(formatPilotText(noDelivery)).toMatch(/Two qualifying deliveries\s+0\s+rate 0\.000/);
  });

  it("formats only counts and role status, never a user id, action id or contact detail", () => {
    const text = formatPilotText(summarize([row()]));
    expect(text).toContain("Owner pilot report · pilot-1");
    expect(text).toContain("Selected denominator");
    expect(text).toContain("Two qualifying deliveries");
    expect(text).not.toMatch(/owner_user_id|00000000-|@|action_id/i);
  });
});

describe("pilot report configuration", () => {
  it("requires an explicit cohort and target, parses week and as-of", () => {
    const config = configurePilot(ENV, ["--cohort", "pilot-1", "--week", "2026-W45", "--as-of", AS_OF, "--json"], NOW);
    expect(config).toMatchObject({ cohort: "pilot-1", week: { label: "2026-W45" }, json: true });
    expect(config.asOf).toBe(AS_OF);
  });

  it.each([
    ["2026-11-22T10:00:00.4+08:00", "2026-11-22T02:00:00.400Z"],
    ["2026-11-21T21:00:00.400-05:00", "2026-11-22T02:00:00.400Z"],
    ["2024-02-29T12:34:56Z", "2024-02-29T12:34:56.000Z"],
    ["2026-11-22T00:00:00.000001+08:00", "2026-11-21T16:00:00.000001Z"],
  ])("normalizes the explicit cutoff %s to UTC", (value, expected) => {
    const replayTime = new Date("2026-11-23T00:00:00.000Z");
    const config = configurePilot(ENV, ["--cohort", "pilot-1", "--as-of", value], replayTime);
    expect(config.asOf).toBe(expected);
  });

  it.each([
    "2026-11-22", "2026-11-22T10:00:00", "2026-02-29T10:00:00Z", "2026-02-30T10:00:00+08:00",
    "2026-11-22T24:00:00Z", "2026-11-22T10:00:00+08:60", "2026-11-22T10:00:00.1234567Z", "2026-11-22T10:00:00Z\n",
  ])("refuses an ambiguous, invalid or unrepresentable cutoff %j", (value) => {
    expect(() => configurePilot(ENV, ["--cohort", "pilot-1", "--as-of", value], NOW)).toThrow(ReportError);
  });

  it.each([
    "2026-11-20T12:00:00.000001+08:00",
    "2026-11-20T04:00:00.001Z",
    "2026-11-22T15:59:59.999999Z",
  ])("refuses the future cutoff %s before running the report", (cutoff) => {
    expect(() => configurePilot(ENV, ["--cohort", "pilot-1", "--week", "2026-W47", "--as-of", cutoff], NOW))
      .toThrow(expect.objectContaining({ category: "future_cutoff" }));
  });

  it("accepts a cutoff one microsecond before the current clock", () => {
    const cutoff = "2026-11-20T03:59:59.999999Z";
    expect(configurePilot(ENV, ["--cohort", "pilot-1", "--as-of", cutoff], NOW).asOf).toBe(cutoff);
  });

  it("refuses a missing cohort, malformed cohort, malformed week and unknown argument", () => {
    for (const argv of [[], ["--cohort", "PILOT"], ["--cohort", "pilot-1", "--week", "2026-45"], ["--cohort", "pilot-1", "--wat"]]) {
      expect(() => configurePilot(ENV, argv, NOW)).toThrow(ReportError);
    }
  });

  it("defaults as-of to the requested week end, not the wall clock", () => {
    const defaulted = configurePilot(ENV, ["--cohort", "pilot-1"], NOW);
    expect(defaulted.asOf).toBe("2026-11-15T15:59:59.999999Z");
    const requested = configurePilot(ENV, ["--cohort", "pilot-1", "--week", "2026-W45"], NOW);
    expect(requested.asOf).toBe("2026-11-08T15:59:59.999999Z");
    const inProgress = configurePilot(ENV, ["--cohort", "pilot-1", "--week", "2026-W47"], NOW);
    expect(inProgress.asOf).toBe(NOW.toISOString());
    const preview = configurePilot(ENV, ["--cohort", "pilot-1", "--as-of", AS_OF], NOW);
    expect(preview.asOf).toBe(AS_OF);
  });

  it("refuses a target that does not match the URL", () => {
    expect(() => configurePilot({ ...ENV, VALUE_REPORT_HOST: "ep-other.aws.neon.tech" }, ["--cohort", "pilot-1"], NOW)).toThrow(ReportError);
  });

  it("pins the effective database port and checks it before replay", () => {
    const args = ["--cohort", "pilot-1", "--target-port"];
    expect(configurePilot(ENV, [...args, "5432"], NOW).target.port).toBe(5432);
    const fallback = configurePilot({ ...ENV, PGPORT: "55432" }, [...args, "55432"], NOW);
    expect(fallback.target.port).toBe(55432);
    expect(new URL(fallback.url).port).toBe("55432");
    const explicit = new URL(ENV.DATABASE_URL);
    explicit.port = "55433";
    const withPort = { ...ENV, DATABASE_URL: explicit.href, PGPORT: "55432" };
    expect(configurePilot(withPort, [...args, "55433"], NOW).target.port).toBe(55433);
    expect(() => configurePilot(withPort, [...args, "55432"], NOW)).toThrow(expect.objectContaining({ category: "target" }));
    for (const invalid of ["0", "65536", "5432.5", "5432x"]) {
      expect(() => configurePilot(ENV, [...args, invalid], NOW)).toThrow(expect.objectContaining({ category: "configuration" }));
    }
  });

  it("keeps the database target naming rules used by both replay shells", () => {
    for (const database of ["pilot db", "pilot'db"]) {
      const url = new URL(ENV.DATABASE_URL);
      url.pathname = `/${database}`;
      const env = { ...ENV, DATABASE_URL: url.href, VALUE_REPORT_DATABASE: database };
      expect(() => configurePilot(env, ["--cohort", "pilot-1"], NOW)).toThrow(expect.objectContaining({ category: "configuration" }));
    }
  });

  it("parses a pack directory, and refuses --force or --pack without the other", () => {
    const plain = configurePilot(ENV, ["--cohort", "pilot-1", "--pack", "/tmp/packs"], NOW);
    expect(plain).toMatchObject({ pack: "/tmp/packs", force: false });
    const forced = configurePilot(ENV, ["--cohort", "pilot-1", "--pack", "/tmp/packs", "--force"], NOW);
    expect(forced).toMatchObject({ pack: "/tmp/packs", force: true });
    // Neither half is meaningful alone.
    expect(() => configurePilot(ENV, ["--cohort", "pilot-1", "--force"], NOW)).toThrow(ReportError);
    expect(() => configurePilot(ENV, ["--cohort", "pilot-1", "--pack"], NOW)).toThrow(ReportError);
  });
});

function fakeReportPool(rows: PilotOwnerRow[], database = "smeassistant") {
  const queries: string[] = [];
  const calls = { release: 0, end: 0 };
  const client = {
    async query(sql: string) {
      queries.push(sql.replace(/\s+/g, " ").trim());
      if (sql.includes("current_database()")) return { rows: [{ database }] };
      if (sql === PILOT_MAIL_SQL) return { rows: [{
        arm: "not_run", owners: 1, opted_in: 0, opted_in_with_task: 0, recorded_rows: 0, without_terminal_outcome: 0, holds_by_timing: {}, outcomes: {},
      }] };
      return { rows };
    },
    release() { calls.release += 1; },
  };
  const pool = {
    async connect() { return client; },
    async end() { calls.end += 1; },
  };
  return { connect: () => pool as unknown as Pick<Pool, "connect" | "end">, queries, calls };
}

describe("runPilotReport", () => {
  it("reads from one read-only snapshot, checks the database, then rolls back", async () => {
    const fake = fakeReportPool([row()]);
    const config = configurePilot(ENV, ["--cohort", "pilot-1", "--as-of", AS_OF], NOW);
    const report = await runPilotReport(config, fake.connect);
    expect(fake.queries[0]).toBe("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expect(fake.queries[1]).toContain("current_database()");
    expect(fake.queries.at(-1)).toBe("ROLLBACK");
    expect(report.gate.denominator).toBe(1);
    expect(fake.calls).toEqual({ release: 1, end: 1 });
  });

  it("refuses a different database before collecting the report", async () => {
    const fake = fakeReportPool([row()], "other");
    const config = configurePilot(ENV, ["--cohort", "pilot-1"], NOW);
    await expect(runPilotReport(config, fake.connect)).rejects.toMatchObject({ category: "target" });
  });
});

describe("pilot CSV import", () => {
  const csv = [
    PILOT_ENROLLMENT_HEADERS.join(","),
    'owner-a,11111111-1111-4111-8111-111111111111,hk,2026-10-01T00:00:00.000Z,direct,operator,oauth_verified,whatsapp,ordinary_first',
    'owner-b,22222222-2222-4222-8222-222222222222,tw,2026-10-02T00:00:00.000Z,"partner",none,unknown,line,guided_first',
  ].join("\n");

  it("parses quoted CSV and normalizes the two required identity keys", () => {
    const parsed = parseCsv(csv);
    expect(parsed.headers).toEqual(expect.arrayContaining([...PILOT_ENROLLMENT_HEADERS]));
    expect(parseEnrollmentRows(parsed.rows, { cohort: "pilot-1" })).toHaveLength(2);
  });

  it("normalizes zoned enrolment and rejects rolled-over calendar dates", () => {
    const valid = csv.replace("2026-10-01T00:00:00.000Z", "2026-10-01T08:00:00+08:00");
    expect(parseEnrollmentRows(parseCsv(valid).rows, { cohort: "pilot-1" })[0]?.enrolledAt).toBe("2026-10-01T00:00:00.000Z");
    for (const invalid of ["2026-10-01T08:00:00", "2026-09-31T08:00:00+08:00"]) {
      expect(() => parseEnrollmentRows(parseCsv(valid.replace("2026-10-01T08:00:00+08:00", invalid)).rows, { cohort: "pilot-1" }))
        .toThrow("row 2: enrolled_at");
    }
  });

  it("rejects contact-detail columns and duplicate owner ids across shops", () => {
    const contact = csv.replace("owner_code", "owner_email");
    expect(() => parseCsv(contact)).toThrow("contact_detail_not_allowed");
    const duplicate = csv + "\nowner-c,11111111-1111-4111-8111-111111111111,hk,2026-10-01T00:00:00.000Z,direct,operator,oauth_verified,whatsapp,ordinary_first";
    expect(() => parseEnrollmentRows(parseCsv(duplicate).rows, { cohort: "pilot-1" })).toThrow(/duplicate_owner_user/);
  });

  it("reports physical CSV lines and fixed reasons after blank records", () => {
    const [header, first, second] = csv.split("\n");
    const prefix = `\uFEFF${header}\r\n${first}\r\n\r\n`;
    expect(() => parseCsv(`${prefix}too,few,cells`)).toThrow("row 4: row_width");
    expect(() => parseCsv(`${prefix}\"unclosed`)).toThrow("row 4: csv_quote");
    const parsed = parseCsv(prefix + second!.replace(",tw,", ",unknown-market,"));
    expect(parsed.lineNumbers).toEqual([2, 4]);
    expect(() => parseEnrollmentRows(parsed.rows, { cohort: "pilot-1", lineNumbers: parsed.lineNumbers })).toThrow("row 4: market");
    expect(formatPilotImportError(new Error("row 4: detail that must stay private"))).toBe("import_failed");
    expect(formatPilotImportError(new ReportError("target"))).toBe("target");
  });

  it("rejects trailing characters or a second quoted segment in the same field", () => {
    const [header, first, second] = csv.split("\n");
    for (const malformedMarket of ['"t"w', '""tw', '"" "tw"']) {
      const malformed = second!.replace(",tw,", `,${malformedMarket},`);
      expect(() => parseCsv(`\uFEFF${header}\r\n${first}\r\n\r\n${malformed}`)).toThrow("row 4: csv_quote");
    }
  });

  it("accepts doubled quotes and commas in quoted cells with surrounding whitespace", () => {
    const [header, first] = csv.split("\n");
    const parsed = parseCsv(`\uFEFF${header},import_batch\r\n${first!.replace(",hk,", ',  "hk" \t,')},"October, batch ""A"""  \r\n`);
    expect(parsed.lineNumbers).toEqual([2]);
    expect(parseEnrollmentRows(parsed.rows, { cohort: "pilot-1" })[0]).toMatchObject({
      market: "hk", importBatch: 'October, batch "A"',
    });
  });

  it("distinguishes omitted enrolment status from an explicit active or withdrawn status", () => {
    const [header, first] = csv.split("\n");
    const parseStatus = (value?: string) => {
      const input = value === undefined ? `${header}\n${first}` : `${header},status\n${first},${value}`;
      return parseEnrollmentRows(parseCsv(input).rows, { cohort: "pilot-1" })[0]?.status;
    };
    expect(parseStatus()).toBeNull();
    expect(parseStatus("")).toBeNull();
    expect(parseStatus("active")).toBe("active");
    expect(parseStatus("withdrawn")).toBe("withdrawn");
    expect(() => parseStatus("pending")).toThrow("row 2: status");
  });

  it("distinguishes omitted arm values from explicit assignments and rejects unknown arms", () => {
    const parsed = parseEnrollmentRows(parseCsv(csv).rows, { cohort: "pilot-1" });
    expect(parsed.map(row => row.emailArm)).toEqual([null, null]);

    const withArm = [
      `${PILOT_ENROLLMENT_HEADERS.join(",")},email_arm`,
      "owner-a,11111111-1111-4111-8111-111111111111,hk,2026-10-01T00:00:00.000Z,direct,operator,oauth_verified,whatsapp,ordinary_first,control",
      "owner-b,22222222-2222-4222-8222-222222222222,tw,2026-10-02T00:00:00.000Z,partner,none,unknown,line,guided_first,weekly_email",
    ].join("\n");
    expect(parseEnrollmentRows(parseCsv(withArm).rows, { cohort: "pilot-1" }).map(row => row.emailArm)).toEqual(["control", "weekly_email"]);

    const blankAndExplicit = withArm.replace("ordinary_first,control", "ordinary_first,").replace("guided_first,weekly_email", "guided_first,not_run");
    expect(parseEnrollmentRows(parseCsv(blankAndExplicit).rows, { cohort: "pilot-1" }).map(row => row.emailArm)).toEqual([null, "not_run"]);
    const badArm = withArm.replace("ordinary_first,control", "ordinary_first,email_me");
    expect(() => parseEnrollmentRows(parseCsv(badArm).rows, { cohort: "pilot-1" })).toThrow(/email_arm/);
  });

  it("defaults to a dry run and accepts --apply", () => {
    expect(configureImport(ENV, ["--cohort", "pilot-1", "--file", "owners.csv"]).apply).toBe(false);
    expect(configureImport(ENV, ["--cohort", "pilot-1", "--file", "owners.csv", "--apply"]).apply).toBe(true);
    expect(configureImport(ENV, ["--cohort", "pilot-1", "--file", "owners.csv", "--preview"])).toMatchObject({ apply: false, preview: true });
    expect(() => configureImport(ENV, ["--cohort", "pilot-1", "--file", "owners.csv", "--apply", "--preview"])).toThrow("preview_requires_dry_run");
  });

  it("validates a dry run in a read-only transaction without writing", async () => {
    const queries: string[] = [];
    const client = {
      async query(sql: string) {
        queries.push(sql.trim());
        if (sql.includes("EXISTS")) return { rows: [{ verified: true }] };
        return { rows: [] };
      },
      release() {},
    };
    const pool = { async connect() { return client; }, async end() {} };
    const rows = parseEnrollmentRows(parseCsv(csv).rows, { cohort: "pilot-1" });
    const preview = await importEnrollments(pool as unknown as Pick<Pool, "connect" | "end">, rows, false, { preview: true });
    expect(preview.rows).toMatchObject([
      { ownerCode: "owner-a", gateCriteria: "assisted_or_unverified" },
      { ownerCode: "owner-b", gateCriteria: "non_hk" },
    ]);
    expect(queries[0]).toBe("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expect(queries.at(-1)).toBe("ROLLBACK");
    expect(queries.some(query => query.includes("INSERT INTO public.owner_pilot_enrollments"))).toBe(false);
  });

  it.each([false, true])("checks the connected database before reading or locking enrolments (apply=%s)", async (apply) => {
    const queries: string[] = [];
    let released = false;
    const client = {
      async query(sql: string) {
        queries.push(sql.trim());
        if (sql.includes("current_database()")) return { rows: [{ database: "another-database" }] };
        return { rows: [] };
      },
      release() { released = true; },
    };
    const pool = { async connect() { return client; }, async end() {} };
    const rows = parseEnrollmentRows(parseCsv(csv).rows, { cohort: "pilot-1" });
    await expect(importEnrollments(pool as unknown as Pick<Pool, "connect" | "end">, rows, apply, {
      expectedDatabase: "smeassistant", preview: !apply,
    })).rejects.toMatchObject({ category: "target" });
    expect(queries).toEqual([
      apply ? "BEGIN ISOLATION LEVEL READ COMMITTED" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      "SELECT current_database() AS database",
      "ROLLBACK",
    ]);
    expect(released).toBe(true);
  });

  it("applies the upsert inside one transaction", async () => {
    const queries: string[] = [];
    const client = {
      async query(sql: string) {
        queries.push(sql.trim());
        if (sql.includes("EXISTS")) return { rows: [{ verified: true }] };
        if (sql.includes("INSERT INTO public.owner_pilot_enrollments")) return { rows: [{ inserted: true, changed: false }] };
        return { rows: [] };
      },
      release() {},
    };
    const pool = { async connect() { return client; }, async end() {} };
    const result = await importEnrollments(pool as unknown as Pick<Pool, "connect" | "end">, parseEnrollmentRows(parseCsv(csv).rows, { cohort: "pilot-1" }), true);
    expect(result.created).toBe(2);
    expect(queries[0]).toBe("BEGIN ISOLATION LEVEL READ COMMITTED");
    expect(queries[1]).toContain("pg_advisory_xact_lock");
    expect(queries.at(-1)).toBe("COMMIT");
  });

  it("treats an unchanged re-import as idempotent and does not update it", async () => {
    const queries: string[] = [];
    const existing = {
      owner_code: "owner-a",
      market: "hk",
      enrolled_at: "2026-10-01 00:00:00+00",
      status: "active",
      acquisition_source: "direct",
      onboarding_help: "operator",
      ownership_claim: "oauth_verified",
      contact_channel: "whatsapp",
      experiment_order: "ordinary_first",
      import_batch: null,
    };
    const client = {
      async query(sql: string) {
        queries.push(sql.trim());
        if (sql.includes("SELECT owner_code, market")) return { rows: [existing] };
        if (sql.includes("EXISTS")) return { rows: [{ verified: true }] };
        return { rows: [] };
      },
      release() {},
    };
    const pool = { async connect() { return client; }, async end() {} };
    const rows = parseEnrollmentRows(parseCsv(csv).rows.slice(0, 1), { cohort: "pilot-1" });
    const result = await importEnrollments(pool as unknown as Pick<Pool, "connect" | "end">, rows, true);
    expect(result).toMatchObject({ created: 0, updated: 0, unchanged: 1 });
    expect(queries.some(query => query.startsWith("UPDATE public.owner_pilot_enrollments"))).toBe(false);
  });

  it("freezes the gate-defining columns on re-import", async () => {
    const existing = {
      owner_code: "owner-a",
      market: "hk",
      enrolled_at: "2026-10-01 00:00:00+00",
      status: "active",
      acquisition_source: "direct",
      onboarding_help: "operator",
      ownership_claim: "oauth_verified",
      contact_channel: "whatsapp",
      experiment_order: "ordinary_first",
      import_batch: null,
    };
    const client = {
      async query(sql: string) {
        if (sql.includes("SELECT owner_code, market")) return { rows: [existing] };
        return { rows: [] };
      },
      release() {},
    };
    const pool = { async connect() { return client; }, async end() {} };
    const rows = parseEnrollmentRows(parseCsv(csv).rows.slice(0, 1), { cohort: "pilot-1" });
    rows[0]!.onboardingHelp = "none";
    await expect(importEnrollments(pool as unknown as Pick<Pool, "connect" | "end">, rows, false)).rejects.toThrow("gate_definition_frozen");
  });

  it("allows a withdrawal without re-verifying a revoked owner", async () => {
    const queries: string[] = [];
    const existing = {
      owner_code: "owner-a",
      market: "hk",
      enrolled_at: "2026-10-01 00:00:00+00",
      status: "active",
      acquisition_source: "direct",
      onboarding_help: "operator",
      ownership_claim: "oauth_verified",
      contact_channel: "whatsapp",
      experiment_order: "ordinary_first",
      import_batch: null,
    };
    const client = {
      async query(sql: string) {
        queries.push(sql.trim());
        if (sql.includes("SELECT owner_code, market")) return { rows: [existing] };
        if (sql.includes("EXISTS")) return { rows: [{ verified: false }] };
        return { rows: [] };
      },
      release() {},
    };
    const pool = { async connect() { return client; }, async end() {} };
    const rows = parseEnrollmentRows(parseCsv(csv).rows.slice(0, 1), { cohort: "pilot-1" });
    rows[0]!.status = "withdrawn";
    const preview = await importEnrollments(pool as unknown as Pick<Pool, "connect" | "end">, rows, false, { preview: true });
    expect(preview.rows).toMatchObject([{ ownerCode: "owner-a", outcome: "updated", previousStatus: "active", status: "withdrawn" }]);
    expect(queries.some(query => query.startsWith("UPDATE public.owner_pilot_enrollments"))).toBe(false);
    const result = await importEnrollments(pool as unknown as Pick<Pool, "connect" | "end">, rows, true);
    expect(result.updated).toBe(1);
    expect(queries.some(query => query.startsWith("UPDATE public.owner_pilot_enrollments"))).toBe(true);
  });

  it("verifies accepted owner membership in the enrolment market", async () => {
    const values: unknown[][] = [];
    const client = {
      async query(sql: string, params: unknown[] = []) {
        values.push(params);
        if (sql.includes("EXISTS")) return { rows: [{ verified: true }] };
        return { rows: [] };
      },
      release() {},
    };
    const pool = { async connect() { return client; }, async end() {} };
    const rows = parseEnrollmentRows(parseCsv(csv).rows, { cohort: "pilot-1" });
    await importEnrollments(pool as unknown as Pick<Pool, "connect" | "end">, rows, false);
    const verification = values.filter(params => params.length === 2 && typeof params[0] === "string");
    expect(verification.some(params => params[1] === "hk")).toBe(true);
    expect(verification.some(params => params[1] === "tw")).toBe(true);
  });
});

