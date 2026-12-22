import { describe, expect, it } from "vitest";
import { parsePilotAiReconcileArgs } from "./pilot-ai-reconcile";

describe("pilot AI reconciliation operator command arguments", () => {
  const valid = ["--statement", "incident/statement.json", "--signature", "incident/signature.bin"];

  it("requires both evidence paths and defaults to a dry run", () => {
    expect(parsePilotAiReconcileArgs(valid)).toEqual({
      statement: "incident/statement.json", signature: "incident/signature.bin", apply: false,
    });
    expect(parsePilotAiReconcileArgs([...valid, "--apply"])).toMatchObject({ apply: true });
    expect(parsePilotAiReconcileArgs(["--help"])).toEqual({ help: true });
  });

  it("rejects missing, duplicate, unknown, or unflagged values", () => {
    for (const args of [
      ["--statement", "a"],
      [...valid, "--apply", "--apply"],
      [...valid, "--force"],
      ["--statement", "--signature", "sig"],
      ["--statement", "a", "--statement", "b", "--signature", "s"],
      ["--statement", "a".repeat(1025), "--signature", "s"],
    ]) expect(() => parsePilotAiReconcileArgs(args)).toThrow("invalid_arguments");
  });
});
