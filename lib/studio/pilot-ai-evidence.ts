import {
  isValidProviderRequestId,
  type PilotAiObservation,
} from "./pilot-ai";

export interface PilotAiEvidence {
  providerRequestId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reason: PilotAiObservation["reason"];
  complete: boolean;
}

function readStrictUsage(value: unknown): { inputTokens: number; outputTokens: number } | null {
  if (!value || typeof value !== "object") return null;
  const usage = value as { prompt_tokens?: unknown; completion_tokens?: unknown };
  if (typeof usage.prompt_tokens !== "number" || !Number.isSafeInteger(usage.prompt_tokens) || usage.prompt_tokens < 0) return null;
  if (typeof usage.completion_tokens !== "number" || !Number.isSafeInteger(usage.completion_tokens) || usage.completion_tokens < 0) return null;
  return { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens };
}

function validHeader(value: string | null): string | null {
  return value && isValidProviderRequestId(value) ? value : null;
}

function validBodyId(value: unknown): string | null {
  return typeof value === "string" && isValidProviderRequestId(value) ? value : null;
}

function evidence(
  providerRequestId: string | null,
  usage: { inputTokens: number; outputTokens: number } | null,
  reason: PilotAiObservation["reason"],
): PilotAiEvidence {
  return {
    providerRequestId,
    inputTokens: usage?.inputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    reason,
    complete: reason === "ok" && providerRequestId !== null && usage !== null,
  };
}

export function parsePilotAiJsonEvidence(data: unknown, headerRequestId: string | null): PilotAiEvidence {
  const record = data && typeof data === "object" ? data as Record<string, unknown> : null;
  const id = validBodyId(record?.id) ?? validHeader(headerRequestId);
  const usage = record ? readStrictUsage(record.usage) : null;
  if (!id) return evidence(null, usage, "missing_provider_request_id");
  if (!usage) return evidence(id, null, "incomplete_usage");
  return evidence(id, usage, "ok");
}

export function createPilotAiStreamEvidence(headerRequestId: string | null): {
  observe(payload: unknown): void;
  finish(done: boolean): PilotAiEvidence;
} {
  const header = validHeader(headerRequestId);
  let frameId: string | null = null;
  let idConflict = false;
  let usage: { inputTokens: number; outputTokens: number } | null = null;
  let usageConflict = false;
  let invalidUsage = false;

  return {
    observe(payload: unknown) {
      const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : null;
      if (!record) return;
      const choices = Array.isArray(record.choices) ? record.choices : [];
      const first = choices[0] && typeof choices[0] === "object" ? choices[0] as Record<string, unknown> : null;
      const delta = first?.delta && typeof first.delta === "object" ? first.delta as Record<string, unknown> : null;
      const message = first?.message && typeof first.message === "object" ? first.message as Record<string, unknown> : null;
      const content = typeof delta?.content === "string" ? delta.content : typeof message?.content === "string" ? message.content : "";
      if (content && usage !== null) usageConflict = true;
      if (record.id !== undefined) {
        const id = validBodyId(record.id);
        if (!id) {
          if (typeof record.id === "string") idConflict = true;
        } else if (frameId === null) frameId = id;
        else if (frameId !== id) idConflict = true;
      }
      if (record.usage !== undefined) {
        const parsed = readStrictUsage(record.usage);
        if (!parsed) invalidUsage = true;
        else if (usage === null) usage = parsed;
        else if (usage.inputTokens !== parsed.inputTokens || usage.outputTokens !== parsed.outputTokens) usageConflict = true;
      }
    },
    finish(done: boolean): PilotAiEvidence {
      const id = frameId ?? header;
      if (idConflict || usageConflict) return evidence(id, usage, "conflicting_evidence");
      if (!id) return evidence(null, usage, "missing_provider_request_id");
      if (!done) return evidence(id, usage, "stream_interrupted");
      if (invalidUsage || !usage) return evidence(id, usage, "incomplete_usage");
      return evidence(id, usage, "ok");
    },
  };
}

export function observationFromEvidence(attemptId: string, value: PilotAiEvidence): PilotAiObservation {
  const base = {
    attemptId,
    inputTokens: value.inputTokens,
    outputTokens: value.outputTokens,
    ...(value.providerRequestId ? { providerRequestId: value.providerRequestId } : {}),
  };
  return value.complete
    ? { ...base, state: "reported", reason: "ok" }
    : { ...base, state: "unknown", reason: value.reason };
}
