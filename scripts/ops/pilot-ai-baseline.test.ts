import { describe, expect, it, vi } from "vitest";
import { parsePilotAiBaselineArgs, runPilotAiBaseline } from "./pilot-ai-baseline";

const valid = [
  "--budget-id", "clean-pilot",
  "--expected-count", "5",
  "--evidence-digest", "a".repeat(64),
  "--operator-code", "OP-01",
];

describe("pilot AI baseline operator command", () => {
  it("parses the required paused-handoff arguments and rejects invalid values", () => {
    expect(parsePilotAiBaselineArgs(valid).options).toEqual({
      budgetId: "clean-pilot", expectedCount: 5, evidenceDigest: "a".repeat(64), operatorCode: "OP-01",
    });
    expect(() => parsePilotAiBaselineArgs(["--budget-id", "clean-pilot"])).toThrow("invalid_arguments");
    expect(() => parsePilotAiBaselineArgs([...valid.slice(0, 3), "21", ...valid.slice(4)])).toThrow("invalid_arguments");
    expect(() => parsePilotAiBaselineArgs([...valid.slice(0, 5), "not-a-digest", ...valid.slice(6)])).toThrow("invalid_arguments");
  });

  it("refuses without a database URL or valid arguments", async () => {
    const lines: string[] = [];
    expect(await runPilotAiBaseline(valid, { env: {}, log: line => lines.push(line) })).toBe(2);
    expect(JSON.parse(lines[0])).toEqual({ recorded: false, reason: "paused_state_not_confirmed" });
    expect(await runPilotAiBaseline(valid, { env: { AI_DRAFTS_PAUSED: "true" }, log: line => lines.push(line) })).toBe(2);
    expect(JSON.parse(lines[1])).toEqual({ recorded: false, reason: "missing_database_url" });
    expect(await runPilotAiBaseline(["--bad"], { env: { AI_DRAFTS_PAUSED: "true", DATABASE_URL: "postgres://secret" }, log: line => lines.push(line) })).toBe(2);
    expect(JSON.parse(lines[2])).toEqual({ recorded: false, reason: "invalid_arguments" });
    expect(lines.join("\n")).not.toContain("postgres://secret");
  });

  it("records once and prints only a redacted digest, count and result", async () => {
    const lines: string[] = [];
    const record = vi.fn(async () => ({ ok: true as const }));
    expect(await runPilotAiBaseline(valid, { env: { AI_DRAFTS_PAUSED: "true", DATABASE_URL: "postgres://secret", OPENCODE_API_KEY: "never-print" }, log: line => lines.push(line), record })).toBe(0);
    expect(record).toHaveBeenCalledWith({
      bucketKey: "studio-preview-ai:clean-pilot", expectedCount: 5, evidenceDigest: "a".repeat(64), operatorCode: "OP-01",
    });
    const output = JSON.parse(lines[0]);
    expect(output).toMatchObject({ startingCount: 5, recorded: true });
    expect(output.bucketDigest).toMatch(/^[0-9a-f]{16}$/);
    expect(lines.join("\n")).not.toMatch(/postgres:\/\/|never-print|a{64}/);
    const refusal: string[] = [];
    expect(await runPilotAiBaseline(valid, { env: { AI_DRAFTS_PAUSED: "true" }, log: line => refusal.push(line), record: async () => ({ ok: false, reason: "count_mismatch" }) })).toBe(1);
    expect(JSON.parse(refusal[0])).toMatchObject({ recorded: false, reason: "count_mismatch" });
  });
});
