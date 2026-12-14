import { copy } from "@/lib/copy";
import { fill } from "@/lib/copy-ui";
import { mcpCopy } from "@/lib/copy-mcp";
import { resolveText } from "@/lib/domain";
import { listActions, loadSnapshotsForLocation } from "@/lib/workspace/queries-pages";

import type { McpFact, McpToolResult } from "../facts";
import { toolPrologue, type McpAuthOk, type McpToolInput } from "../scope";
import { dated, noScanResult, withDemo } from "./shared";

export const OPEN_TASKS_LIMIT = 10;

/**
 * `open_tasks` (spec §5.1): the Tasks page's default view ("all" = open tasks, Kinnso's priority
 * order) for one location, at most ten. Missing inputs are listed by name only; saved answers
 * (`provided_inputs`) are never read into the result.
 */
export async function openTasks(auth: McpAuthOk, input: McpToolInput): Promise<McpToolResult | { error: string }> {
  const prologue = await toolPrologue(auth, input);
  if (!prologue.ok) return { error: prologue.error };
  const { scope, links } = prologue;
  const { ctx, location, locale } = scope;
  const t = mcpCopy[locale].tools;
  const ws = copy[locale].workspace;

  const [latest, list] = await Promise.all([
    loadSnapshotsForLocation(ctx.workspace.id, location.id, 1),
    listActions(ctx, { location: location.slug, view: "all", pageSize: OPEN_TASKS_LIMIT }),
  ]);
  if (latest.length === 0) return withDemo(ctx, location.id, noScanResult(locale, links));

  const tasks = list.actions.slice(0, OPEN_TASKS_LIMIT);
  const facts = tasks.map((task): McpFact => {
    const parts = [fill(t.tasks.value, { priority: ws.priority[task.priority], state: resolveText(task.displayPhase, locale), minutes: task.effortMinutes })];
    const reasons = task.priorityFactors.filter((factor) => factor.points > 0).map((factor) => resolveText(factor.label, locale)).filter(Boolean);
    if (reasons.length) parts.push(fill(t.tasks.reasons, { reasons: reasons.join(", ") }));
    if (task.missingInputs.length) parts.push(fill(t.tasks.missing, { inputs: task.missingInputs.map((key) => ws.inputs[key] ?? key).join(", ") }));
    return {
      label: resolveText(task.title, locale),
      value: parts.join(" · "),
      source: t.sources.tasks,
      // Postgres text or ISO in, ISO out; no usable date makes the fact Unknown.
      ...dated(task.evidence.observedAt || task.createdAt, "Recommended"),
    };
  });
  return withDemo(ctx, location.id, {
    facts,
    links: [
      { label: t.links.tasks, href: links.owner("actions") },
      ...tasks.map((task) => ({ label: resolveText(task.title, locale), href: links.owner(`actions/${encodeURIComponent(task.id)}`) })),
    ],
    ...(tasks.length === 0 ? { note: t.tasks.none } : {}),
  });
}
