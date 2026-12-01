import { describe, expect, it } from "vitest";

import type { AllowanceHealth } from "../../lib/ops/allowance-health";
import type { RunHealth } from "../../lib/ops/run-health";
import { combineStatus, configureStatus, runStatus, type StatusConfig } from "./status";

const url = new URL("postgres://fixture:placeholder@127.0.0.1:6543/expected_db");

function runHealth(overrides: Partial<RunHealth> = {}): RunHealth {
  return { status: "clear", deadMail: 0, retryingMail: 0, wedgedMail: 0, stuckRuns: 0, oldestDeadMailHours: null, findings: [], ...overrides };
}

function allowance(overrides: Partial<AllowanceHealth> = {}): AllowanceHealth {
  return { status: "clear", checked: 12, overAllowance: 0, allowanceDrift: 0, findings: [], ...overrides };
}

const config: StatusConfig = { url, host: "127.0.0.1", database: "expected_db", period: "2026-11" };

describe("combineStatus", () => {
  it("is clear only when both checks are clear", async () => {
    const verdict = combineStatus(runHealth(), allowance());
    expect(verdict).toMatchObject({ status: "clear", attention: 0 });
    expect(verdict.lines[0]).toContain("run health: clear");
    expect(verdict.lines[1]).toContain("allowances: clear");
  });

  it("is attention when either check is, and carries both findings", () => {
    const verdict = combineStatus(runHealth({ status: "attention", deadMail: 2, findings: ["2 mail rows are dead"] }), allowance());
    expect(verdict.status).toBe("attention");
    expect(verdict.attention).toBe(1);
    expect(verdict.lines).toContain("  - 2 mail rows are dead");
  });

  it("counts both checks when both need attention", () => {
    const verdict = combineStatus(
      runHealth({ status: "attention", findings: ["run finding"] }),
      allowance({ status: "attention", overAllowance: 1, findings: ["allowance finding"] }),
    );
    expect(verdict).toMatchObject({ status: "attention", attention: 2 });
    expect(verdict.lines).toEqual(expect.arrayContaining(["  - run finding", "  - allowance finding"]));
  });
});

describe("configureStatus", () => {
  it("refuses a missing period or mismatched target", () => {
    const env = { DATABASE_URL: "postgres://fixture:placeholder@127.0.0.1:6543/expected_db" };
    expect(() => configureStatus(env, ["--host", "127.0.0.1", "--database", "expected_db"])).toThrow();
    expect(() => configureStatus(env, ["--host", "127.0.0.1", "--database", "other_db", "--period", "2026-11"])).toThrow();
    expect(configureStatus(env, ["--host", "127.0.0.1", "--database", "expected_db", "--period", "2026-11"])).toMatchObject({
      database: "expected_db",
      period: "2026-11",
    });
  });
});

describe("runStatus", () => {
  it("passes the same target to both checks and merges their verdicts", async () => {
    const seen = { health: "", allowance: "" };
    const verdict = await runStatus(config, {
      runHealth: async input => {
        seen.health = `${input.host}/${input.database}`;
        return runHealth({ status: "attention", findings: ["wedged outbox"] });
      },
      allowance: async input => {
        seen.allowance = `${input.host}/${input.database}/${input.period}`;
        return allowance();
      },
    });
    expect(seen.health).toBe("127.0.0.1/expected_db");
    expect(seen.allowance).toBe("127.0.0.1/expected_db/2026-11");
    expect(verdict.status).toBe("attention");
  });
});
