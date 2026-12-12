import { mcpCopy } from "@/lib/copy-mcp";
import type { McpLocale } from "@/lib/repositories/mcp";
import type { WorkspaceContext } from "@/lib/workspace/queries";

import type { McpToolResult } from "../facts";
import type { McpLinker } from "../scope";

/** No scan yet (Review Focus 4): a normal result with a note and a start-scan link, never a tool error. */
export function noScanResult(locale: McpLocale, links: McpLinker): McpToolResult {
  const t = mcpCopy[locale].tools;
  return { facts: [], links: [{ label: t.startScan, href: links.startScan() }], note: t.noScan };
}

/** Guardrail 12: a demo workspace's answers are labelled demo. */
export function withDemo(ctx: WorkspaceContext, result: McpToolResult): McpToolResult {
  return ctx.workspace.isDemo ? { ...result, demo: true } : result;
}

/** Coverage as the pages show it: a whole percentage ("25%"), from either a 0-1 or a 0-100 value. */
export function percent(coverage: number): string {
  return `${Math.round(coverage <= 1 ? coverage * 100 : coverage)}%`;
}

/** The scan's calendar date (YYYY-MM-DD) in the workspace's timezone; language-neutral on purpose. */
export function scanDate(iso: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}
