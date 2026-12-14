import { describe, expect, it } from "vitest";
import { MCP_FLAG_VARIABLE, mcpServerEnabled } from "./flag";

describe("mcpServerEnabled", () => {
  it("is on only for the exact string true", () => {
    expect(MCP_FLAG_VARIABLE).toBe("MCP_SERVER_ENABLED");
    expect(mcpServerEnabled({ MCP_SERVER_ENABLED: "true" })).toBe(true);
    for (const value of ["", "false", "TRUE", "True", "1", " true", "true ", "yes", undefined]) {
      expect(mcpServerEnabled({ MCP_SERVER_ENABLED: value })).toBe(false);
    }
    expect(mcpServerEnabled({})).toBe(false);
  });
});
