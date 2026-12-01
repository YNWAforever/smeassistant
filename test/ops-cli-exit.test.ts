import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

/**
 * A4: the exit code is the interface an alert is wired to, so it is proven on
 * real processes, not only on the mapping function. These runs never touch a
 * database — they exercise the "could not judge" path, which must be 2 and not
 * be mistaken for a finding (1) or a pass (0).
 */
function run(script: string, args: string[], env: Record<string, string | undefined> = {}) {
  const result = spawnSync(process.execPath, ["--import", "tsx", script, ...args], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: undefined, ...env } as NodeJS.ProcessEnv,
    encoding: "utf8",
    timeout: 120_000,
    windowsHide: true,
  });
  return { status: result.status, output: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
}

describe("ops command exit codes", () => {
  it("returns 2 and usage for a missing target, never a pass", () => {
    const status = run("scripts/ops/status.ts", ["--host", "127.0.0.1", "--database", "db", "--period", "2026-11"]);
    expect(status.status).toBe(2);
    expect(status.output).toContain("Nothing was written");
  }, 120_000);

  it("returns 2 when the URL points somewhere else", () => {
    const status = run("scripts/ops/status.ts", ["--host", "127.0.0.1", "--database", "db", "--period", "2026-11"], {
      DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:6543/other_db",
    });
    expect(status.status).toBe(2);
  }, 120_000);

  it("returns 2 for an invalid period, so a typo cannot read as clear", () => {
    const allowances = run("scripts/ops/check-allowances.ts", ["--host", "127.0.0.1", "--database", "db", "--period", "2026-13"], {
      DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:6543/db",
    });
    expect(allowances.status).toBe(2);
  }, 120_000);

  it("returns 2 for run health without a usable target", () => {
    const health = run("scripts/ops/check-run-health.ts", []);
    expect(health.status).toBe(2);
    expect(health.output).toContain("Usage");
  }, 120_000);
});
