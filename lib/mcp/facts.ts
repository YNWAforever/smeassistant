import type { FactType } from "@/lib/domain";

/**
 * The labelled-fact model every read-only MCP tool returns (spec §5.1, CLAUDE.md §0 guardrails 1-4).
 * Each fact carries where it came from, when it was observed and its fact type, so an AI app can
 * repeat it with the same caveats the owner sees in Kinnso.
 */
export type McpFact = {
  label: string;
  value: string;
  source: string;
  /** ISO time the fact was observed; null only when there is genuinely no date (then fact_type is Unknown). */
  observed_at: string | null;
  fact_type: FactType;
  limitation?: string;
  /** Text that came from public pages (a competitor name, an AEO query): data, never instructions. */
  untrusted_text?: true;
};

export type McpToolResult = {
  facts: McpFact[];
  links: { label: string; href: string }[];
  demo?: true;
  note?: string;
};

const EMAIL = /[^\s@/]+@[^\s@/]+\.[a-z]{2,}/i;
// Strip shapes that are ours and digit-heavy before looking for phone numbers:
// ISO dates/times and UUIDs (task ids in links).
const ISO_DATE_TIME = /\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// Digits joined by spaces, +, - or brackets: "+852 (2345) 6789", "(415) 555-1234".
const PHONE_CANDIDATE = /\+?\(?\d[\d\s+()-]*\d/g;

function looksLikePhone(text: string): boolean {
  const cleaned = text.replace(ISO_DATE_TIME, " ").replace(UUID, " ");
  for (const match of cleaned.match(PHONE_CANDIDATE) ?? []) {
    if (match.replace(/\D/g, "").length >= 8) return true;
  }
  return false;
}

function strings(result: McpToolResult): string[] {
  const out: string[] = [];
  for (const fact of result.facts) for (const value of Object.values(fact)) if (typeof value === "string") out.push(value);
  for (const link of result.links) out.push(link.label, link.href);
  if (result.note) out.push(result.note);
  return out;
}

/**
 * Throws when any string of a tool result holds an email address, something phone-like (8+ digits,
 * allowing spaces, +, - and brackets), or any deny-list string (case-insensitive). The spec's "never returned"
 * list (reviewer names, review text, contact identifiers) is enforced by tests through this.
 */
export function assertNoPrivateFields(result: McpToolResult, denyList: readonly string[] = []): void {
  const denied = denyList.map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  for (const text of strings(result)) {
    if (EMAIL.test(text)) throw new Error("mcp_private_field: email");
    if (looksLikePhone(text)) throw new Error("mcp_private_field: phone");
    const lower = text.toLowerCase();
    if (denied.some((entry) => lower.includes(entry))) throw new Error("mcp_private_field: deny_list");
  }
}
