import "server-only";
import { createHash } from "node:crypto";

export const PILOT_AI_BRANCH = "codex/studio-reliability-pilot" as const;
export const PILOT_AI_MODEL = "deepseek-v4.1-flash" as const;
export const PILOT_AI_BASE_URL = "https://opencode.ai/inference/go/v1" as const;
export const PILOT_AI_MAX_ATTEMPTS = 20 as const;
export const PILOT_AI_MAX_SESSION_RESERVATIONS = 3 as const;
export const PILOT_AI_BUCKET_PREFIX = "studio-preview-ai:" as const;

export type PilotAiPurpose = "studio_classify" | "studio_answer" | "assistant_draft" | "campaign_generate";
export type PilotAiBlockReason = "pilot_branch_mismatch" | "pilot_budget_invalid" | "pilot_cohort_invalid"
  | "pilot_provider_invalid" | "pilot_session_invalid" | "pilot_owner_allowance_invalid";

export interface PilotAiScope {
  workspaceId: string;
  actorId: string;
  purpose: PilotAiPurpose;
  conversationId?: string;
  runId?: string;
  providerSessionId: string;
}

export interface PilotAiAttemptScope extends PilotAiScope {
  attemptId: string;
}

/** Allowlisted transport metadata only. Provider messages and raw bodies are never stored. */
export interface PilotAiProviderError {
  httpStatus: number;
  providerCode?: string;
  providerType?: string;
}

export const pilotAiFailureCategories = ["allowance_exhausted", "rate_limited", "configuration", "provider_unavailable"] as const;
export type PilotAiFailureCategory = (typeof pilotAiFailureCategories)[number];

/** Reduce provider diagnostics to one owner-safe cause. Raw provider messages never enter this function. */
export function classifyPilotAiFailure(error: PilotAiProviderError): PilotAiFailureCategory {
  const detail = `${error.providerCode ?? ""} ${error.providerType ?? ""}`.toLowerCase();
  const includesAny = (tokens: readonly string[]) => tokens.some(token => detail.includes(token));
  if (includesAny(["insufficient_quota", "quota_exceeded", "usage_limit", "allowance", "billing", "credit", "payment_required", "exhausted", "plan_limit", "subscription"])) {
    return "allowance_exhausted";
  }
  if (includesAny(["rate_limit", "rate_limited", "too_many_requests", "throttl", "requests_per_", "tokens_per_"])) return "rate_limited";
  if (includesAny(["invalid_api_key", "authentication", "unauthorized", "forbidden", "invalid_model", "model_not_found", "missing_session", "invalid_request", "unsupported_parameter", "configuration", "config", "not_found"])) {
    return "configuration";
  }
  if (error.httpStatus === 402) return "allowance_exhausted";
  if (error.httpStatus === 429) return "rate_limited";
  if (error.httpStatus === 401 || error.httpStatus === 403 || [400, 404, 405, 409, 410, 412, 413, 414, 415, 422, 423].includes(error.httpStatus)) {
    return "configuration";
  }
  return "provider_unavailable";
}

export type PilotAiReconciliationSource = "provider_usage_export" | "provider_rejection_confirmation";
export type PilotAiReconciliationDisposition = "reported" | "rejected_unbilled";

/** Verified, signed operator evidence for a previously pending or unknown slot. */
export interface PilotAiReconciliation {
  version: 1;
  budgetDigest: string;
  slot: number;
  attemptId: string;
  workspaceId: string;
  providerSessionId: string;
  operatorId: string;
  provider: "opencode";
  model: typeof PILOT_AI_MODEL;
  issuedAt: string;
  evidenceSha256: string;
  statementSha256: string;
  evidenceSource: PilotAiReconciliationSource;
  disposition: PilotAiReconciliationDisposition;
  providerRequestId?: string;
  inputTokens: number;
  outputTokens: number;
}

export interface PilotAiObservation {
  attemptId: string;
  state: "reported" | "unknown" | "rejected";
  inputTokens: number | null;
  outputTokens: number | null;
  providerRequestId?: string;
  providerError?: PilotAiProviderError;
  reason:
    | "ok"
    | "deadline_before_dispatch"
    | "provider_http_error"
    | "network_error"
    | "timeout"
    | "stream_interrupted"
    | "invalid_provider_response"
    | "missing_provider_request_id"
    | "incomplete_usage"
    | "settlement_record_failed"
    | "conflicting_evidence"
    | "provider_rejected_unbilled";
}

export interface PilotAiReservation {
  bucketKey: string;
  budgetDigest: string;
  slot: number;
  attemptId: string;
}

export type PilotAiReserveResult =
  | { ok: true; reservation: PilotAiReservation }
  | { ok: false; code: "ai_paused" | "ai_budget_reached" | "ai_accounting_pending" };

export type PilotAiPolicy =
  | { state: "inactive" }
  | {
    state: "active";
    bucketKey: string;
    budgetDigest: string;
    allowedWorkspaceIds: readonly string[];
    /** Operator-approved reservation session. All turns in its window share this ID. */
    sessionId: string;
    /** Application-enforced ceiling for the approved session, below the global 20-slot ledger. */
    sessionMaxReservations: number;
    /** Maximum reservations one owner workspace may consume during this budget. */
    ownerMaxReservations: number;
  }
  | { state: "blocked"; reason: PilotAiBlockReason };

const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const BUDGET_ID_RE = /^[a-z0-9_-]{1,80}$/i;
const PURPOSES: ReadonlySet<string> = new Set(["studio_classify", "studio_answer", "assistant_draft", "campaign_generate"]);
const REASONS: ReadonlySet<string> = new Set([
  "ok", "deadline_before_dispatch", "provider_http_error", "network_error", "timeout",
  "stream_interrupted", "invalid_provider_response", "missing_provider_request_id",
  "incomplete_usage", "settlement_record_failed", "conflicting_evidence", "provider_rejected_unbilled",
]);
const PROVIDER_ID_RE = /^[\w.:-]{1,200}$/;
const PROVIDER_DETAIL_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const MAX_PROVIDER_TOKENS = 2_147_483_647;

function isValidProviderError(value: unknown): value is PilotAiProviderError {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const error = value as Record<string, unknown>;
  if (Object.keys(error).some(key => !["httpStatus", "providerCode", "providerType"].includes(key))) return false;
  if (!Number.isInteger(error.httpStatus) || (error.httpStatus as number) < 100 || (error.httpStatus as number) > 599) return false;
  if (error.providerCode !== undefined && (typeof error.providerCode !== "string" || !PROVIDER_DETAIL_RE.test(error.providerCode))) return false;
  if (error.providerType !== undefined && (typeof error.providerType !== "string" || !PROVIDER_DETAIL_RE.test(error.providerType))) return false;
  return true;
}

export function validatePilotAiScope(value: unknown): value is PilotAiScope {
  if (!value || typeof value !== "object") return false;
  const scope = value as Record<string, unknown>;
  if (typeof scope.workspaceId !== "string" || !UUID_RE.test(scope.workspaceId)) return false;
  if (typeof scope.actorId !== "string" || !UUID_RE.test(scope.actorId)) return false;
  if (typeof scope.providerSessionId !== "string" || !UUID_RE.test(scope.providerSessionId)) return false;
  if (typeof scope.purpose !== "string" || !PURPOSES.has(scope.purpose)) return false;
  if (scope.conversationId !== undefined && (typeof scope.conversationId !== "string" || !UUID_RE.test(scope.conversationId))) return false;
  if (scope.runId !== undefined && (typeof scope.runId !== "string" || !UUID_RE.test(scope.runId))) return false;
  return true;
}

export function isValidPilotAiObservation(value: unknown): value is PilotAiObservation {
  if (!value || typeof value !== "object") return false;
  const observation = value as Record<string, unknown>;
  if (typeof observation.attemptId !== "string" || !UUID_RE.test(observation.attemptId)) return false;
  if (!["reported", "unknown", "rejected"].includes(String(observation.state))) return false;
  if (typeof observation.reason !== "string" || !REASONS.has(observation.reason)) return false;
  const token = (count: unknown) => count === null || (typeof count === "number" && Number.isSafeInteger(count) && count >= 0);
  if (!token(observation.inputTokens) || !token(observation.outputTokens)) return false;
  if (observation.providerRequestId !== undefined && (typeof observation.providerRequestId !== "string" || !PROVIDER_ID_RE.test(observation.providerRequestId))) return false;
  if (observation.providerError !== undefined && (observation.reason !== "provider_http_error" || !isValidProviderError(observation.providerError))) return false;
  return true;
}

export function isValidProviderRequestId(value: unknown): value is string {
  return typeof value === "string" && PROVIDER_ID_RE.test(value);
}

export function isValidPilotAiReconciliation(value: unknown): value is PilotAiReconciliation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const required = [
    "version", "budgetDigest", "slot", "attemptId", "workspaceId", "providerSessionId", "operatorId",
    "provider", "model", "issuedAt", "evidenceSha256", "statementSha256", "evidenceSource", "disposition",
    "inputTokens", "outputTokens",
  ];
  if (required.some(key => !(key in record)) || Object.keys(record).some(key => !required.includes(key) && key !== "providerRequestId")) return false;
  if (record.version !== 1 || typeof record.budgetDigest !== "string" || !SHA256_RE.test(record.budgetDigest)) return false;
  if (!Number.isSafeInteger(record.slot) || (record.slot as number) < 1 || (record.slot as number) > PILOT_AI_MAX_ATTEMPTS) return false;
  for (const key of ["attemptId", "workspaceId", "providerSessionId", "operatorId"]) {
    if (typeof record[key] !== "string" || !UUID_RE.test(record[key] as string)) return false;
  }
  if (record.provider !== "opencode" || record.model !== PILOT_AI_MODEL) return false;
  if (typeof record.issuedAt !== "string" || !Number.isFinite(Date.parse(record.issuedAt))
      || new Date(record.issuedAt).toISOString() !== record.issuedAt) return false;
  if (typeof record.evidenceSha256 !== "string" || !SHA256_RE.test(record.evidenceSha256)
      || typeof record.statementSha256 !== "string" || !SHA256_RE.test(record.statementSha256)) return false;
  if (!["provider_usage_export", "provider_rejection_confirmation"].includes(String(record.evidenceSource))) return false;
  if (!["reported", "rejected_unbilled"].includes(String(record.disposition))) return false;
  if (record.providerRequestId !== undefined && !isValidProviderRequestId(record.providerRequestId)) return false;
  const token = (count: unknown) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0 && count <= MAX_PROVIDER_TOKENS;
  if (!token(record.inputTokens) || !token(record.outputTokens)) return false;
  if (record.disposition === "reported") {
    return record.evidenceSource === "provider_usage_export" && isValidProviderRequestId(record.providerRequestId)
      && (record.inputTokens !== 0 || record.outputTokens !== 0);
  }
  return record.evidenceSource === "provider_rejection_confirmation" && record.inputTokens === 0 && record.outputTokens === 0;
}

/** The effective observation produced by an audited reconciliation. Raw usage is retained separately. */
export function reconciledPilotObservation(record: PilotAiReconciliation): PilotAiObservation {
  if (record.disposition === "reported") {
    return {
      attemptId: record.attemptId,
      state: "reported",
      inputTokens: record.inputTokens,
      outputTokens: record.outputTokens,
      providerRequestId: record.providerRequestId!,
      reason: "ok",
    };
  }
  return {
    attemptId: record.attemptId,
    state: "rejected",
    inputTokens: 0,
    outputTokens: 0,
    ...(record.providerRequestId ? { providerRequestId: record.providerRequestId } : {}),
    reason: "provider_rejected_unbilled",
  };
}

export function pilotAiBucketKey(budgetId: string): string {
  return `${PILOT_AI_BUCKET_PREFIX}${budgetId}`;
}

export function pilotAiBudgetDigest(bucketKey: string): string {
  return createHash("sha256").update(bucketKey).digest("hex");
}

export function pilotAiIdempotencyKey(
  digest: string,
  kind: "baseline" | "reserved" | "settled" | "hold" | "reconciled",
  slot?: number,
): string {
  if (kind === "reserved" || kind === "settled" || kind === "reconciled") {
    if (!Number.isSafeInteger(slot) || (slot ?? 0) < 1) throw new Error("invalid_pilot_ai_slot");
    return `pilot-ai:v1:${digest}:slot:${slot}:${kind}`;
  }
  return `pilot-ai:v1:${digest}:${kind}`;
}

function validUuidList(raw: string | undefined): readonly string[] | null {
  if (!raw) return null;
  const values = raw.split(",").map(value => value.trim().toLowerCase());
  if (!values.length || values.some(value => !UUID_RE.test(value))) return null;
  return [...new Set(values)];
}

/** Choose the active OpenCode credential before dispatch. An incomplete standby setup fails closed. */
export function resolvePilotOpenCodeCredential(env: Record<string, string | undefined> = process.env) {
  switch (env.STUDIO_PREVIEW_OPENCODE_KEY_SLOT?.trim() || "primary") {
    case "primary":
      return { slot: "primary" as const, apiKey: env.OPENCODE_API_KEY?.trim() ?? "" };
    case "standby":
      return { slot: "standby" as const, apiKey: env.STUDIO_PREVIEW_OPENCODE_STANDBY_API_KEY?.trim() ?? "" };
    default:
      return { slot: "invalid" as const, apiKey: "" };
  }
}

export function resolvePilotAiPolicy(env: Record<string, string | undefined> = process.env): PilotAiPolicy {
  if (env.VERCEL_ENV !== "preview") return { state: "inactive" };
  const branch = (env.VERCEL_GIT_COMMIT_REF ?? "").trim();
  const budgetId = env.STUDIO_PREVIEW_AI_BUDGET_ID;
  if (branch !== PILOT_AI_BRANCH && budgetId === undefined) return { state: "inactive" };
  if (branch !== PILOT_AI_BRANCH) return { state: "blocked", reason: "pilot_branch_mismatch" };
  if (typeof budgetId !== "string" || !BUDGET_ID_RE.test(budgetId)) return { state: "blocked", reason: "pilot_budget_invalid" };
  const baseUrl = (env.LLM_BASE_URL ?? "").trim().replace(/\/$/, "");
  const model = (env.LLM_MODEL ?? "").trim();
  if (!resolvePilotOpenCodeCredential(env).apiKey || (baseUrl && baseUrl !== PILOT_AI_BASE_URL) || (model && model !== PILOT_AI_MODEL)) {
    return { state: "blocked", reason: "pilot_provider_invalid" };
  }
  const allowedWorkspaceIds = validUuidList(env.STUDIO_CAMPAIGN_WORKSPACE_IDS);
  if (!allowedWorkspaceIds) return { state: "blocked", reason: "pilot_cohort_invalid" };
  const ownerMaxRaw = (env.STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS ?? "").trim();
  const ownerMaxReservations = Number(ownerMaxRaw);
  if (!/^[1-9]\d?$/.test(ownerMaxRaw) || !Number.isSafeInteger(ownerMaxReservations)
      || ownerMaxReservations < 1 || ownerMaxReservations > PILOT_AI_MAX_ATTEMPTS) {
    return { state: "blocked", reason: "pilot_owner_allowance_invalid" };
  }
  const sessionId = (env.STUDIO_PREVIEW_AI_SESSION_ID ?? "").trim().toLowerCase();
  const sessionMaxRaw = (env.STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS ?? "").trim();
  const sessionMaxReservations = Number(sessionMaxRaw);
  if (!UUID_RE.test(sessionId) || !/^[1-9]$/.test(sessionMaxRaw)
      || !Number.isSafeInteger(sessionMaxReservations)
      || sessionMaxReservations < 1 || sessionMaxReservations > PILOT_AI_MAX_SESSION_RESERVATIONS) {
    return { state: "blocked", reason: "pilot_session_invalid" };
  }
  const bucketKey = pilotAiBucketKey(budgetId);
  return {
    state: "active",
    bucketKey,
    budgetDigest: pilotAiBudgetDigest(bucketKey),
    allowedWorkspaceIds,
    ownerMaxReservations,
    sessionId,
    sessionMaxReservations,
  };
}
