import type { PrototypeLocale } from "@/lib/copy";
import { copy } from "@/lib/copy";
import { fill } from "@/lib/copy-ui";
import { resolveText, type Priority } from "@/lib/domain";
import { findingLabel as localizedFindingLabel } from "@/lib/funnel/report-labels";
import { readableFindingKey } from "@/lib/report/finding-label";
import type { AttributionBasis } from "@/lib/workspace/applications";
import type { ActionOverview } from "@/lib/workspace/overview";
import type { TemplateKey } from "@/lib/workspace/templates";

/**
 * Why two scans could not be compared, in the owner's language.
 *
 * Shared so Home and Insights cannot diverge: Home used to render the raw
 * engine code ("Reason: NO_DIFF") while Insights had a private catalogue. The
 * default deliberately does NOT echo an unrecognised code -- that is how the
 * raw value reached the page in the first place.
 */
export function comparisonReasonText(reason: string | null | undefined, locale: PrototypeLocale): string {
  const t = copy[locale].workspaceLabels.comparison;
  switch (reason) {
    case "SCORING_VERSION_MISMATCH":
    case "SCORING_VERSION_UNKNOWN":
    case "NO_SHARED_MEASURED_MODULE":
    case "INSUFFICIENT_INDEPENDENT_CHANNELS":
    case "NO_DIFF":
      return t[reason];
    default:
      return t.none;
  }
}

/** Presentation helpers shared by the workspace pages (server-safe, no React). */
export function formatDateTime(iso: string | null | undefined, locale: PrototypeLocale, timezone: string, style: "date" | "datetime" = "datetime"): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      dateStyle: style === "date" ? "medium" : "medium",
      ...(style === "datetime" ? { timeStyle: "short" as const } : {}),
      timeZone: timezone,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function formatDay(iso: string | null | undefined, locale: PrototypeLocale, timezone: string): string {
  return formatDateTime(iso, locale, timezone, "date");
}

/** Read the recorded objective when it adds a purpose beyond the template title. */
export function customOwnerObjective(action: Pick<ActionOverview, "title" | "evidence">, locale: PrototypeLocale): string | null {
  if (action.evidence.source !== "Owner objective" || action.evidence.factType !== "Recommended") return null;
  const objective = resolveText(action.evidence.detail, locale).trim();
  return objective && !Object.values(action.title).includes(objective) ? objective : null;
}

export function actionDescription(action: Pick<ActionOverview, "title" | "summary" | "evidence">, locale: PrototypeLocale): string {
  return customOwnerObjective(action, locale) ?? resolveText(action.summary, locale);
}

/**
 * English ordinal for a day of the month. Used for a recurring rescan cadence
 * ("around the 15th"), which stays true, where a stored date would not: nothing
 * advances `scan_schedules.next_run_at`.
 */
export function ordinal(day: number): string {
  const teen = day % 100 >= 11 && day % 100 <= 13;
  const suffix = teen ? "th" : day % 10 === 1 ? "st" : day % 10 === 2 ? "nd" : day % 10 === 3 ? "rd" : "th";
  return `${day}${suffix}`;
}

/**
 * P2.1: "Display task-duration estimates only as estimates, never measured or
 * guaranteed completion times."
 *
 * `effort_minutes` is a fixed number written by the template table -- nothing
 * measures how long an owner actually takes -- so a bare "10 minutes" under a
 * heading like "Owner effort" reads as a measurement. Qualified here rather
 * than at each render site, because four of the five were unqualified and that
 * is precisely how the odd one out gets missed.
 */
export function effortLabel(minutes: number, locale: PrototypeLocale): string {
  return fill(copy[locale].workspaceLabels.effort, { minutes });
}

export function priorityLabel(priority: Priority, locale: PrototypeLocale): string {
  return copy[locale].workspace.priority[priority];
}

export function priorityClass(priority: Priority): string {
  return `priority-${priority}`;
}

export function scorePercent(coverage: number | null | undefined): number | null {
  if (coverage === null || coverage === undefined || !Number.isFinite(coverage)) return null;
  return coverage <= 1 ? Math.round(coverage * 100) : Math.round(coverage);
}

/** A Postgres numeric arrives as a string; null stays null rather than becoming 0 (guardrail 2). */
export function numericOrNull(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function signed(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const rounded = Number(value.toFixed(digits));
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

export function metricLabel(key: string, locale: PrototypeLocale): string {
  const table = copy[locale].workspace.metrics as Record<string, string>;
  return table[key] ?? key;
}

/** The report's own finding wording when a locale is given ("bio cta" read as a code). */
export function findingLabel(key: string, locale?: PrototypeLocale): string {
  return locale ? localizedFindingLabel(locale, key) : readableFindingKey(key);
}

export function stateLabel(key: string, locale: PrototypeLocale): string {
  const table = copy[locale].workspace.states as Record<string, string>;
  return table[key] ?? key;
}

/**
 * P3.2 task 9: the basis suffix beside an `Attributed` measurement's fact
 * type, naming which signal justified the attribution.
 *
 * `basis === null` covers rows written before migration 0006. It renders
 * "basis not recorded", never a guessed basis: the column was deliberately
 * left un-backfilled because there is no honest value to write for work done
 * before the product recorded what the owner did.
 */
export function basisLabel(basis: AttributionBasis | null, locale: PrototypeLocale): string {
  return copy[locale].workspace.basis[basis ?? "unknown"];
}

export function withLocation(href: string, location: string | null | undefined): string {
  if (!location) return href;
  return `${href}${href.includes("?") ? "&" : "?"}location=${encodeURIComponent(location)}`;
}

/**
 * P2.2/item 13: an exported FAQ or website-basics draft used to leave with
 * only the model's body -- no instructions for the owner's website editor, and
 * no statement that the website itself had not changed. Appends both, plus
 * the agent's own acceptance_criteria as a numbered checklist, for exactly the
 * two templates that need them; every other template's export is unchanged.
 */
export function buildExportText(input: {
  body: string;
  altText: string | null;
  templateKey: TemplateKey;
  acceptanceCriteria: readonly string[];
  locale: PrototypeLocale;
}): string {
  let text = input.altText ? `${input.body}\n\n---\n${copy[input.locale].workspaceLabels.altText}: ${input.altText}\n` : input.body;
  const websiteExport = copy[input.locale].workspace.websiteExport;
  const instructions = websiteExport.instructions[input.templateKey];
  if (!instructions) return text;
  text += `\n\n---\n${websiteExport.heading}\n${instructions}\n`;
  if (input.acceptanceCriteria.length) {
    text += `\n${websiteExport.criteriaHeading}:\n${input.acceptanceCriteria.map((item, index) => `${index + 1}. ${item}`).join("\n")}\n`;
  }
  text += `\n${websiteExport.disclaimer}\n`;
  return text;
}
