import "server-only";
import { computeCostUsd } from "@/lib/agents/cost-model";
import { llmTransportIdentity, type LLMOutcome, type LLMUsage } from "@/lib/llm";
import { generateExecutiveSummary, type SummaryInput } from "@/lib/llm-summary";
import { reportSummaryRunRepository, type ReportSummaryRunRepository } from "@/lib/repositories/report-summary-runs";
import type { SummaryLocale } from "./executive-summary";

interface MeteredSummaryDeps {
  runs: ReportSummaryRunRepository;
  model(): string;
  generate: typeof generateExecutiveSummary;
}

function usageFor(outcome: LLMOutcome | null): LLMUsage {
  const usage = outcome?.ok ? outcome.result.usage : outcome?.usage;
  if (!usage && outcome && !outcome.ok && (
    outcome.code === "ai_paused" || outcome.code === "ai_budget_reached" || outcome.code === "provider_unconfigured"
    || outcome.status === 401 || outcome.status === 403 || outcome.status === 429
  )) return { inputTokens: 0, outputTokens: 0 };
  const count = (value: number | null | undefined) =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647 ? value : null;
  return { inputTokens: count(usage?.inputTokens), outputTokens: count(usage?.outputTokens) };
}

export async function generateMeteredSummary(
  jobId: string,
  input: SummaryInput,
  locale: SummaryLocale,
  deps: MeteredSummaryDeps = {
    runs: reportSummaryRunRepository(),
    model: () => llmTransportIdentity().model,
    generate: generateExecutiveSummary,
  },
): Promise<string | null> {
  const model = deps.model();
  let id: string | null;
  try {
    id = await deps.runs.reserve({ jobId, locale, model });
  } catch {
    console.error("[report] summary admission failed", { category: "report_summary_admission_failed" });
    return null;
  }
  if (!id) return null;

  let outcome: LLMOutcome | null = null;
  try {
    outcome = await deps.generate(input, locale);
  } catch {
    console.error("[report] summary generation failed", { category: "report_summary_generation_failed" });
  }
  const usage = usageFor(outcome);
  const costUsd = computeCostUsd(usage, model);
  try {
    await deps.runs.finish({ id, usage, costUsd: Number.isFinite(costUsd) ? costUsd : null });
  } catch {
    console.error("[report] summary usage not settled", { category: "report_summary_settlement_failed" });
    return null;
  }
  return outcome?.ok ? outcome.result.text : null;
}
