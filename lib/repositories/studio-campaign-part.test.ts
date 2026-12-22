import { describe, expect, it } from "vitest";
import { parseStudioParts } from "./studio";

describe("persisted campaign references", () => {
  it("keeps reference IDs only and drops malformed links", () => {
    const marker = {
      kind: "campaign",
      requestId: "10000000-0000-4000-a000-000000000001",
      runId: "10000000-0000-4000-a000-000000000002",
      actionId: "10000000-0000-4000-a000-000000000003",
    };
    expect(parseStudioParts([{ ...marker, body: "untrusted text", role: "owner" }])).toEqual([marker]);
    for (const key of ["requestId", "runId", "actionId"]) {
      expect(parseStudioParts([{ ...marker, [key]: "bad-id" }])).toEqual([]);
    }
  });
});
