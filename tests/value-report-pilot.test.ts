import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { configurePilot, runPilotReport } from "../scripts/report/pilot";
import { formatPilotText } from "../scripts/report/pilot-format";
import {
  PILOT_GATE_LIMIT,
  PILOT_LIMITATIONS,
  summarizePilotRows,
  type PilotOwnerRow,
} from "../scripts/report/pilot-queries";
import { parseIsoWeek } from "../scripts/report/week";
import { ReportError } from "../scripts/report/value";
import {
  configureImport,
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
    expect(summarize(cohort(99, 40)).gate.decision).toBe("pending");
    expect(summarize(cohort(100, 39)).gate.decision).toBe("missed");
    expect(summarize(cohort(100, 40)).gate.decision).toBe("met");
  });

  it("makes the first 100 cap explicit and reports owners outside the cap", () => {
    const owners = Array.from({ length: PILOT_GATE_LIMIT + 1 }, (_, index) => row({ owner_code: `owner-${index}`, gate_rank: index + 1 }));
    const report = summarize(owners);
    expect(report.gate).toMatchObject({ selected: PILOT_GATE_LIMIT, denominator: PILOT_GATE_LIMIT, eligibleBeforeLimit: PILOT_GATE_LIMIT + 1 });
    expect(report.gate.exclusions.outsideFirst100).toBe(1);
  });

  it("does not put assisted, unknown-claim, non-HK or young owners in the gate", () => {
    const report = summarize([
      row({ owner_code: "independent", gate_rank: 1 }),
      row({ owner_code: "assisted", gate_rank: null, onboarding_help: "operator" }),
      row({ owner_code: "claimed-contact", gate_rank: null, ownership_claim: "contact_preference" }),
      row({ owner_code: "tw", gate_rank: null, market: "tw" }),
      row({ owner_code: "young", gate_rank: null, enrolled_at: "2026-11-10T00:00:00.000Z" }),
    ]);
    expect(report.gate).toMatchObject({ selected: 1, denominator: 1, numerator: 1 });
    expect(report.rollup.enrolled).toBe(5);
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

  it("counts the photo round trip from the owner's uploads and caption runs, not from deliveries", () => {
    const report = summarize([
      row({ owner_code: "uploaded-only", photo_uploaded: true }),
      row({ owner_code: "approved", photo_uploaded: true, photo_approved: true, first_completion_at: null, second_completion_at: null, known_owner_completion_count: 0 }),
      row({ owner_code: "caption", photo_uploaded: true, photo_approved: true, photo_caption_run: true }),
      row({ owner_code: "untouched" }),
    ]);
    expect(report.photoRoundTrip).toEqual({ uploaded: 3, rightsApproved: 2, captionWithPhoto: 1, captionThenDelivery: 1 });
    expect(formatPilotText(report)).toContain("PHOTO ROUND TRIP");
  });

  it("prints the per-arm mail facts when the database query supplied them", () => {
    const report = {
      ...summarize([row({ owner_code: "a", email_arm: "control" })]),
      emailExperiment: [{ arm: "control", owners: 1, optedIn: 1, sent: 0, held: 1 }],
    };
    const text = formatPilotText(report);
    expect(text).toContain("EMAIL EXPERIMENT");
    expect(text).toContain("control");
    expect(text).toContain("1 opted in, 0 sent, 1 held");
    // With no arm data (a unit-level summary), the section simply does not appear.
    expect(formatPilotText(summarize([row()]))).not.toContain("EMAIL EXPERIMENT");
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
    expect(config.asOf.toISOString()).toBe(AS_OF);
  });

  it("refuses a missing cohort, malformed cohort, malformed week and unknown argument", () => {
    for (const argv of [[], ["--cohort", "PILOT"], ["--cohort", "pilot-1", "--week", "2026-45"], ["--cohort", "pilot-1", "--wat"]]) {
      expect(() => configurePilot(ENV, argv, NOW)).toThrow(ReportError);
    }
  });

  it("defaults as-of to the requested week end, not the wall clock", () => {
    const defaulted = configurePilot(ENV, ["--cohort", "pilot-1"], NOW);
    expect(defaulted.asOf.getTime()).toBe(parseIsoWeek("2026-W46").end.getTime() - 1);
    const requested = configurePilot(ENV, ["--cohort", "pilot-1", "--week", "2026-W45"], NOW);
    expect(requested.asOf.getTime()).toBe(parseIsoWeek("2026-W45").end.getTime() - 1);
    const inProgress = configurePilot(ENV, ["--cohort", "pilot-1", "--week", "2026-W47"], NOW);
    expect(inProgress.asOf.getTime()).toBe(NOW.getTime());
    const preview = configurePilot(ENV, ["--cohort", "pilot-1", "--as-of", AS_OF], NOW);
    expect(preview.asOf.toISOString()).toBe(AS_OF);
  });

  it("refuses a target that does not match the URL", () => {
    expect(() => configurePilot({ ...ENV, VALUE_REPORT_HOST: "ep-other.aws.neon.tech" }, ["--cohort", "pilot-1"], NOW)).toThrow(ReportError);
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
  it("reads in a read-only transaction, checks the database, then rolls back", async () => {
    const fake = fakeReportPool([row()]);
    const config = configurePilot(ENV, ["--cohort", "pilot-1", "--as-of", AS_OF], NOW);
    const report = await runPilotReport(config, fake.connect);
    expect(fake.queries[0]).toBe("BEGIN TRANSACTION READ ONLY");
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

  it("rejects contact-detail columns and duplicate owner ids across shops", () => {
    const contact = csv.replace("owner_code", "owner_email");
    expect(() => parseCsv(contact)).toThrow("contact_detail_not_allowed");
    const duplicate = csv + "\nowner-c,11111111-1111-4111-8111-111111111111,hk,2026-10-01T00:00:00.000Z,direct,operator,oauth_verified,whatsapp,ordinary_first";
    expect(() => parseEnrollmentRows(parseCsv(duplicate).rows, { cohort: "pilot-1" })).toThrow(/duplicate_owner_user/);
  });

  it("keeps the email arm optional, defaults it to not_run and refuses an unknown arm", () => {
    const parsed = parseEnrollmentRows(parseCsv(csv).rows, { cohort: "pilot-1" });
    // A file written before the experiment still imports; nobody is guessed into an arm.
    expect(parsed.map(row => row.emailArm)).toEqual(["not_run", "not_run"]);

    const withArm = [
      `${PILOT_ENROLLMENT_HEADERS.join(",")},email_arm`,
      "owner-a,11111111-1111-4111-8111-111111111111,hk,2026-10-01T00:00:00.000Z,direct,operator,oauth_verified,whatsapp,ordinary_first,control",
      "owner-b,22222222-2222-4222-8222-222222222222,tw,2026-10-02T00:00:00.000Z,partner,none,unknown,line,guided_first,weekly_email",
    ].join("\n");
    expect(parseEnrollmentRows(parseCsv(withArm).rows, { cohort: "pilot-1" }).map(row => row.emailArm)).toEqual(["control", "weekly_email"]);

    const badArm = withArm.replace("ordinary_first,control", "ordinary_first,email_me");
    expect(() => parseEnrollmentRows(parseCsv(badArm).rows, { cohort: "pilot-1" })).toThrow(/email_arm/);
  });

  it("defaults to a dry run and accepts --apply", () => {
    expect(configureImport(ENV, ["--cohort", "pilot-1", "--file", "owners.csv"]).apply).toBe(false);
    expect(configureImport(ENV, ["--cohort", "pilot-1", "--file", "owners.csv", "--apply"]).apply).toBe(true);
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
    await importEnrollments(pool as unknown as Pick<Pool, "connect" | "end">, parseEnrollmentRows(parseCsv(csv).rows, { cohort: "pilot-1" }), false);
    expect(queries[0]).toBe("BEGIN TRANSACTION READ ONLY");
    expect(queries.at(-1)).toBe("ROLLBACK");
    expect(queries.some(query => query.includes("INSERT INTO public.owner_pilot_enrollments"))).toBe(false);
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
    expect(queries[0]).toBe("BEGIN");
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

