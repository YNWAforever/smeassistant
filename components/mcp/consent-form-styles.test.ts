import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..");
const source = readFileSync(join(root, "components/mcp/consent-form.tsx"), "utf8");
const css = readFileSync(join(root, "app/styles/public/auth.css"), "utf8");
const globals = readFileSync(join(root, "app/globals.css"), "utf8");

describe("consent form styles", () => {
  const used = [...new Set([...source.matchAll(/className="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)))].filter((c) => c.startsWith("mcp-consent"));

  it("uses the consent classes", () => {
    expect(used.sort()).toEqual(["mcp-consent", "mcp-consent-actions", "mcp-consent-allow", "mcp-consent-cancel", "mcp-consent-note"]);
  });

  it.each(["mcp-consent", "mcp-consent-actions", "mcp-consent-allow", "mcp-consent-cancel", "mcp-consent-note"])("has a rule for .%s in the public auth styles", (name) => {
    expect(css).toMatch(new RegExp(`\\.${name}(?![\\w-])[^{]*\\{`));
  });

  it("lives in the pages layer, and Allow is brand orange with dark ink text, never white", () => {
    expect(globals).toContain('@import "./styles/public/auth.css" layer(pages);');
    const allow = /\.mcp-consent-allow \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(allow).toContain("background: var(--brand)");
    expect(allow).toContain("color: var(--on-brand)");
    const rules = css.slice(css.indexOf(".mcp-consent {"));
    expect(rules).not.toMatch(/#[0-9a-f]{3,8}\b|\bwhite\b|rgba?\(/i);
  });
});
