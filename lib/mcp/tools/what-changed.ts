import { fill } from "@/lib/copy-ui";
import { mcpCopy } from "@/lib/copy-mcp";
import { diffModuleOfMetric, formatMetricValue } from "@/lib/assistant/evidence";
import { workspaceReadRepository } from "@/lib/repositories/workspace-read";
import { comparisonReasonText, metricLabel } from "@/lib/workspace/format";
import { METRIC_KEYS, type MetricKey } from "@/lib/workspace/metrics";
import { getInsights } from "@/lib/workspace/queries-pages";

import type { McpFact, McpToolResult } from "../facts";
import { toolPrologue, type McpAuthOk, type McpToolInput } from "../scope";
import { dated, noScanResult, signed, withDemo } from "./shared";

/** Recent task outcomes shown beside a comparable change. */
export const MEASUREMENT_LIMIT = 5;

function isMetricKey(key: string): key is MetricKey {
  return (METRIC_KEYS as readonly string[]).includes(key);
}

function toNumber(value: number | string | null): number | null {
  if (value === null) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * `what_changed` (spec §5.1, guardrail 3): the Results page's comparison of the latest scan with
 * the previous one. Only a comparable `scan_diffs` pair reports change: resolved, regressed and
 * decayed counts, the score change, and metric deltas only for modules measured in both scans.
 * Otherwise one Unknown fact gives the reason. Task outcomes keep their stored fact type
 * (`Attributed` or `Observed`); nothing is described as caused.
 */
export async function whatChanged(auth: McpAuthOk, input: McpToolInput): Promise<McpToolResult | { error: string }> {
  const prologue = await toolPrologue(auth, input);
  if (!prologue.ok) return { error: prologue.error };
  const { scope, links } = prologue;
  const { ctx, location, locale } = scope;
  const t = mcpCopy[locale].tools;

  const model = await getInsights(ctx, location.slug);
  const head = model.series.at(-1) ?? null;
  if (!head) return withDemo(ctx, location.id, noScanResult(locale, links));
  const resultLinks = [{ label: t.links.results, href: links.owner("insights") }];
  // Stored timestamps arrive as Postgres text; every observed_at is normalised to ISO (null → Unknown).
  const comparison = (factType: McpFact["fact_type"]) => ({ source: t.sources.comparison, ...dated(head.observedAt, factType) });

  if (!model.ledgerComparable) {
    return withDemo(ctx, location.id, {
      facts: [{
        label: t.changed.comparison,
        value: comparisonReasonText(model.trend.reasonCode ?? head.incomparableReason ?? "NO_DIFF", locale),
        ...comparison("Unknown"),
        limitation: t.changed.notComparableLimitation,
      }],
      links: resultLinks,
    });
  }

  const facts: McpFact[] = [
    { label: t.changed.resolved, value: String(model.ledger.resolved.length), ...comparison("Observed") },
    { label: t.changed.regressed, value: String(model.ledger.regressed.length), ...comparison("Observed") },
    { label: t.changed.decayed, value: String(model.ledger.decayed.length), ...comparison("Observed"), limitation: t.changed.decayedLimitation },
  ];
  const trend = model.trend;
  facts.push(trend.showScores && trend.base !== null && trend.head !== null && trend.delta !== null
    ? { label: t.changed.score, value: fill(t.changed.scoreValue, { base: Math.round(trend.base), head: Math.round(trend.head), delta: signed(Math.round(trend.delta)) }), ...comparison("Observed") }
    : { label: t.changed.score, value: comparisonReasonText(trend.reasonCode, locale), ...comparison("Unknown") });

  const intersection = new Set(model.headIntersectionModules ?? []);
  for (const card of model.metricCards) {
    if (!intersection.has(diffModuleOfMetric(card.metricKey)) || card.factType !== "Observed" || card.before === null || card.after === null || card.delta === null) continue;
    facts.push({
      label: metricLabel(card.metricKey, locale),
      value: fill(t.changed.metricValue, { before: formatMetricValue(card.metricKey, card.before, locale), after: formatMetricValue(card.metricKey, card.after, locale), delta: signed(card.delta) }),
      source: t.sources.comparison,
      ...dated(card.observedAt, "Observed"),
    });
  }

  const rows = await workspaceReadRepository().measurements(ctx.workspace.id, undefined, MEASUREMENT_LIMIT, location.id);
  // The repository also keeps rows whose after-snapshot has no location. For MCP that must not
  // reach another location (a manager's scope): drop any row whose action belongs elsewhere.
  const measurements = rows.filter((row) => !row.action_location_id || row.action_location_id === location.id);
  for (const row of measurements) {
    const before = toNumber(row.before_value);
    const after = toNumber(row.after_value);
    const delta = toNumber(row.delta);
    const show = (value: number | null) => (value === null ? "—" : isMetricKey(row.metric_key) ? formatMetricValue(row.metric_key, value, locale) : String(value));
    facts.push({
      label: fill(t.changed.measurement, { metric: metricLabel(row.metric_key, locale) }),
      value: fill(t.changed.metricValue, { before: show(before), after: show(after), delta: delta === null ? "—" : signed(delta) }),
      source: t.sources.comparison,
      // The after-scan's observed time; created_at (when the outcome was recorded) only when the
      // after-snapshot is gone, so the row has no scan time.
      ...dated(row.after_observed_at ?? row.created_at, row.fact_type),
      ...(row.fact_type === "Attributed" ? { limitation: t.changed.attributedLimitation } : {}),
    });
  }
  return withDemo(ctx, location.id, { facts, links: resultLinks });
}
