import { fill } from "@/lib/copy-ui";
import { mcpCopy } from "@/lib/copy-mcp";
import { resolveText } from "@/lib/domain";
import { getActivity, getHomeBrief } from "@/lib/workspace/queries-pages";

import type { McpFact, McpToolResult } from "../facts";
import { toolPrologue, type McpAuthOk, type McpToolInput } from "../scope";
import { isoTimestamp, noScanResult, withDemo } from "./shared";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const ACTIVITY_LIMIT = 500;
// The events the Today page's effort counters use for "marked done" (EFFORT_EVENTS) and its undo.
const DONE = "action.applied";
const UNDONE = "action.application_retracted";

/**
 * `weekly_brief` (spec §5.1): what happened in the last 7 days and the one next step. The window is
 * now minus 7×24 hours; the workspace time zone only affects how a date is displayed, so it does
 * not move the window. Counts come from audit events and the Today brief; no actor id, email or
 * name is ever read into the result.
 */
export async function weeklyBrief(auth: McpAuthOk, input: McpToolInput): Promise<McpToolResult | { error: string }> {
  const prologue = await toolPrologue(auth, input);
  if (!prologue.ok) return { error: prologue.error };
  const { scope, links } = prologue;
  const { ctx, location, locale } = scope;
  const t = mcpCopy[locale].tools;

  const [brief, events] = await Promise.all([getHomeBrief(ctx, location.slug), getActivity(ctx, { limit: ACTIVITY_LIMIT })]);
  if (!brief.snapshot) return withDemo(ctx, location.id, noScanResult(locale, links));

  const now = new Date();
  const since = now.getTime() - WEEK_MS;
  // Tasks done in the window: the last done/undo event per task decides (an undone mark is not counted).
  const lastByTask = new Map<string, { at: number; done: boolean }>();
  for (const event of events) {
    if (event.event !== DONE && event.event !== UNDONE) continue;
    if (!event.entity_id || (event.location_id !== null && event.location_id !== location.id)) continue;
    const iso = isoTimestamp(event.created_at);
    const at = iso ? Date.parse(iso) : NaN;
    if (!Number.isFinite(at) || at < since || at > now.getTime()) continue;
    const seen = lastByTask.get(event.entity_id);
    if (!seen || at >= seen.at) lastByTask.set(event.entity_id, { at, done: event.event === DONE });
  }
  // getActivity is newest-first and capped: a full page whose oldest row is still inside the window may have cut off more.
  const oldest = events.length ? Date.parse(isoTimestamp(events[events.length - 1].created_at) ?? "") : NaN;
  const truncated = events.length >= ACTIVITY_LIMIT && Number.isFinite(oldest) && oldest >= since;
  const completed = [...lastByTask.values()].filter((entry) => entry.done).length;

  const nowIso = now.toISOString();
  const facts: McpFact[] = [
    { label: t.weekly.completed, value: String(completed), source: t.sources.activity, observed_at: nowIso, fact_type: "Observed", ...(truncated ? { limitation: t.weekly.completedMayBeLow } : {}) },
    { label: t.weekly.drafts, value: String(brief.drafts), source: t.sources.tasks, observed_at: nowIso, fact_type: "Observed", limitation: t.weekly.draftsLimitation },
    brief.rescanCadenceDay === null
      ? { label: t.weekly.nextScan, value: t.weekly.notScheduled, source: t.sources.schedule, observed_at: nowIso, fact_type: "Unknown", limitation: t.weekly.notScheduledLimitation }
      // The brief records a day of the month, deliberately not a date (nothing advances next_run_at).
      : { label: t.weekly.nextScan, value: fill(t.weekly.nextScanValue, { day: brief.rescanCadenceDay }), source: t.sources.schedule, observed_at: nowIso, fact_type: "Observed" },
  ];

  const priority = brief.priority;
  const step = priority
    ? { label: resolveText(priority.title, locale), href: links.owner(`actions/${encodeURIComponent(priority.id)}`) }
    : { label: t.links.tasks, href: links.owner("actions") };
  facts.push({
    label: t.weekly.nextStep,
    value: priority ? step.label : t.weekly.noNextStep,
    source: t.sources.tasks,
    observed_at: nowIso,
    fact_type: priority ? "Recommended" : "Unknown",
  });
  return withDemo(ctx, location.id, { facts, links: [step] });
}
