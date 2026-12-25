import { llmConfigured } from "@/lib/llm";
import { generateMeteredSummary } from "./metered-summary";
import {
  resolveExecutiveSummary,
  type ExecutiveSummaryDeps,
  type ExecutiveSummarySource,
} from "./executive-summary";

export interface ReportLanguageService {
  resolveSummary(
    source: ExecutiveSummarySource,
    locale: string,
    cache: ExecutiveSummaryDeps["cache"],
  ): Promise<string | null>;
}

export function createReportLanguageService(
  deps?: Pick<ExecutiveSummaryDeps, "configured" | "generate">,
): ReportLanguageService {
  return {
    resolveSummary(source, locale, cache) {
      return resolveExecutiveSummary(source, locale, {
        configured: deps?.configured ?? llmConfigured,
        generate: deps?.generate ?? ((input, language) => generateMeteredSummary(source.jobId, input, language)),
        cache,
      });
    },
  };
}

export type { ExecutiveSummaryDeps, ExecutiveSummarySource };
