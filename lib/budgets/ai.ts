import { readBudgetConfig, type BudgetConfig } from "./config";
import { logBudgetCheckFailed, logBudgetRefusal } from "./log";
import { logPauseRefusal, pauseState } from "./pause";

/**
 * AI spend budget (P3.5a). The unit is recorded US$ across action runs,
 * Studio answers and report summaries. Known subtotals are retained when a tracked request is
 * unresolved; a configured limit refuses rather than interpreting its
 * missing usage as zero.
 *
 * A pre-check: a run that starts under the limit may finish above it by that
 * run's own cost. Runs are bounded (at most 2 model calls, maxTokens 4000),
 * so the overshoot is at most one run per concurrent request.
 */
export interface AiSpend {
  globalUsd: number;
  workspaceUsd: number;
  globalUsageUnknown?: boolean;
  workspaceUsageUnknown?: boolean;
}

export type AiBudgetScope = "ai_global" | "ai_workspace" | "ai_paused" | "ai_usage_unknown";
export type AiBudgetDecision = { allowed: true } | { allowed: false; scope: AiBudgetScope };

/** Thrown by the assistant's draft path; the message is the route's error code. */
export class AiBudgetRefusal extends Error {
  readonly code: "ai_budget_reached" | "ai_paused" | "provider_usage_pending";
  constructor(readonly scope: AiBudgetScope) {
    const code = scope === "ai_paused" ? "ai_paused" : scope === "ai_usage_unknown" ? "provider_usage_pending" : "ai_budget_reached";
    super(code);
    this.code = code;
    this.name = "AiBudgetRefusal";
  }
}

/** Any failure to evaluate the budget refuses. Call it before llmComplete. */
export async function checkAiBudget(
  readSpend: () => Promise<AiSpend>,
  input: { entry: "ai_run" | "assistant_draft" | "report_summary" },
  env: Record<string, string | undefined> = process.env,
): Promise<AiBudgetDecision> {
  // P3.5d: the incident pause first, before reading spend.
  if (pauseState(env).ai) {
    logPauseRefusal(input.entry);
    return { allowed: false, scope: "ai_paused" };
  }
  let config: BudgetConfig;
  try {
    config = readBudgetConfig(env);
  } catch {
    logBudgetCheckFailed(input.entry, "configuration");
    return { allowed: false, scope: "ai_global" };
  }
  if (config.aiUsdGlobal24h === null && config.aiUsdWorkspace24h === null) return { allowed: true };
  let spend: AiSpend;
  try {
    spend = await readSpend();
    if (!Number.isFinite(spend.globalUsd) || !Number.isFinite(spend.workspaceUsd)) throw new Error("ai_spend_invalid");
  } catch {
    logBudgetCheckFailed(input.entry, "query");
    return { allowed: false, scope: "ai_global" };
  }
  if ((config.aiUsdGlobal24h !== null && spend.globalUsageUnknown)
      || (config.aiUsdWorkspace24h !== null && spend.workspaceUsageUnknown)) {
    console.warn("[budget] provider_usage_unknown", { entry: input.entry });
    return { allowed: false, scope: "ai_usage_unknown" };
  }
  if (config.aiUsdGlobal24h !== null && spend.globalUsd >= config.aiUsdGlobal24h) {
    logBudgetRefusal("ai_global", input.entry, spend.globalUsd, config.aiUsdGlobal24h);
    return { allowed: false, scope: "ai_global" };
  }
  if (config.aiUsdWorkspace24h !== null && spend.workspaceUsd >= config.aiUsdWorkspace24h) {
    logBudgetRefusal("ai_workspace", input.entry, spend.workspaceUsd, config.aiUsdWorkspace24h);
    return { allowed: false, scope: "ai_workspace" };
  }
  return { allowed: true };
}
