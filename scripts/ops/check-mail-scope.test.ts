import { expect, it } from "vitest";
import { MAIL_TEMPLATES_VERSION } from "../../lib/mail/availability";
import { checkMailMode, compareMailScope } from "./check-mail-scope";

const approved = "\uFEFF Staff-A@example.test \r\nstaff-b@example.test\nSTAFF-A@example.test\n";

it("compares the same distinct recipients across case, whitespace and order", () => {
  expect(compareMailScope(approved, " staff-b@example.test , STAFF-A@example.test, staff-b@example.test ")).toEqual({
    status: "matches", approvedRecipients: 2, configuredRecipients: 2, missingApprovedRecipients: 0, extraConfiguredRecipients: 0,
  });
});

it("counts missing and extra addresses even when the list sizes match", () => {
  expect(compareMailScope(approved, "staff-a@example.test,staff-c@example.test")).toEqual({
    status: "mismatch", approvedRecipients: 2, configuredRecipients: 2, missingApprovedRecipients: 1, extraConfiguredRecipients: 1,
  });
});

it.each([undefined, "", " , ,, \n"])("flags an unrestricted runtime value %j", configured => {
  expect(compareMailScope(approved, configured)).toEqual({ status: "unrestricted", approvedRecipients: 2, configuredRecipients: null });
});

it("rejects an empty approved scope", () => {
  expect(compareMailScope("\r\n , ", "staff-a@example.test")).toEqual({ status: "approved_list_empty" });
});

const openMail = {
  APPLICATION_MAIL_APPROVED: MAIL_TEMPLATES_VERSION,
  RESEND_API_KEY: "fixture-provider-key",
  REPORT_EMAIL_FROM: "kinnso@example.test",
  APP_ORIGIN: "https://app.example.test",
  MAIL_UNSUBSCRIBE_SECRET: "x".repeat(32),
};

it("checks that both weekly enqueue and shared delivery are paused", () => {
  expect(checkMailMode({ kind: "paused" }, { MAIL_PAUSED: "true" })).toMatchObject({
    status: "matches", mailPaused: true, weeklyEnqueueEnabled: false,
  });
  expect(checkMailMode({ kind: "paused" }, { MAIL_PAUSED: "true", WEEKLY_TASK_MAIL_ENABLED: " 1 " })).toMatchObject({
    status: "mode_mismatch", mailPaused: true, weeklyEnqueueEnabled: true,
  });
  expect(checkMailMode({ kind: "paused" }, {})).toMatchObject({ status: "mode_mismatch", mailPaused: false });
});

it("checks the configured pause switches without treating typos as intentional pauses", () => {
  expect(checkMailMode({ kind: "paused" }, { MAIL_PAUSED: "yes" })).toMatchObject({
    status: "invalid_pause_configuration", pauseVariable: "MAIL_PAUSED",
  });
  expect(checkMailMode({ kind: "drain-only" }, { ...openMail, SCANS_PAUSED: "false" })).toMatchObject({
    status: "invalid_pause_configuration", pauseVariable: "SCANS_PAUSED",
  });
});

it("requires the shared sender to be open while the weekly enqueue flag is off for drain-only", () => {
  expect(checkMailMode({ kind: "drain-only" }, openMail)).toMatchObject({
    status: "matches", mailPaused: false, weeklyEnqueueEnabled: false, mailAvailability: { open: true },
  });
  expect(checkMailMode({ kind: "drain-only" }, { ...openMail, MAIL_PAUSED: "true" })).toMatchObject({ status: "mode_mismatch", mailPaused: true });
  expect(checkMailMode({ kind: "drain-only" }, { ...openMail, WEEKLY_TASK_MAIL_ENABLED: "1" })).toMatchObject({
    status: "mode_mismatch", weeklyEnqueueEnabled: true,
  });
  expect(checkMailMode({ kind: "drain-only" }, { ...openMail, APPLICATION_MAIL_APPROVED: undefined })).toMatchObject({
    status: "mode_mismatch", mailAvailability: { open: false, reason: "mail_unapproved" },
  });
  expect(checkMailMode({ kind: "drain-only" }, { ...openMail, RESEND_API_KEY: undefined })).toMatchObject({
    status: "mode_mismatch", mailAvailability: { open: false, reason: "provider_unconfigured" },
  });
});

it.each([
  ["2026-12-28T00:59:59.999999Z", false],
  ["2026-12-28T01:00:00.000Z", true],
  ["2026-12-28T01:59:59.999999Z", true],
  ["2026-12-28T02:00:00.000Z", false],
])("checks the named week and Monday enqueue boundary at %s", (at, isOpen) => {
  const env = { ...openMail, WEEKLY_TASK_MAIL_ENABLED: " 1 " };
  expect(checkMailMode({ kind: "weekly-window", at }, env)).toMatchObject({
    status: isOpen ? "matches" : "mode_mismatch",
    expectedMode: "weekly-window",
    checkedAt: at,
    week: "2026-W53",
    enqueueWindowOpen: isOpen,
    weekExpiresAt: "2027-01-03T16:00:00.000Z",
  });
});

it("checks the sender and weekly flag even when the proposed time is within the window", () => {
  const mode = { kind: "weekly-window", at: "2027-01-04T01:00:00.000Z" } as const;
  expect(checkMailMode(mode, openMail)).toMatchObject({ status: "mode_mismatch", weeklyEnqueueEnabled: false, enqueueWindowOpen: true });
  const enabled = { ...openMail, WEEKLY_TASK_MAIL_ENABLED: "1" };
  expect(checkMailMode(mode, { ...enabled, MAIL_PAUSED: "true" })).toMatchObject({ status: "mode_mismatch", mailPaused: true });
  expect(checkMailMode(mode, { ...enabled, RESEND_API_KEY: undefined })).toMatchObject({
    status: "mode_mismatch", mailAvailability: { open: false, reason: "provider_unconfigured" },
  });
});
