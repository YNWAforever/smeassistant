import { randomUUID } from "node:crypto";
import type { LLMOptions, LLMOutcome } from "@/lib/llm";
import type { ProviderAttempt, ProviderUsageObservation } from "./provider-usage";
import type { ActionRunRepository, ProviderUsageAttribution } from "@/lib/repositories/artifacts";
import type { PilotAiScope } from "@/lib/studio/pilot-ai";

type Recorder = Pick<ActionRunRepository, "beginProviderAttempt" | "observeProviderAttempt">;
/** Existing injected legacy test/adapter capabilities do not claim tracked transport. */
function recorderOf(value: unknown): Recorder | null {
  const recorder = value as Partial<Recorder> | null;
  return typeof recorder?.beginProviderAttempt === "function" && typeof recorder.observeProviderAttempt === "function"
    ? recorder as Recorder : null;
}

export async function invokeProviderAttempt(input: {
  persistence: unknown;
  attribution: Omit<ProviderUsageAttribution, "attemptId">;
  model: string | null;
  provider?: ProviderAttempt["provider"];
  pilotAi?: PilotAiScope;
  options: LLMOptions;
  call: (options: LLMOptions) => Promise<LLMOutcome>;
}): Promise<LLMOutcome> {
  const budget = input.options.executionBudget;
  const expired = () => Boolean(budget && (budget.signal.aborted || budget.remainingMs() <= 0));
  const unsent: LLMOutcome = { ok: false, code: "timeout", retryable: false, usage: { inputTokens: 0, outputTokens: 0 } };
  // No reservation or network side effect is admitted after the work cutoff.
  if (expired()) return unsent;
  const optionsAtDispatch = (): LLMOptions => {
    if (!budget) return input.options;
    const remaining = Math.max(0, budget.remainingMs());
    return { ...input.options,
      timeoutMs: Math.min(input.options.timeoutMs ?? 20_000, remaining),
      usageSettlementTimeoutMs: Math.min(input.options.usageSettlementTimeoutMs ?? input.options.timeoutMs ?? 20_000,
        budget.cleanupRemainingMs?.() ?? remaining),
    };
  };
  const recorder = recorderOf(input.persistence);
  if (!recorder) {
    const options = optionsAtDispatch();
    return expired() || (budget && (options.timeoutMs ?? 0) <= 0) ? unsent
      : input.call(input.pilotAi ? { ...options, pilotAi: input.pilotAi } : options);
  }
  const attribution = { ...input.attribution, attemptId: randomUUID() };
  // Must commit before any network effect. A failure cannot spend then lose
  // the existence/identity of the request.
  const sessionId = input.options.sessionId;
  const trackOpenCode = input.provider === "opencode" && sessionId === attribution.runId;
  await recorder.beginProviderAttempt({
    ...attribution, model: input.model, startedAt: new Date(),
    ...(trackOpenCode ? { provider: input.provider, sessionId } : {}),
  });
  let observationAttempted = false;
  let missingRequestId = false;
  const observe = async (observation: ProviderUsageObservation) => {
    observationAttempted = true;
    if (trackOpenCode && observation.state === "reported" && !observation.providerRequestId) {
      missingRequestId = true;
      // Keep the measured tokens for signed recovery while withholding attribution.
      observation = { ...observation, state: "unknown", reason: "missing_provider_request_id" };
    }
    await recorder.observeProviderAttempt({ ...attribution, observation, finishedAt: new Date() });
  };
  const options = optionsAtDispatch();
  if (expired() || (budget && (options.timeoutMs ?? 0) <= 0)) {
    // The committed attempt is known not to have reached the provider. Zero is
    // evidence here, unlike an aborted request whose provider usage is unknown.
    try {
      await observe({ state: "rejected", usage: { inputTokens: 0, outputTokens: 0 }, reason: "deadline_before_dispatch" });
    } catch {
      return { ...unsent, ok: false, code: "usage_record_failed", retryable: false, usagePending: true };
    }
    return unsent;
  }
  let outcome: LLMOutcome;
  try {
    outcome = await input.call({
      ...options,
      onUsageObservation: observe,
      ...(input.pilotAi ? { pilotAi: { ...input.pilotAi, attemptId: attribution.attemptId } } : {}),
    });
  } catch {
    await observe({ state: "unknown", usage: { inputTokens: null, outputTokens: null }, reason: "network_error" });
    return { ok: false, code: "network_error", retryable: false, usagePending: true };
  }
  const refusalReason = !outcome.ok && (outcome.code === "ai_paused" || outcome.code === "ai_budget_reached"
    || outcome.code === "ai_accounting_pending" || outcome.code === "provider_unconfigured") ? outcome.code : null;
  if (!observationAttempted && refusalReason) {
    await observe({ state: "rejected", usage: { inputTokens: 0, outputTokens: 0 }, reason: refusalReason });
  } else if (!observationAttempted && !(outcome.ok === false && outcome.usagePending)) {
    // Legacy injected completions still report real measured usage. The
    // native transport calls observe itself, including after logical timeout.
    const notSent = !outcome.ok && ["ai_paused", "provider_unconfigured"].includes(outcome.code);
    const ambiguous = !outcome.ok && ["timeout", "network_error", "usage_record_failed"].includes(outcome.code);
    await observe({
      state: outcome.ok ? "reported" : ambiguous ? "unknown" : "rejected",
      usage: notSent ? { inputTokens: 0, outputTokens: 0 }
        : (outcome.ok ? outcome.result.usage : outcome.usage) ?? { inputTokens: null, outputTokens: null },
      ...(!outcome.ok ? { reason: outcome.code } : {}),
    });
    if (ambiguous) return { ...outcome, ok: false, retryable: false, usagePending: true } as LLMOutcome;
  }
  if (missingRequestId) {
    return { ok: false, code: "provider_usage_pending", retryable: false, usagePending: true };
  }
  return outcome;
}
