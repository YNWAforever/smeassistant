import { afterEach, describe, expect, it, vi } from "vitest";
import type { LLMOutcome } from "@/lib/llm";
import type { SummaryInput } from "@/lib/llm-summary";
import { generateMeteredSummary } from "./metered-summary";

const input: SummaryInput = {
  business_name: "Fixture",
  industry: "retail",
  district: "Central",
  overall_score: 80,
  top_findings: [],
};

const success: LLMOutcome = {
  ok: true,
  result: { text: "Fixture summary.", usage: { inputTokens: 1_000, outputTokens: 250 } },
};

function deps(outcome: LLMOutcome = success) {
  return {
    runs: { reserve: vi.fn().mockResolvedValue("run-1"), finish: vi.fn().mockResolvedValue(undefined) },
    generate: vi.fn().mockResolvedValue(outcome),
    model: () => "fixture-model",
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("generateMeteredSummary", () => {
  it("reserves before calling the provider and settles cost before returning text", async () => {
    const ports = deps();
    vi.stubEnv("LLM_COST_PER_1K_INPUT_TOKENS_USD", "0.01");
    vi.stubEnv("LLM_COST_PER_1K_OUTPUT_TOKENS_USD", "0.04");
    const events: string[] = [];
    ports.runs.reserve.mockImplementationOnce(async () => { events.push("reserved"); return "run-1"; });
    ports.generate.mockImplementationOnce(async () => { events.push("generated"); return success; });
    ports.runs.finish.mockImplementationOnce(async () => { events.push("settled"); });

    expect(await generateMeteredSummary("job-1", input, "en", ports)).toBe("Fixture summary.");
    expect(events).toEqual(["reserved", "generated", "settled"]);
    expect(ports.runs.reserve).toHaveBeenCalledWith({ jobId: "job-1", locale: "en", model: "fixture-model" });
    expect(ports.runs.finish).toHaveBeenCalledWith({ id: "run-1", usage: success.result.usage, costUsd: 0.02 });
  });

  it("does not call the provider on a declined or failed reservation", async () => {
    const ports = deps();
    vi.spyOn(console, "error").mockImplementation(() => {});
    ports.runs.reserve.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("database down"));
    expect(await generateMeteredSummary("job-1", input, "en", ports)).toBeNull();
    expect(await generateMeteredSummary("job-1", input, "en", ports)).toBeNull();
    expect(ports.generate).not.toHaveBeenCalled();
    expect(ports.runs.finish).not.toHaveBeenCalled();
  });

  it("records reported cost even if the provider returned no usable summary", async () => {
    const usage = { inputTokens: 1_000, outputTokens: 250 };
    const ports = deps({ ok: false, code: "no_model_output", retryable: false, usage });
    vi.stubEnv("LLM_COST_PER_1K_INPUT_TOKENS_USD", "0.01");
    vi.stubEnv("LLM_COST_PER_1K_OUTPUT_TOKENS_USD", "0.04");
    expect(await generateMeteredSummary("job-1", input, "en", ports)).toBeNull();
    expect(ports.runs.finish).toHaveBeenCalledWith({ id: "run-1", usage, costUsd: 0.02 });
  });

  it.each([
    [{ ok: false, code: "timeout", retryable: true }, null],
    [{ ok: false, code: "provider_unavailable", retryable: false, status: 408 }, null],
    [{ ok: false, code: "provider_unavailable", retryable: true, status: 503 }, null],
    [{ ok: false, code: "provider_rate_limited", retryable: true, status: 429 }, 0],
    [{ ok: false, code: "ai_paused", retryable: false }, 0],
    [{ ok: false, code: "ai_budget_reached", retryable: false }, 0],
  ] satisfies Array<[LLMOutcome, number | null]>)("settles %j with cost %s", async (outcome, expectedCost) => {
    const ports = deps(outcome);
    expect(await generateMeteredSummary("job-1", input, "zh-TW", ports)).toBeNull();
    expect(ports.runs.finish).toHaveBeenCalledWith(expect.objectContaining({ costUsd: expectedCost }));
  });

  it("records partial usage without a fabricated cost and still returns valid text", async () => {
    const usage = { inputTokens: 120, outputTokens: null };
    const ports = deps({ ok: true, result: { text: "Fixture summary.", usage } });
    expect(await generateMeteredSummary("job-1", input, "zh-HK", ports)).toBe("Fixture summary.");
    expect(ports.runs.finish).toHaveBeenCalledWith({ id: "run-1", usage, costUsd: null });
  });

  it("withholds summary text if usage could not be settled", async () => {
    const ports = deps();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    ports.runs.finish.mockRejectedValueOnce(new Error("sensitive database message"));
    expect(await generateMeteredSummary("job-1", input, "en", ports)).toBeNull();
    expect(log).toHaveBeenCalledWith("[report] summary usage not settled", { category: "report_summary_settlement_failed" });
  });
});
