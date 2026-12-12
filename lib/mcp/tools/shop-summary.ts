import { fill } from "@/lib/copy-ui";
import { mcpCopy } from "@/lib/copy-mcp";
import { resultsNextCopy } from "@/lib/copy-results-next";
import { getInsights, googleConnectedNow } from "@/lib/workspace/queries-pages";
import { canRescan } from "@/lib/workspace/rescan-eligibility";
import { inLocationScope } from "@/lib/auth";
import { resultsNextStep } from "@/lib/workspace/results-next-step";

import type { McpFact, McpToolResult } from "../facts";
import { toolPrologue, type McpAuthOk, type McpToolInput } from "../scope";
import { dated, isoTimestamp, noScanResult, percent, scanDate, withDemo } from "./shared";

/**
 * `shop_summary` (spec §5.1): the Results page's head scan and next-step card as facts — scan date
 * and age, coverage, the score or why it is withheld, each source not checked with its fix, and the
 * Google and Instagram connection state. Same inputs as the Results page, so the answers match it.
 */
export async function shopSummary(auth: McpAuthOk, input: McpToolInput): Promise<McpToolResult | { error: string }> {
  const prologue = await toolPrologue(auth, input);
  if (!prologue.ok) return { error: prologue.error };
  const { scope, links } = prologue;
  const { ctx, location, locale } = scope;
  const t = mcpCopy[locale].tools;
  const next = resultsNextCopy[locale];

  const [model, googleConnected] = await Promise.all([getInsights(ctx, location.slug), googleConnectedNow(ctx)]);
  const head = model.series.at(-1) ?? null;
  if (!head || !model.headModuleStates) return withDemo(ctx, location.id, noScanResult(locale, links));

  const now = new Date();
  const canRescanHere = canRescan({ tier: ctx.workspace.tier, role: ctx.membership.role, locationId: location.id, inScope: inLocationScope(ctx.membership, location.id) });
  const step = resultsNextStep({ observedAt: head.observedAt, moduleStates: model.headModuleStates, now, canRescanHere, tier: ctx.workspace.tier, role: ctx.membership.role, googleConnected });

  // Stored timestamps arrive as Postgres text; every observed_at is normalised to ISO (null → Unknown).
  const observed = isoTimestamp(head.observedAt);
  const scan = (factType: McpFact["fact_type"]) => ({ source: t.sources.scan, ...dated(head.observedAt, factType) });
  const facts: McpFact[] = [
    { label: t.summary.lastScan, value: observed ? scanDate(observed, ctx.workspace.timezone) : "—", ...scan("Observed") },
    { label: t.summary.scanAge, value: String(step.ageDays), ...scan("Observed"), ...(step.stale ? { limitation: t.summary.stale } : {}) },
    { label: t.summary.coverage, value: percent(head.coverage), ...scan("Observed"), limitation: t.summary.coverageLimitation },
    head.score === null
      ? { label: t.summary.score, value: t.summary.scoreWithheld, ...scan("Unknown"), limitation: t.summary.scoreWithheldReason }
      : { label: t.summary.score, value: `${Math.round(head.score)}/100`, ...scan("Observed") },
    ...step.gaps.map((gap): McpFact => ({
      label: fill(t.summary.gap, { source: next.sources[gap.source] }),
      value: next.fixes[gap.fix],
      ...scan("Recommended"),
      limitation: t.summary.gapLimitation,
    })),
    // Read now, not at scan time: Results uses the same live answer for its fixes.
    { label: t.summary.google, value: googleConnected ? t.summary.connected : t.summary.notConnected, source: t.sources.connections, observed_at: now.toISOString(), fact_type: "Observed" },
    { label: t.summary.instagram, value: ctx.workspace.instagramHandle ? t.summary.added : t.summary.notAdded, source: t.sources.settings, observed_at: now.toISOString(), fact_type: "Observed" },
  ];
  return withDemo(ctx, location.id, {
    facts,
    links: [
      { label: t.links.results, href: links.owner("insights") },
      // Same condition as the Results card's "Open connections" link.
      ...(step.gaps.some((gap) => gap.fix === "add_instagram" || gap.fix === "connect_google") ? [{ label: t.links.connections, href: links.owner("business/integrations") }] : []),
    ],
  });
}
