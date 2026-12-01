import { describe, expect, it } from "vitest";

import { exitCodeFor, OPS_EXIT } from "./exit-code";

describe("ops exit codes", () => {
  it("maps a clear verdict to success and attention to a finding", () => {
    expect(exitCodeFor("clear")).toBe(OPS_EXIT.clear);
    expect(exitCodeFor("attention")).toBe(OPS_EXIT.attention);
  });

  it("keeps the three codes distinct so an error cannot read as clear", () => {
    const codes = new Set([OPS_EXIT.clear, OPS_EXIT.attention, OPS_EXIT.error]);
    expect(codes.size).toBe(3);
    expect(OPS_EXIT.error).not.toBe(OPS_EXIT.clear);
  });
});
