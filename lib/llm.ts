import { logPauseRefusal, pauseState } from "./budgets/pause";
import { pilotAiPolicy, reservePilotAiAttempt, settlePilotAiAttempt } from "./budgets/preview-ai";
import type { ProviderUsageObservation } from "./workspace/provider-usage";
import type { ExecutionBudget } from "./jobs/execution-budget";
import {
  PILOT_AI_BASE_URL, PILOT_AI_BRANCH, PILOT_AI_MODEL,
  classifyPilotAiFailure, resolvePilotOpenCodeCredential, validatePilotAiScope,
  type PilotAiFailureCategory, type PilotAiObservation, type PilotAiProviderError, type PilotAiReservation, type PilotAiScope,
} from "./studio/pilot-ai";
import { createPilotAiStreamEvidence, observationFromEvidence, parsePilotAiJsonEvidence } from "./studio/pilot-ai-evidence";

// Centralized LLM gateway client.
//
// Defaults to OpenCode Go (https://opencode.ai/inference/go/v1), an OpenAI-compatible
// gateway. Every value is overridable via env so the provider can be swapped
// without code changes:
//   OPENCODE_API_KEY  – API key (Bearer).               (preferred)
//   LLM_API_KEY       – legacy alias for OPENCODE_API_KEY
//   OPENROUTER_KEY    – backwards-compatible fallback key
//   LLM_BASE_URL      – gateway base url.                (optional override)
//   LLM_MODEL         – model id.                        (default depends on key)
//
// Returns the assistant message text, or null on any failure (missing key,
// non-2xx, network/timeout, empty body). Callers fall back gracefully on null.

// OpenCode moved Go from /zen/go/v1 to /inference/go/v1. Both now answer 400
// MissingSessionID unless the request carries `x-opencode-session` (one stable id
// per conversation) and the client names itself in User-Agent
// (https://opencode.ai/docs/go/#where-can-i-use-it).
const OPENCODE_ORIGIN = "https://opencode.ai";
const OPENCODE_BASE_URL = `${OPENCODE_ORIGIN}/inference/go/v1`;
const USER_AGENT = "sme-scanner/1.0";
const OPENROUTER_ORIGIN = "https://openrouter.ai";
const OPENROUTER_BASE_URL = `${OPENROUTER_ORIGIN}/api/v1`;
const OPENCODE_MODEL = "deepseek-v4.1-flash";
const OPENROUTER_MODEL = "openai/gpt-4o-mini";

// Trimmed: a value pasted into the Vercel dashboard can carry a trailing space or
// newline, and `Bearer <key>\n` is rejected by the gateway as an invalid credential.
const OPENCODE_API_KEY = (process.env.OPENCODE_API_KEY ?? "").trim();
const LLM_API_KEY = (process.env.LLM_API_KEY ?? "").trim();
const OPENROUTER_KEY = (process.env.OPENROUTER_KEY ?? "").trim();
const BASE_URL = (process.env.LLM_BASE_URL ?? "").trim().replace(/\/$/, "");
const MODEL = (process.env.LLM_MODEL ?? "").trim();
const REFERER = process.env.NEXT_PUBLIC_APP_URL ?? "https://smescanner.fimmick.com";

function httpsOrigin(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

function resolveLLMConfig() {
  if (process.env.VERCEL_ENV === "preview" && process.env.VERCEL_GIT_COMMIT_REF?.trim() === PILOT_AI_BRANCH) {
    const { slot, apiKey } = resolvePilotOpenCodeCredential();
    if (slot === "standby") {
      return { apiKey, baseUrl: PILOT_AI_BASE_URL, model: PILOT_AI_MODEL, configured: Boolean(apiKey), usingOpenCodeBase: true };
    }
  }

  const hasOpenCodeKey = OPENCODE_API_KEY.length > 0 || LLM_API_KEY.length > 0;
  const hasOpenRouterKey = OPENROUTER_KEY.length > 0;
  const baseUrl = BASE_URL || (hasOpenCodeKey ? OPENCODE_BASE_URL : hasOpenRouterKey ? OPENROUTER_BASE_URL : OPENCODE_BASE_URL);
  const origin = httpsOrigin(baseUrl);
  const usingOpenRouterBase = origin === OPENROUTER_ORIGIN;
  const usingOpenCodeBase = origin === OPENCODE_ORIGIN;

  let apiKey = "";
  if (usingOpenRouterBase) {
    apiKey = OPENROUTER_KEY;
  } else if (usingOpenCodeBase) {
    apiKey = OPENCODE_API_KEY || LLM_API_KEY;
  } else if (!/opencode\.ai|openrouter\.ai/i.test(baseUrl)) {
    // Preserve explicitly configured custom gateways. A misconfigured named
    // provider must never fall through to the other gateway's credentials.
    apiKey = OPENCODE_API_KEY || LLM_API_KEY || OPENROUTER_KEY;
  }

  const defaultModel = usingOpenRouterBase || (!BASE_URL && hasOpenRouterKey && !hasOpenCodeKey) ? OPENROUTER_MODEL : OPENCODE_MODEL;
  const model = MODEL || defaultModel;
  const configured = Boolean(apiKey && baseUrl);

  return { apiKey, baseUrl, model, configured, usingOpenCodeBase };
}

export function llmConfigured(): boolean {
  return resolveLLMConfig().configured;
}

/** The model and provider selected by the native transport, safe to persist. */
export function llmTransportIdentity(): { model: string; provider?: "opencode" } {
  const { model, configured, usingOpenCodeBase } = resolveLLMConfig();
  return configured && usingOpenCodeBase ? { model, provider: "opencode" } : { model };
}

/** Host only, never the full URL/key, for a failure log. */
function providerHost(baseUrl: string): string {
  try { return new URL(baseUrl).hostname; } catch { return "invalid"; }
}

const PROVIDER_DETAIL_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const PROVIDER_ERROR_BODY_LIMIT = 2000;

/** Read at most a small prefix of an error body so a faulty provider cannot make logging unbounded. */
async function readBoundedProviderBody(resp: Response): Promise<string> {
  const reader = resp.body?.getReader();
  if (!reader) return typeof resp.text === "function" ? (await resp.text()).slice(0, PROVIDER_ERROR_BODY_LIMIT) : "";
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < PROVIDER_ERROR_BODY_LIMIT) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length >= PROVIDER_ERROR_BODY_LIMIT) {
        try { await reader.cancel(); } catch { /* best-effort body cleanup */ }
        break;
      }
    }
    text += decoder.decode();
    return text.slice(0, PROVIDER_ERROR_BODY_LIMIT);
  } catch {
    return "";
  } finally {
    try { reader.releaseLock(); } catch { /* reader may already be released after cancel */ }
  }
}

/**
 * Allowlisted provider failure metadata for operations and the durable pilot
 * ledger. Only `error.code` and `error.type` are considered. The free-form
 * message is never read into a result: it can echo the prompt.
 */
async function providerErrorFields(resp: Response): Promise<{ providerCode?: string; providerType?: string }> {
  try {
    const text = await readBoundedProviderBody(resp);
    const data: unknown = JSON.parse(text);
    const error = data && typeof data === "object" ? (data as { error?: unknown }).error : undefined;
    const pick = (key: "code" | "type"): string | undefined => {
      const value = error && typeof error === "object" ? (error as Record<string, unknown>)[key] : undefined;
      return typeof value === "string" && PROVIDER_DETAIL_RE.test(value) ? value : undefined;
    };
    const code = pick("code");
    const type = pick("type");
    return { ...(code ? { providerCode: code } : {}), ...(type ? { providerType: type } : {}) };
  } catch {
    return {};
  }
}

function logProviderDiagnostics(resp: Response, model: string, baseUrl: string, fields: { providerCode?: string; providerType?: string }, signal?: AbortSignal): void {
  if (signal?.aborted) return;
  console.error("[llm] API error", { status: resp.status, model, provider: providerHost(baseUrl), ...fields });
}

async function logProviderError(resp: Response, model: string, baseUrl: string, signal?: AbortSignal): Promise<void> {
  if (process.env.NODE_ENV === "test") {
    if (!signal?.aborted) console.error("[llm] API error", { status: resp.status });
    return;
  }
  const fields = await providerErrorFields(resp);
  logProviderDiagnostics(resp, model, baseUrl, fields, signal);
}

async function pilotProviderHttpError(resp: Response): Promise<PilotAiProviderError> {
  const fields = process.env.NODE_ENV === "test" ? {} : await providerErrorFields(resp);
  return { httpStatus: resp.status, ...fields };
}

function logPilotProviderHttpError(resp: Response, failure: PilotAiProviderError): void {
  if (process.env.NODE_ENV === "test") return;
  const { model, baseUrl } = resolveLLMConfig();
  logProviderDiagnostics(resp, model, baseUrl, {
    ...(failure.providerCode ? { providerCode: failure.providerCode } : {}),
    ...(failure.providerType ? { providerType: failure.providerType } : {}),
  });
}

export interface LLMOptions {
  maxTokens?: number;
  temperature?: number;
  /** Request strict JSON output. Off by default — not every gateway model supports it. */
  jsonMode?: boolean;
  /** Direct structured output for short promotional copy on supported Go models. */
  directDraft?: boolean;
  timeoutMs?: number;
  /** Caller-owned shared work deadline; cleanup remainder bounds usage settlement. */
  executionBudget?: ExecutionBudget;
  /**
   * Failures are logged without any provider text on every call: only the HTTP
   * status, or the thrown error's class name. A provider error body can echo
   * the input (OpenRouter moderation returns `metadata.flagged_input`), and a
   * network error's message or cause can carry host details; every agent prompt
   * carries owner facts or review excerpts. The P4.5 preview still passes
   * `true` so its redaction does not depend on this default.
   */
  redactErrors?: boolean;
  /**
   * OpenCode's `x-opencode-session`: one stable id per conversation, so retries
   * of one agent run share it. A fresh id is used when the caller has none.
   */
  sessionId?: string;
  /** Usage-only observation may continue after the unchanged output deadline. */
  usageSettlementTimeoutMs?: number;
  onUsageObservation?: (observation: ProviderUsageObservation) => Promise<void>;
  deferUsageSettlement?: (work: Promise<unknown>) => void;
  pilotAi?: PilotAiScope & { attemptId?: string };
}

export interface LLMUsage {
  /** Null when the gateway omitted usage — not every OpenAI-compatible one reports it. */
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface LLMResult {
  text: string;
  usage: LLMUsage;
}

export type LLMFailureCode = "ai_paused" | "ai_budget_reached" | "ai_accounting_pending" | "provider_unconfigured" | "provider_auth_failed"
  | "provider_rate_limited" | "provider_unavailable" | "timeout" | "network_error"
  | "no_model_output" | "invalid_provider_response" | "usage_record_failed" | "provider_usage_pending";
export type LLMOutcome =
  | { ok: true; result: LLMResult }
  | { ok: false; code: LLMFailureCode; retryable: boolean; status?: number; retryAfterSeconds?: number; usage?: LLMUsage; usagePending?: boolean; providerFailure?: PilotAiFailureCategory };

function readUsage(data: unknown): LLMUsage {
  const usage = (data as { usage?: Record<string, unknown> } | null)?.usage;
  const asCount = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  return {
    inputTokens: asCount(usage?.prompt_tokens),
    outputTokens: asCount(usage?.completion_tokens),
  };
}

/** Never dispose the caller's budget or let an ignored fetch abort hold the turn open. */
function requestDeadline(timeoutMs: number, budget?: ExecutionBudget) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  let rejectAbort!: (error: Error) => void;
  const interrupted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  // The signal can already be aborted before the first wait is registered.
  void interrupted.catch(() => {});
  const reject = () => rejectAbort(new DOMException("Request deadline exceeded", "AbortError"));
  controller.signal.addEventListener("abort", reject, { once: true });
  budget?.signal.addEventListener("abort", abort, { once: true });
  const remaining = Math.min(timeoutMs, budget?.remainingMs() ?? timeoutMs);
  const timer = setTimeout(abort, Math.max(0, remaining));
  if (remaining <= 0 || budget?.signal.aborted) abort();
  const check = () => {
    if (budget && (budget.signal.aborted || budget.remainingMs() <= 0)) abort();
    if (controller.signal.aborted) throw new DOMException("Request deadline exceeded", "AbortError");
  };
  return {
    signal: controller.signal,
    check,
    async wait<T>(work: Promise<T>): Promise<T> {
      const result = await Promise.race([work, interrupted]);
      check();
      return result;
    },
    dispose() {
      clearTimeout(timer);
      budget?.signal.removeEventListener("abort", abort);
      controller.signal.removeEventListener("abort", reject);
    },
    abort,
  };
}

/**
 * Metadata only, never content: an empty answer after `length` means the
 * allowance went to reasoning, which nothing else in the logs would show.
 * Shared by the tracked (task draft) and untracked paths.
 */
function logEmptyModelOutput(data: unknown, usage: LLMUsage): void {
  const first = (data as { choices?: Array<{ finish_reason?: unknown }> } | null)?.choices?.[0];
  const finishReason = first?.finish_reason;
  const details = (data as { usage?: { completion_tokens_details?: { reasoning_tokens?: unknown } } } | null)?.usage?.completion_tokens_details;
  console.error("[llm] empty model output", {
    finishReason: typeof finishReason === "string" ? finishReason : null,
    reasoningTokens: typeof details?.reasoning_tokens === "number" ? details.reasoning_tokens : null,
    outputTokens: usage.outputTokens,
  });
}

function cancelBody(body: ReadableStream<Uint8Array> | null | undefined): void {
  try { void body?.cancel().catch(() => {}); } catch { /* best-effort transport cleanup */ }
}

async function deadlineFetch(request: (signal: AbortSignal) => Promise<Response>, deadline: ReturnType<typeof requestDeadline>): Promise<Response> {
  deadline.check();
  const pending = request(deadline.signal);
  void pending.then(response => { if (deadline.signal.aborted) cancelBody(response.body); }, () => {});
  return deadline.wait(pending);
}

/**
 * Longest wait for a tracked call's usage after its output deadline. The old
 * flat 55 s cap stays the floor for every existing caller; a longer output
 * deadline (task drafts: 90 s) keeps up to 10 s of grace instead of having its
 * settlement window silently clipped to the output deadline, which recorded
 * unknown usage for a response arriving just after it.
 */
export const USAGE_SETTLEMENT_GRACE_MS = 10_000;
export function settlementCeilingMs(outputMs: number): number {
  return Math.max(55_000, outputMs + USAGE_SETTLEMENT_GRACE_MS);
}

/** Opt-in tracked transport: work abort stops I/O, while admitted accounting uses the final reserve. */
async function budgetedTrackedCompletion(request: (signal: AbortSignal) => Promise<Response>, opts: LLMOptions, budget: ExecutionBudget, pilotGate?: PilotGate): Promise<LLMOutcome> {
  const timedOut: LLMOutcome = { ok: false, code: "timeout", retryable: false, usagePending: true };
  const remaining = budget.remainingMs();
  const finalRemaining = () => Math.max(0, budget.cleanupRemainingMs?.() ?? budget.remainingMs());
  if (budget.signal.aborted || remaining <= 0) return timedOut;
  const outputMs = Math.min(opts.timeoutMs ?? 20_000, remaining);
  // Leave the unknown-observation allowance INSIDE the original final deadline.
  const collectionMs = Math.max(0, Math.min(
    Math.max(outputMs, Math.min(opts.usageSettlementTimeoutMs ?? outputMs, settlementCeilingMs(outputMs))),
    remaining, finalRemaining() - Math.min(1000, finalRemaining()),
  ));
  const deadline = requestDeadline(collectionMs, budget);
  let late = false;
  let providerRequestId: string | undefined;
  let response: Response | undefined;
  let observationStarted = false;
  const observe = async (value: ProviderUsageObservation, limitMs = finalRemaining()): Promise<void> => {
    const allowance = Math.min(limitMs, finalRemaining());
    if (allowance <= 0) throw new Error("usage_record_timeout");
    observationStarted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        opts.onUsageObservation!(value),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("usage_record_timeout")), allowance); }),
      ]);
      if (finalRemaining() <= 0) throw new Error("usage_record_timeout");
    } finally { clearTimeout(timer); }
  };
  const observePilot = async (observation: PilotAiObservation, limitMs = finalRemaining()): Promise<void> => {
    const allowance = Math.min(limitMs, finalRemaining());
    if (allowance <= 0) throw new Error("usage_record_timeout");
    observationStarted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const recorded = await Promise.race([
        reportPilotAttempt(opts, pilotGate!, observation),
        new Promise<boolean>((_, reject) => { timer = setTimeout(() => reject(new Error("usage_record_timeout")), allowance); }),
      ]);
      if (!recorded) throw new Error("usage_record_failed");
      if (finalRemaining() <= 0) throw new Error("usage_record_timeout");
    } finally { clearTimeout(timer); }
  };
  const attribution = () => providerRequestId ? { providerRequestId } : {};
  const settlement = (async (): Promise<LLMOutcome> => {
    try {
      response = await deadlineFetch(request, deadline);
      const headerId = response.headers?.get("x-request-id");
      if (headerId && /^[\w.:-]{1,200}$/.test(headerId)) providerRequestId = headerId;
      if (!response.ok) {
        if (pilotGate) {
          const failure = await pilotProviderHttpError(response);
          logPilotProviderHttpError(response, failure);
          await observePilot(pilotObservation(pilotGate.reservation.attemptId, "unknown", null, null, "provider_http_error", pilotHeaderId(response), failure));
          return pilotBlockedOutcome("ai_accounting_pending", true, { providerFailure: classifyPilotAiFailure(failure) });
        }
        const status = response.status;
        const code = status === 401 || status === 403 ? "provider_auth_failed" : status === 429 ? "provider_rate_limited" : "provider_unavailable";
        await observe({ state: status >= 500 ? "unknown" : "rejected", usage: { inputTokens: null, outputTokens: null }, reason: code, late, ...attribution() });
        const retry = response.headers?.get("retry-after");
        return { ok: false, code, status, retryable: status === 429,
          ...(status >= 500 ? { usagePending: true } : {}),
          ...(status === 429 && retry && /^\d+$/.test(retry) && Number(retry) <= 3600 ? { retryAfterSeconds: Number(retry) } : {}) };
      }
      if (pilotGate) {
        let data: unknown;
        try { data = await deadline.wait(response.json()); }
        catch { throw new Error("invalid_provider_response"); }
        const evidence = parsePilotAiJsonEvidence(data, pilotHeaderId(response));
        const observation = observationFromEvidence(pilotGate.reservation.attemptId, evidence);
        await observePilot(observation);
        if (!evidence.complete) return pilotBlockedOutcome("ai_accounting_pending", true, { usage: pilotUsage(evidence) });
        const content = (data as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message?.content;
        if (typeof content !== "string") return { ok: false, code: "invalid_provider_response", retryable: false, usage: pilotUsage(evidence) };
        if (!content.trim()) {
          logEmptyModelOutput(data, pilotUsage(evidence));
          return { ok: false, code: "no_model_output", retryable: false, usage: pilotUsage(evidence) };
        }
        return { ok: true, result: { text: content.trim(), usage: pilotUsage(evidence) } };
      }
      let data: unknown;
      try { data = await deadline.wait(response.json()); }
      catch (error) {
        if (deadline.signal.aborted) throw error;
        await observe({ state: "unknown", usage: { inputTokens: null, outputTokens: null }, reason: "invalid_provider_response", late, ...attribution() });
        return { ok: false, code: "invalid_provider_response", retryable: false, usagePending: true };
      }
      const id = (data as { id?: unknown } | null)?.id;
      if (typeof id === "string" && /^[\w.:-]{1,200}$/.test(id)) providerRequestId = id;
      const usage = readUsage(data);
      await observe({ state: "reported", usage, late, ...attribution() });
      const content = (data as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message?.content;
      if (typeof content !== "string") return { ok: false, code: "invalid_provider_response", retryable: false, usage };
      if (!content.trim()) {
        logEmptyModelOutput(data, usage);
        return { ok: false, code: "no_model_output", retryable: false, usage };
      }
      return { ok: true, result: { text: content.trim(), usage } };
    } catch (error) {
      // An already-started observation belongs to the caller's DB lifetime;
      // never launch a conflicting second write when its acknowledgement stalls.
      if (observationStarted) return pilotGate ? pilotBlockedOutcome("ai_accounting_pending", true) : { ok: false, code: "usage_record_failed", retryable: false, usagePending: true };
      const timeout = deadline.signal.aborted;
      if (pilotGate) {
        const reason = error instanceof Error && error.message === "invalid_provider_response"
          ? "invalid_provider_response" : timeout ? "timeout" : "network_error";
        try {
          await observePilot(pilotObservation(pilotGate.reservation.attemptId, "unknown", null, null, reason), 1000);
        } catch { return pilotBlockedOutcome("ai_accounting_pending", true, { providerFailure: "provider_unavailable" }); }
        return pilotBlockedOutcome("ai_accounting_pending", true, { providerFailure: "provider_unavailable" });
      }
      try {
        await observe({ state: "unknown", usage: { inputTokens: null, outputTokens: null },
          reason: timeout ? "settlement_timeout" : "network_error", late: late || timeout, ...attribution() }, 1000);
      } catch { return { ok: false, code: "usage_record_failed", retryable: false, usagePending: true }; }
      return timeout ? timedOut : { ok: false, code: "network_error", retryable: false, usagePending: true };
    } finally {
      deadline.abort();
      deadline.dispose();
      cancelBody(response?.body);
    }
  })();
  opts.deferUsageSettlement?.(settlement.then(() => undefined));
  let outputTimer: ReturnType<typeof setTimeout> | undefined;
  let abortOutput: () => void = () => {};
  const outputEnd = new Promise<LLMOutcome>(resolve => {
    abortOutput = () => { late = true; resolve(timedOut); };
    outputTimer = setTimeout(abortOutput, Math.max(0, outputMs));
    budget.signal.addEventListener("abort", abortOutput, { once: true });
    if (budget.signal.aborted) abortOutput();
  });
  try {
    const outcome = await Promise.race([settlement, outputEnd]);
    return budget.signal.aborted || budget.remainingMs() <= 0 ? timedOut : outcome;
  } finally { clearTimeout(outputTimer); budget.signal.removeEventListener("abort", abortOutput); }
}

/**
 * Tracked drafting keeps the output deadline distinct from a bounded,
 * post-response usage settlement. No late text is exposed to the caller.
 * A killed host can leave the prior durable reservation pending; it is never
 * reinterpreted as zero or permission to make another request.
 */
async function trackedCompletion(request: (signal: AbortSignal) => Promise<Response>, opts: LLMOptions, pilotGate?: PilotGate): Promise<LLMOutcome> {
  if (opts.executionBudget) return budgetedTrackedCompletion(request, opts, opts.executionBudget, pilotGate);
  const controller = new AbortController();
  const outputMs = opts.timeoutMs ?? 20_000;
  const settlementMs = Math.max(outputMs, Math.min(opts.usageSettlementTimeoutMs ?? outputMs, settlementCeilingMs(outputMs)));
  const timedOut: LLMOutcome = { ok: false, code: "timeout", retryable: false, usagePending: true };
  let late = false, closed = false;
  let providerRequestId: string | undefined;
  let closeSettlement!: (outcome: LLMOutcome) => void;
  const hardEnd = new Promise<LLMOutcome>(resolve => { closeSettlement = resolve; });
  const observe = (value: ProviderUsageObservation) => opts.onUsageObservation!(value);
  const hardTimer = setTimeout(async () => {
    closed = true;
    controller.abort();
    let outcome = timedOut;
    let observationTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (pilotGate) {
        const recorded = await Promise.race([
          reportPilotAttempt(opts, pilotGate, pilotObservation(pilotGate.reservation.attemptId, "unknown", null, null, "timeout", providerRequestId)),
          new Promise<boolean>((_, reject) => { observationTimer = setTimeout(() => reject(new Error("usage_record_timeout")), 1000); }),
        ]);
        if (!recorded) outcome = pilotBlockedOutcome("ai_accounting_pending", true);
      } else {
        await Promise.race([
          observe({ state: "unknown", usage: { inputTokens: null, outputTokens: null },
            reason: "settlement_timeout", late: true, ...(providerRequestId ? { providerRequestId } : {}) }),
          new Promise<never>((_, reject) => { observationTimer = setTimeout(() => reject(new Error("usage_record_timeout")), 1000); }),
        ]);
      }
    } catch { outcome = pilotGate ? pilotBlockedOutcome("ai_accounting_pending", true) : { ok: false, code: "usage_record_failed", retryable: false, usagePending: true }; }
    finally { clearTimeout(observationTimer); }
    closeSettlement(outcome);
  }, settlementMs);
  const work = (async (): Promise<LLMOutcome> => {
    try {
      const response = await request(controller.signal);
      if (closed) return hardEnd;
      const headerId = response.headers?.get("x-request-id");
      if (headerId && /^[\w.:-]{1,200}$/.test(headerId)) providerRequestId = headerId;
      if (!response.ok) {
        if (pilotGate) {
          const failure = await pilotProviderHttpError(response);
          logPilotProviderHttpError(response, failure);
          await reportPilotAttempt(opts, pilotGate, pilotObservation(pilotGate.reservation.attemptId, "unknown", null, null, "provider_http_error", pilotHeaderId(response), failure));
          return pilotBlockedOutcome("ai_accounting_pending", true, { providerFailure: classifyPilotAiFailure(failure) });
        }
        const code = response.status === 401 || response.status === 403 ? "provider_auth_failed"
          : response.status === 429 ? "provider_rate_limited" : "provider_unavailable";
        // Never read an error body: it can echo merchant prompts.
        await observe({ state: response.status >= 500 ? "unknown" : "rejected", usage: { inputTokens: null, outputTokens: null },
          reason: code, late, ...(providerRequestId ? { providerRequestId } : {}) });
        const retry = response.headers?.get("retry-after");
        return { ok: false, code, status: response.status, retryable: response.status === 429,
          ...(response.status >= 500 ? { usagePending: true } : {}),
          ...(response.status === 429 && retry && /^\d+$/.test(retry) && Number(retry) <= 3600 ? { retryAfterSeconds: Number(retry) } : {}) };
      }
      if (pilotGate) {
        let data: unknown;
        try { data = await response.json(); }
        catch { await reportPilotAttempt(opts, pilotGate, pilotObservation(pilotGate.reservation.attemptId, "unknown", null, null, "invalid_provider_response", providerRequestId)); return pilotBlockedOutcome("ai_accounting_pending", true, { providerFailure: "provider_unavailable" }); }
        if (closed) return hardEnd;
        const evidence = parsePilotAiJsonEvidence(data, pilotHeaderId(response));
        const recorded = await reportPilotAttempt(opts, pilotGate, observationFromEvidence(pilotGate.reservation.attemptId, evidence));
        if (!recorded || !evidence.complete) return pilotBlockedOutcome("ai_accounting_pending", true, { usage: pilotUsage(evidence) });
        const content = (data as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message?.content;
        if (typeof content !== "string") return { ok: false, code: "invalid_provider_response", retryable: false, usage: pilotUsage(evidence) };
        if (!content.trim()) logEmptyModelOutput(data, pilotUsage(evidence));
        return content.trim() ? { ok: true, result: { text: content.trim(), usage: pilotUsage(evidence) } }
          : { ok: false, code: "no_model_output", retryable: false, usage: pilotUsage(evidence) };
      }
      let data: unknown;
      try { data = await response.json(); }
      catch {
        if (closed) return hardEnd;
        await observe({ state: "unknown", usage: { inputTokens: null, outputTokens: null },
          reason: "invalid_provider_response", late, ...(providerRequestId ? { providerRequestId } : {}) });
        return { ok: false, code: "invalid_provider_response", retryable: false, usagePending: true };
      }
      if (closed) return hardEnd;
      const id = (data as { id?: unknown } | null)?.id;
      if (typeof id === "string" && /^[\w.:-]{1,200}$/.test(id)) providerRequestId = id;
      const usage = readUsage(data);
      await observe({ state: "reported", usage, late, ...(providerRequestId ? { providerRequestId } : {}) });
      const content = (data as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message?.content;
      if (typeof content !== "string") return { ok: false, code: "invalid_provider_response", retryable: false, usage };
      if (!content.trim()) logEmptyModelOutput(data, usage);
      return content.trim() ? { ok: true, result: { text: content.trim(), usage } }
        : { ok: false, code: "no_model_output", retryable: false, usage };
    } catch (error) {
      if (closed) return hardEnd;
      if (pilotGate) {
        try {
          const recorded = await reportPilotAttempt(opts, pilotGate, pilotObservation(pilotGate.reservation.attemptId, "unknown", null, null, "network_error", providerRequestId));
          if (!recorded) return pilotBlockedOutcome("ai_accounting_pending", true);
        } catch { return pilotBlockedOutcome("ai_accounting_pending", true); }
        return pilotBlockedOutcome("ai_accounting_pending", true);
      }
      try {
        await observe({ state: "unknown", usage: { inputTokens: null, outputTokens: null }, reason: "network_error", late,
          ...(providerRequestId ? { providerRequestId } : {}) });
      } catch {
        console.error("[llm] usage settlement failed", { category: "usage_record_failed" });
        return { ok: false, code: "usage_record_failed", retryable: false, usagePending: true };
      }
      void error;
      return { ok: false, code: "network_error", retryable: false, usagePending: true };
    }
  })();
  const settlement = Promise.race([work, hardEnd]).finally(() => { closed = true; clearTimeout(hardTimer); });
  opts.deferUsageSettlement?.(settlement.then(() => undefined));
  let outputTimer: ReturnType<typeof setTimeout>;
  const outputEnd = new Promise<LLMOutcome>(resolve => { outputTimer = setTimeout(() => { late = true; resolve(timedOut); }, outputMs); });
  try { return await Promise.race([settlement, outputEnd]); } finally { clearTimeout(outputTimer!); }
}

interface PilotGate { reservation: PilotAiReservation; }
type PilotAdmission =
  | { state: "inactive" }
  | { state: "blocked"; outcome: LLMOutcome }
  | { state: "active"; gate: PilotGate };

function pilotBlockedOutcome(
  code: "ai_paused" | "ai_budget_reached" | "ai_accounting_pending",
  usagePending = code === "ai_accounting_pending",
  extra: Partial<Extract<LLMOutcome, { ok: false }>> = {},
): Extract<LLMOutcome, { ok: false }> {
  return { ok: false, code, retryable: false, ...(usagePending ? { usagePending: true } : {}), ...extra };
}

function pilotHeaderId(response: Response): string | null {
  const value = response.headers?.get("x-request-id");
  return value && /^[\w.:-]{1,200}$/.test(value) ? value : null;
}

function pilotObservation(
  attemptId: string,
  state: PilotAiObservation["state"],
  inputTokens: number | null,
  outputTokens: number | null,
  reason: PilotAiObservation["reason"],
  providerRequestId?: string | null,
  providerError?: PilotAiProviderError,
): PilotAiObservation {
  return {
    attemptId, state, inputTokens, outputTokens, reason,
    ...(providerRequestId ? { providerRequestId } : {}),
    ...(providerError ? { providerError } : {}),
  };
}

async function admitPilotAttempt(opts: LLMOptions, input?: string | readonly { role: string; content: string }[]): Promise<PilotAdmission> {
  const policy = pilotAiPolicy();
  if (policy.state === "inactive") return { state: "inactive" };
  if (policy.state === "blocked") return { state: "blocked", outcome: pilotBlockedOutcome("ai_paused", false) };
  if (opts.executionBudget && (opts.executionBudget.signal.aborted || opts.executionBudget.remainingMs() <= 0)) {
    return { state: "blocked", outcome: { ok: false, code: "timeout", retryable: false } };
  }
  const scope = opts.pilotAi;
  if (!scope || !validatePilotAiScope(scope) || !policy.allowedWorkspaceIds.includes(scope.workspaceId.toLowerCase())) {
    return { state: "blocked", outcome: pilotBlockedOutcome("ai_paused", false) };
  }
  if ((scope.purpose === "assistant_draft" || scope.purpose === "campaign_generate") && !scope.runId) {
    return { state: "blocked", outcome: pilotBlockedOutcome("ai_paused", false) };
  }
  if ((scope.purpose === "studio_classify" || scope.purpose === "studio_answer") && !scope.conversationId) {
    return { state: "blocked", outcome: pilotBlockedOutcome("ai_paused", false) };
  }
  const maxTokens = opts.maxTokens ?? 1000;
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 6000) {
    return { state: "blocked", outcome: pilotBlockedOutcome("ai_paused", false) };
  }
  if (typeof input === "string") {
    if (Buffer.byteLength(JSON.stringify([{ role: "user", content: input }]), "utf8") > 48 * 1024) {
      return { state: "blocked", outcome: pilotBlockedOutcome("ai_paused", false) };
    }
  } else if (Array.isArray(input)) {
    if (input.length > 128 || input.some(message => typeof message.content !== "string")
        || Buffer.byteLength(JSON.stringify(input), "utf8") > 48 * 1024) {
      return { state: "blocked", outcome: pilotBlockedOutcome("ai_paused", false) };
    }
  }
  const attemptId = scope.attemptId ?? crypto.randomUUID();
  const reserved = await reservePilotAiAttempt({ scope, attemptId, env: process.env });
  if (!reserved.ok) return { state: "blocked", outcome: pilotBlockedOutcome(reserved.code) };
  return { state: "active", gate: { reservation: reserved.reservation } };
}

async function reportPilotAttempt(opts: LLMOptions, gate: PilotGate, observation: PilotAiObservation): Promise<boolean> {
  if (opts.onUsageObservation) {
    const providerObservation: ProviderUsageObservation = {
      state: observation.state,
      usage: { inputTokens: observation.inputTokens, outputTokens: observation.outputTokens },
      ...(observation.providerRequestId ? { providerRequestId: observation.providerRequestId } : {}),
      reason: observation.reason,
    };
    try {
      await opts.onUsageObservation(providerObservation);
    } catch {
      try {
        await settlePilotAiAttempt({
          reservation: gate.reservation,
          observation: { ...observation, state: "unknown", reason: "settlement_record_failed", providerRequestId: undefined },
        });
      } catch { /* The reservation remains pending and blocks the next call. */ }
      return false;
    }
  }
  try {
    const settled = await settlePilotAiAttempt({ reservation: gate.reservation, observation });
    return settled.ok;
  } catch {
    return false;
  }
}

function pilotUsage(evidence: { inputTokens: number | null; outputTokens: number | null }): LLMUsage {
  return { inputTokens: evidence.inputTokens, outputTokens: evidence.outputTokens };
}

/**
 * Returns the completion AND its token usage.
 *
 * The usage half exists because the response body always carried it and this
 * function threw it away, reading only choices[0].message.content. Nothing could
 * therefore measure what an LLM call cost — and docs/v0.2-plan.md section 7.1
 * flags that as a sequencing hazard: add agent_runs.cost before usage is
 * available and the column ships permanently null, exactly as leads.lead_score
 * did.
 *
 * Still returns null on every failure — timeout, missing key, non-2xx, malformed
 * response — so callers keep their single "no completion" branch.
 */
export async function llmCompleteDetailed(prompt: string, opts: LLMOptions = {}): Promise<LLMOutcome> {
  // P3.5d backstop: every caller already handles null, so an AI pause stops
  // report summaries and translations too, before any network call.
  if (pauseState().ai) {
    logPauseRefusal("llm");
    return { ok: false, code: "ai_paused", retryable: false };
  }
  const { apiKey, baseUrl, model, configured, usingOpenCodeBase } = resolveLLMConfig();

  if (!configured || !apiKey) {
    console.error("[llm] unavailable", { category: "provider_unconfigured" });
    return { ok: false, code: "provider_unconfigured", retryable: false };
  }

  let admission: PilotAdmission = { state: "inactive" };
  if (pilotAiPolicy().state !== "inactive") {
    admission = await admitPilotAttempt(opts, prompt);
    if (admission.state === "blocked") return admission.outcome;
  }
  const request = (signal: AbortSignal) => fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "HTTP-Referer": REFERER,
      "User-Agent": USER_AGENT,
      ...(usingOpenCodeBase ? { "x-opencode-session": pilotSessionId(opts) } : {}),
    },
    body: JSON.stringify({
      model, messages: [{ role: "user", content: prompt }], max_tokens: opts.maxTokens ?? 1000,
      temperature: opts.temperature ?? 0.5,
      ...(opts.jsonMode ? { response_format: { type: "json_object" } } : {}),
      // Reasoning can consume the whole output allowance before any JSON is returned.
      ...(opts.jsonMode && ((usingOpenCodeBase && model === "longcat-2.5-preview-free") ||
        (opts.directDraft && baseUrl === OPENCODE_BASE_URL && model === OPENCODE_MODEL))
        ? { thinking: { type: "disabled" } } : {}),
    }),
    signal,
  });
  if (admission.state === "active") return trackedCompletion(request, opts, admission.gate);
  if (opts.onUsageObservation) return trackedCompletion(request, opts);

  const controller = requestDeadline(opts.timeoutMs ?? 20000, opts.executionBudget);
  let response: Response | undefined;

  try {
    const resp = response = await deadlineFetch(request, controller);

    if (!resp.ok) {
      // The body is never read: it can echo the prompt.
      const diagnostics = logProviderError(resp, model, baseUrl, opts.executionBudget ? controller.signal : undefined);
      if (opts.executionBudget) await controller.wait(diagnostics);
      else await diagnostics;
      const status = resp.status;
      const rawRetry = resp.headers?.get("retry-after");
      const retrySeconds = rawRetry && /^\d+$/.test(rawRetry) ? Number(rawRetry) : rawRetry ? Math.ceil((Date.parse(rawRetry) - Date.now()) / 1000) : NaN;
      return { ok: false, status,
        code: status === 401 || status === 403 ? "provider_auth_failed" : status === 429 ? "provider_rate_limited" : "provider_unavailable",
        retryable: status === 429 || status >= 500,
        ...(status === 429 && Number.isFinite(retrySeconds) && retrySeconds >= 0 && retrySeconds <= 3600 ? { retryAfterSeconds: retrySeconds } : {}),
      };
    }

    let data: unknown;
    try { data = await controller.wait(resp.json()); }
    catch (error) {
      if (controller.signal.aborted) throw error;
      return { ok: false, code: "invalid_provider_response", retryable: false };
    }
    const choices = data && typeof data === "object" ? (data as { choices?: unknown }).choices : undefined;
    const first: unknown = Array.isArray(choices) ? choices[0] : undefined;
    const message = first && typeof first === "object" ? (first as { message?: unknown }).message : undefined;
    const content = message && typeof message === "object" ? (message as { content?: unknown }).content : undefined;
    const usage = readUsage(data);
    if (typeof content !== "string") return { ok: false, code: "invalid_provider_response", retryable: false, usage };
    const text = content.trim();
    if (!text) logEmptyModelOutput(data, usage);
    return text ? { ok: true, result: { text, usage } } : { ok: false, code: "no_model_output", retryable: false, usage };
  } catch (err) {
    const name = typeof (err as { name?: unknown } | null)?.name === "string" ? (err as { name: string }).name : "unknown";
    console.error("[llm] request failed", { error: name });
    return { ok: false, code: controller.signal.aborted || name === "AbortError" ? "timeout" : "network_error", retryable: true };
  } finally {
    controller.dispose();
    if (opts.executionBudget) { controller.abort(); cancelBody(response?.body); }
  }
}

/** Compatibility adapter for summary/translation callers. */
export async function llmComplete(prompt: string, opts: LLMOptions = {}): Promise<LLMResult | null> {
  const outcome = await llmCompleteDetailed(prompt, opts);
  return outcome.ok ? outcome.result : null;
}

// ---------------------------------------------------------------------------
// Multi-message chat and streaming (Conversation Studio, design §6.3)
//
// Additive on purpose: `llmComplete`/`llmCompleteDetailed` are untouched so
// every existing caller keeps byte-compatible behaviour. The two helpers below
// speak the same OpenAI-compatible gateway, with the same configuration
// resolution, error mapping, usage reading and timeouts.
// ---------------------------------------------------------------------------

export const LLM_CHAT_ROLES = ["system", "user", "assistant"] as const;

/** One OpenAI-compatible chat message. Content is always plain text here. */
export interface LLMChatMessage {
  role: (typeof LLM_CHAT_ROLES)[number];
  content: string;
}

const MAX_TIMEOUT_MS = 55_000;

function chatHeaders(apiKey: string, usingOpenCodeBase: boolean, opts: LLMOptions): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "HTTP-Referer": REFERER,
    "User-Agent": USER_AGENT,
    ...(usingOpenCodeBase ? { "x-opencode-session": pilotSessionId(opts) } : {}),
  };
}

function pilotSessionId(opts: LLMOptions): string {
  return opts.sessionId ?? opts.pilotAi?.providerSessionId ?? crypto.randomUUID();
}

function chatBody(model: string, messages: LLMChatMessage[], opts: LLMOptions, usingOpenCodeBase: boolean, stream: boolean) {
  return {
    model,
    // Only the documented role/content pair is forwarded: nothing caller-shaped
    // (no tool calls, no names) can leak into a provider request.
    messages: messages.map((message) => ({ role: message.role, content: message.content })),
    max_tokens: opts.maxTokens ?? 1000,
    temperature: opts.temperature ?? 0.5,
    ...(stream ? { stream: true } : {}),
    ...(opts.jsonMode ? { response_format: { type: "json_object" } } : {}),
    ...(usingOpenCodeBase && model === "longcat-2.5-preview-free" && opts.jsonMode ? { thinking: { type: "disabled" } } : {}),
  };
}

/**
 * The multi-turn sibling of `llmCompleteDetailed`: same gateway, same error
 * mapping and usage shape, but it forwards an ordered message array instead of
 * wrapping one prompt in a user message.
 */
export async function llmChatDetailed(messages: LLMChatMessage[], opts: LLMOptions = {}): Promise<LLMOutcome> {
  if (pauseState().ai) {
    logPauseRefusal("llm");
    return { ok: false, code: "ai_paused", retryable: false };
  }
  const { apiKey, baseUrl, model, configured, usingOpenCodeBase } = resolveLLMConfig();
  if (!configured || !apiKey) {
    console.error("[llm] unavailable", { category: "provider_unconfigured" });
    return { ok: false, code: "provider_unconfigured", retryable: false };
  }

  let admission: PilotAdmission = { state: "inactive" };
  if (pilotAiPolicy().state !== "inactive") {
    admission = await admitPilotAttempt(opts, messages);
    if (admission.state === "blocked") return admission.outcome;
  }
  const request = (signal: AbortSignal) => fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: chatHeaders(apiKey, usingOpenCodeBase, opts),
    body: JSON.stringify(chatBody(model, messages, opts, usingOpenCodeBase, false)),
    signal,
  });
  if (admission.state === "active") return trackedCompletion(request, opts, admission.gate);
  if (opts.onUsageObservation) return trackedCompletion(request, opts);

  const controller = requestDeadline(opts.timeoutMs ?? 20000, opts.executionBudget);
  let response: Response | undefined;

  try {
    const resp = response = await deadlineFetch(request, controller);
    if (!resp.ok) {
      // The body is never read: it can echo the prompt.
      const diagnostics = logProviderError(resp, model, baseUrl, opts.executionBudget ? controller.signal : undefined);
      if (opts.executionBudget) await controller.wait(diagnostics);
      else await diagnostics;
      const status = resp.status;
      const rawRetry = resp.headers?.get("retry-after");
      const retrySeconds = rawRetry && /^\d+$/.test(rawRetry) ? Number(rawRetry) : rawRetry ? Math.ceil((Date.parse(rawRetry) - Date.now()) / 1000) : NaN;
      return {
        ok: false,
        status,
        code: status === 401 || status === 403 ? "provider_auth_failed" : status === 429 ? "provider_rate_limited" : "provider_unavailable",
        retryable: status === 429 || status >= 500,
        ...(status === 429 && Number.isFinite(retrySeconds) && retrySeconds >= 0 && retrySeconds <= 3600 ? { retryAfterSeconds: retrySeconds } : {}),
      };
    }

    let data: unknown;
    try { data = await controller.wait(resp.json()); }
    catch (error) {
      if (controller.signal.aborted) throw error;
      return { ok: false, code: "invalid_provider_response", retryable: false };
    }
    const choices = data && typeof data === "object" ? (data as { choices?: unknown }).choices : undefined;
    const first: unknown = Array.isArray(choices) ? choices[0] : undefined;
    const message = first && typeof first === "object" ? (first as { message?: unknown }).message : undefined;
    const content = message && typeof message === "object" ? (message as { content?: unknown }).content : undefined;
    const usage = readUsage(data);
    if (typeof content !== "string") return { ok: false, code: "invalid_provider_response", retryable: false, usage };
    const text = content.trim();
    return text ? { ok: true, result: { text, usage } } : { ok: false, code: "no_model_output", retryable: false, usage };
  } catch (err) {
    const name = typeof (err as { name?: unknown } | null)?.name === "string" ? (err as { name: string }).name : "unknown";
    console.error("[llm] request failed", { error: name });
    return { ok: false, code: controller.signal.aborted || name === "AbortError" ? "timeout" : "network_error", retryable: true };
  } finally {
    controller.dispose();
    if (opts.executionBudget) { controller.abort(); cancelBody(response?.body); }
  }
}

/** A stream failure before or after the first token, distinguished by `text`. */
export type LLMStreamFailureCode = LLMFailureCode | "stream_interrupted";

export type LLMStreamOutcome =
  | { ok: true; result: LLMResult; streamed: boolean }
  | {
      ok: false;
      code: LLMStreamFailureCode;
      retryable: boolean;
      status?: number;
      retryAfterSeconds?: number;
      usage?: LLMUsage;
      usagePending?: boolean;
      /** What arrived before the stream broke; the orchestrator stores it visibly. */
      text?: string;
      streamed?: boolean;
      providerFailure?: PilotAiFailureCategory;
    };

interface StreamFrame {
  done: boolean;
  text: string | null;
  usage: LLMUsage | null;
  payload: Record<string, unknown> | null;
}

/**
 * One SSE `data:` line from an OpenAI-compatible stream. Anything that is not a
 * content frame, a usage frame or `[DONE]` is a comment/keep-alive and ignored —
 * a malformed frame must not break an otherwise healthy answer.
 */
function parseStreamFrame(line: string): StreamFrame | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  const data = trimmed.slice(5).trim();
  if (!data) return null;
  if (data === "[DONE]") return { done: true, text: null, usage: null, payload: null };
  let payload: unknown;
  try { payload = JSON.parse(data); } catch { return null; }
  if (!payload || typeof payload !== "object") return null;
  const choices = (payload as { choices?: unknown }).choices;
  const first: unknown = Array.isArray(choices) ? choices[0] : undefined;
  const delta = first && typeof first === "object" ? (first as { delta?: unknown }).delta : undefined;
  const message = first && typeof first === "object" ? (first as { message?: unknown }).message : undefined;
  const deltaContent = delta && typeof delta === "object" ? (delta as { content?: unknown }).content : undefined;
  const messageContent = message && typeof message === "object" ? (message as { content?: unknown }).content : undefined;
  const content = typeof deltaContent === "string" ? deltaContent : typeof messageContent === "string" ? messageContent : null;
  const usageRaw = (payload as { usage?: unknown }).usage;
  const usage = usageRaw && typeof usageRaw === "object" ? readUsage(payload) : null;
  const hasId = typeof (payload as { id?: unknown }).id === "string";
  if (content === null && usage === null && !hasId) return null;
  return { done: false, text: content, usage, payload: payload as Record<string, unknown> };
}

async function pilotChatStreamDetailed(
  messages: LLMChatMessage[],
  opts: LLMOptions,
  onDelta: (text: string) => void,
  gate: PilotGate,
  config: { apiKey: string; baseUrl: string; model: string; usingOpenCodeBase: boolean },
  timeoutMs: number,
): Promise<LLMStreamOutcome> {
  const { apiKey, baseUrl, model, usingOpenCodeBase } = config;
  const controller = requestDeadline(timeoutMs, opts.executionBudget);
  let response: Response | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let text = "";
  let sawToken = false;
  let transportClosed = false;
  const closeTransport = () => {
    if (transportClosed) return;
    transportClosed = true;
    controller.abort();
    if (reader) { try { void reader.cancel().catch(() => {}); } catch { /* best-effort cleanup */ } }
    else cancelBody(response?.body);
  };
  const blocked = (
    evidence: { inputTokens: number | null; outputTokens: number | null },
    partial = text,
    providerFailure?: PilotAiFailureCategory,
  ): LLMStreamOutcome => ({
    ok: false, code: "ai_accounting_pending", retryable: false, usagePending: true, streamed: true,
    ...(partial ? { text: partial } : {}), usage: pilotUsage(evidence),
    ...(providerFailure ? { providerFailure } : {}),
  });
  try {
    let resp: Response;
    try {
      const request = (signal: AbortSignal) => fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: chatHeaders(apiKey, usingOpenCodeBase, opts),
        body: JSON.stringify(chatBody(model, messages, opts, usingOpenCodeBase, true)),
        signal,
      });
      resp = response = opts.executionBudget ? await deadlineFetch(request, controller) : await request(controller.signal);
    } catch {
      const reason = controller.signal.aborted ? "timeout" : "network_error";
      await reportPilotAttempt(opts, gate, pilotObservation(gate.reservation.attemptId, "unknown", null, null, reason));
      return blocked({ inputTokens: null, outputTokens: null }, "", "provider_unavailable");
    }
    if (!resp.ok) {
      const failure = await pilotProviderHttpError(resp);
      logPilotProviderHttpError(resp, failure);
      await reportPilotAttempt(opts, gate, pilotObservation(gate.reservation.attemptId, "unknown", null, null, "provider_http_error", pilotHeaderId(resp), failure));
      return blocked({ inputTokens: null, outputTokens: null }, "", classifyPilotAiFailure(failure));
    }
    if (!resp.body) {
      await reportPilotAttempt(opts, gate, pilotObservation(gate.reservation.attemptId, "unknown", null, null, "invalid_provider_response", pilotHeaderId(resp)));
      return blocked({ inputTokens: null, outputTokens: null }, "", "provider_unavailable");
    }

    reader = resp.body.getReader();
    const evidence = createPilotAiStreamEvidence(pilotHeaderId(resp));
    const decoder = new TextDecoder();
    let buffer = "";
    let finished = false;
    const consume = (line: string) => {
      if (opts.executionBudget) controller.check();
      const frame = parseStreamFrame(line);
      if (!frame) return;
      if (frame.payload) evidence.observe(frame.payload);
      if (frame.done) { finished = true; return; }
      if (frame.text !== null && frame.text !== "") {
        sawToken = true;
        text += frame.text;
        try { onDelta(frame.text); } catch { /* the reader went away; keep the text */ }
      }
    };
    try {
      while (!finished) {
        if (opts.executionBudget) controller.check();
        const { done, value } = opts.executionBudget ? await controller.wait(reader.read()) : await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf("\n");
        while (index >= 0) {
          consume(buffer.slice(0, index).replace(/\r$/, ""));
          buffer = buffer.slice(index + 1);
          if (finished) break;
          index = buffer.indexOf("\n");
        }
      }
      if (!finished && buffer.trim()) consume(buffer);
    } catch {
      const reason = controller.signal.aborted ? "timeout" : sawToken ? "stream_interrupted" : "network_error";
      const result = evidence.finish(false);
      await reportPilotAttempt(opts, gate, observationFromEvidence(gate.reservation.attemptId, { ...result, reason, complete: false }));
      return blocked(result, undefined, "provider_unavailable");
    }

    const result = evidence.finish(finished);
    const recorded = await reportPilotAttempt(opts, gate, observationFromEvidence(gate.reservation.attemptId, result));
    if (!result.complete || !recorded) return blocked(result);
    const trimmed = text.trim();
    if (!trimmed) {
      const remaining = opts.executionBudget?.remainingMs();
      if (opts.executionBudget && (opts.executionBudget.signal.aborted || (remaining ?? 0) <= 0)) {
        return { ok: false, code: "timeout", retryable: false, streamed: true };
      }
      const { attemptId: _attemptId, ...scope } = opts.pilotAi!;
      const outcome = await llmChatDetailed(messages, {
        ...opts, timeoutMs: remaining === undefined ? timeoutMs : Math.min(timeoutMs, remaining),
        pilotAi: scope,
      });
      return outcome.ok
        ? { ok: true, result: outcome.result, streamed: false }
        : { ...outcome, streamed: false };
    }
    return { ok: true, result: { text: trimmed, usage: pilotUsage(result) }, streamed: true };
  } catch {
    try {
      await reportPilotAttempt(opts, gate, pilotObservation(gate.reservation.attemptId, "unknown", null, null, "network_error"));
    } catch { /* reservation stays blocking */ }
    return blocked({ inputTokens: null, outputTokens: null }, "", "provider_unavailable");
  } finally {
    controller.dispose();
    if (opts.executionBudget) closeTransport();
  }
}

/**
 * Streaming sibling of `llmChatDetailed` (design §6.3).
 *
 * Calls `onDelta` per content fragment and resolves the concatenated text and
 * usage. A stream that fails **before the first token** falls back once to the
 * non-streaming call; after the first token the partial text is returned with
 * `code: "stream_interrupted"` so the caller can store what did arrive and
 * label it honestly. `onDelta` is best-effort: a disconnected client must not
 * turn a provider answer into a failed request.
 */
export async function llmChatStreamDetailed(
  messages: LLMChatMessage[],
  opts: LLMOptions,
  onDelta: (text: string) => void,
): Promise<LLMStreamOutcome> {
  if (pauseState().ai) {
    logPauseRefusal("llm");
    return { ok: false, code: "ai_paused", retryable: false, streamed: true };
  }
  const { apiKey, baseUrl, model, configured, usingOpenCodeBase } = resolveLLMConfig();
  if (!configured || !apiKey) {
    console.error("[llm] unavailable", { category: "provider_unconfigured" });
    return { ok: false, code: "provider_unconfigured", retryable: false, streamed: true };
  }
  let admission: PilotAdmission = { state: "inactive" };
  if (pilotAiPolicy().state !== "inactive") {
    admission = await admitPilotAttempt(opts, messages);
    if (admission.state === "blocked") {
      return { ...(admission.outcome as Extract<LLMOutcome, { ok: false }>), streamed: true } as LLMStreamOutcome;
    }
  }

  const timeoutMs = Math.min(opts.timeoutMs ?? 20_000, MAX_TIMEOUT_MS);
  if (admission.state === "active") {
    return pilotChatStreamDetailed(messages, opts, onDelta, admission.gate, { apiKey, baseUrl, model, usingOpenCodeBase }, timeoutMs);
  }
  const controller = requestDeadline(timeoutMs, opts.executionBudget);
  let response: Response | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let text = "";
  let usage: LLMUsage = { inputTokens: null, outputTokens: null };
  let sawToken = false;
  let transportClosed = false;
  const closeTransport = () => {
    if (transportClosed) return;
    transportClosed = true;
    controller.abort();
    if (reader) { try { void reader.cancel().catch(() => {}); } catch { /* best-effort cleanup */ } }
    else cancelBody(response?.body);
  };
  const timeoutFailure = (): LLMStreamOutcome => ({ ok: false, code: "timeout", retryable: false, usagePending: true, streamed: true,
    ...(opts.executionBudget ? { ...(text ? { text } : {}), usage } : {}),
  });

  // The one non-streaming retry, only while nothing has been shown to the owner.
  const fallback = async (): Promise<LLMStreamOutcome> => {
    if (opts.executionBudget && (controller.signal.aborted || opts.executionBudget.signal.aborted || opts.executionBudget.remainingMs() <= 0)) return timeoutFailure();
    controller.dispose();
    if (opts.executionBudget) closeTransport();
    const outcome = await llmChatDetailed(messages, { ...opts, timeoutMs });
    return outcome.ok
      ? { ok: true, result: outcome.result, streamed: false }
      : { ...outcome, streamed: false };
  };

  try {
    let resp: Response;
    try {
      const request = (signal: AbortSignal) => fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: chatHeaders(apiKey, usingOpenCodeBase, opts),
        body: JSON.stringify(chatBody(model, messages, opts, usingOpenCodeBase, true)),
        signal,
      });
      resp = response = opts.executionBudget ? await deadlineFetch(request, controller) : await request(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return timeoutFailure();
      void error;
      return await fallback();
    }
    if (!resp.ok) {
      const diagnostics = logProviderError(resp, model, baseUrl, opts.executionBudget ? controller.signal : undefined);
      if (opts.executionBudget) await controller.wait(diagnostics);
      else await diagnostics;
      return await fallback();
    }
    const body = resp.body;
    if (!body) return await fallback();

    reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finished = false;

    const consume = (line: string) => {
      if (opts.executionBudget) controller.check();
      const frame = parseStreamFrame(line);
      if (!frame) return;
      if (frame.done) { finished = true; return; }
      if (frame.usage) usage = frame.usage;
      if (frame.text !== null && frame.text !== "") {
        sawToken = true;
        text += frame.text;
        try { onDelta(frame.text); } catch { /* the reader went away; keep the text */ }
      }
    };

    try {
      while (!finished) {
        if (opts.executionBudget) controller.check();
        const { done, value } = opts.executionBudget ? await controller.wait(reader.read()) : await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf("\n");
        while (index >= 0) {
          consume(buffer.slice(0, index).replace(/\r$/, ""));
          buffer = buffer.slice(index + 1);
          if (finished) break;
          index = buffer.indexOf("\n");
        }
      }
      if (!finished && buffer.trim()) consume(buffer);
    } catch (error) {
      if (controller.signal.aborted) return timeoutFailure();
      void error;
      // A broken transport after a token is a partial answer, not a silent one.
      return sawToken
        ? { ok: false, code: "stream_interrupted", retryable: false, text, usage, streamed: true }
        : await fallback();
    }

    const trimmed = text.trim();
    if (!trimmed) return sawToken ? { ok: false, code: "no_model_output", retryable: false, usage, streamed: true } : await fallback();
    return { ok: true, result: { text: trimmed, usage }, streamed: true };
  } catch (error) {
    if (controller.signal.aborted) return timeoutFailure();
    throw error;
  } finally {
    controller.dispose();
    if (opts.executionBudget) closeTransport();
  }
}
