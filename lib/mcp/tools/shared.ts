import { mcpCopy } from "@/lib/copy-mcp";
import type { FactType } from "@/lib/domain";
import type { McpLocale } from "@/lib/repositories/mcp";
import type { WorkspaceContext } from "@/lib/workspace/queries";

import type { McpToolResult } from "../facts";
import type { McpLinker } from "../scope";

/** No scan yet (Review Focus 4): a normal result with a note and a start-scan link, never a tool error. */
export function noScanResult(locale: McpLocale, links: McpLinker): McpToolResult {
  const t = mcpCopy[locale].tools;
  return { facts: [], links: [{ label: t.startScan, href: links.startScan() }], note: t.noScan };
}

const resultLocation = new WeakMap<McpToolResult, string>();

/** The location a result was read for, kept off the result itself so it never reaches the AI app. */
export function resultLocationId(result: McpToolResult): string | null {
  return resultLocation.get(result) ?? null;
}

/** Guardrail 12: a demo workspace's answers are labelled demo. */
export function withDemo(ctx: WorkspaceContext, locationId: string, result: McpToolResult): McpToolResult {
  const scoped = ctx.workspace.isDemo ? { ...result, demo: true as const } : { ...result };
  resultLocation.set(scoped, locationId);
  return scoped;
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

// Postgres `timestamptz::text`: "2026-12-01 04:00:00.123456+00" (space separator, microseconds,
// an hour-only offset). Rewritten to ISO before parsing so the result never depends on how
// lenient the runtime's Date parser is.
const PG_TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/**
 * Any stored timestamp (Postgres text or ISO) as `Date#toISOString()`; null for null, empty or
 * unparseable input. Every fact's `observed_at` goes through this (McpFact contract).
 */
export function isoTimestamp(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  const match = PG_TIMESTAMP.exec(text);
  let candidate = text;
  if (match) {
    const [, date, time, fraction, offset] = match;
    const ms = fraction ? `.${fraction.slice(0, 3).padEnd(3, "0")}` : "";
    const zone = !offset || offset === "Z" ? "Z" : offset.length === 3 ? `${offset}:00` : offset.includes(":") ? offset : `${offset.slice(0, 3)}:${offset.slice(3)}`;
    candidate = `${date}T${time.length === 5 ? `${time}:00` : time}${ms}${zone}`;
  }
  const parsed = Date.parse(candidate);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/** `observed_at` plus fact type: a fact with no usable date is Unknown, whatever it would otherwise be. */
export function dated(value: string | null | undefined, factType: FactType): { observed_at: string | null; fact_type: FactType } {
  const observed_at = isoTimestamp(value);
  return { observed_at, fact_type: observed_at ? factType : "Unknown" };
}
