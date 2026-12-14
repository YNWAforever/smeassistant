import { describe, expect, it } from "vitest";

import { assertNoPrivateFields, type McpToolResult } from "./facts";

const fact = (value: string, extra: Partial<McpToolResult["facts"][number]> = {}): McpToolResult => ({
  facts: [{ label: "Label", value, source: "Kinnso scan", observed_at: "2026-12-01T04:00:00.000Z", fact_type: "Observed", ...extra }],
  links: [{ label: "Open", href: "https://kinnso.test/en/owner/shop/actions/0f8b2c1e-1234-4567-8901-234567890123?location=main" }],
});

describe("assertNoPrivateFields", () => {
  it("passes ordinary facts, ISO dates, percentages, counts and links with task ids", () => {
    expect(() => assertNoPrivateFields(fact("2026-12-01"))).not.toThrow();
    expect(() => assertNoPrivateFields(fact("25%"))).not.toThrow();
    expect(() => assertNoPrivateFields(fact("58 → 62 (+4)"))).not.toThrow();
    expect(() => assertNoPrivateFields({ ...fact("1"), note: "No scan yet." })).not.toThrow();
  });

  it("throws on an email in any string field, including the note and links", () => {
    expect(() => assertNoPrivateFields(fact("owner@example.com"))).toThrow(/email/);
    expect(() => assertNoPrivateFields(fact("ok", { limitation: "write to a@b.co" }))).toThrow(/email/);
    expect(() => assertNoPrivateFields({ ...fact("ok"), note: "x owner@example.com" })).toThrow(/email/);
    expect(() => assertNoPrivateFields({ facts: [], links: [{ label: "owner@example.com", href: "https://kinnso.test" }] })).toThrow(/email/);
  });

  it("throws on phone-like numbers with 8+ digits, allowing spaces, + and -", () => {
    for (const phone of ["+852 2345 6789", "2345-6789", "23456789", "+886-2-2345-6789"]) {
      expect(() => assertNoPrivateFields(fact(`call ${phone}`))).toThrow(/phone/);
    }
    expect(() => assertNoPrivateFields(fact("1234 567"))).not.toThrow();
  });

  it("throws on phone numbers written with brackets", () => {
    for (const phone of ["+852 (2345) 6789", "(415) 555-1234", "(02) 2345-6789", "+1 (415) 555 1234"]) {
      expect(() => assertNoPrivateFields(fact(`call ${phone}`))).toThrow(/phone/);
    }
    expect(() => assertNoPrivateFields(fact("open (10) to (22)"))).not.toThrow();
  });

  it("throws on any deny-list string, case-insensitively", () => {
    expect(() => assertNoPrivateFields(fact("chan tai man said hi"), ["Chan Tai Man"])).toThrow(/deny_list/);
    expect(() => assertNoPrivateFields(fact("ok", { label: "Slow service" }), ["Slow service"])).toThrow(/deny_list/);
    expect(() => assertNoPrivateFields(fact("ok"), ["Chan Tai Man", "  "])).not.toThrow();
  });
});
