import { describe, expect, it } from "vitest";

import { mcpCopy } from "./copy-mcp";

function leaves(value: unknown, path = ""): Array<[string, string]> {
  if (typeof value === "string") return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((v, i) => leaves(v, `${path}[${i}]`));
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k));
}

describe("mcpCopy parity", () => {
  const en = leaves(mcpCopy.en);
  it.each(["zh-HK", "zh-TW"] as const)("%s has the same keys as en and no empty strings", (locale) => {
    const other = leaves(mcpCopy[locale]);
    expect(other.map(([k]) => k)).toEqual(en.map(([k]) => k));
    for (const [, v] of other) expect(v.trim()).not.toBe("");
  });
  it("en has no empty strings and keeps the client placeholder in every locale", () => {
    for (const [, v] of en) expect(v.trim()).not.toBe("");
    for (const l of ["en", "zh-HK", "zh-TW"] as const) expect(mcpCopy[l].consent.lead).toContain("{client}");
  });

  it("grants exactly the five read-only things and says what is never done", () => {
    expect(mcpCopy.en.consent.canRead).toHaveLength(5);
    const never = mcpCopy.en.consent.never.join(" ").toLowerCase();
    for (const word of ["post", "confirm", "copy", "settings", "scans"]) expect(never).toContain(word);
    for (const l of ["zh-HK", "zh-TW"] as const) expect(mcpCopy[l].consent.canRead).toHaveLength(5);
  });

  it("tool titles are short labels in every locale, not descriptions", () => {
    for (const l of ["en", "zh-HK", "zh-TW"] as const) {
      for (const title of Object.values(mcpCopy[l].server.titles)) expect(title.length).toBeLessThanOrEqual(20);
    }
  });
});
