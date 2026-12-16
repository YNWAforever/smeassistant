import "server-only";
import { createHash } from "node:crypto";

export const PILOT_AI_BRANCH = "codex/studio-reliability-pilot" as const;
export const PILOT_AI_MODEL = "deepseek-v4.1-flash" as const;
export const PILOT_AI_BASE_URL = "https://opencode.ai/inference/go/v1" as const;
export const PILOT_AI_MAX_ATTEMPTS = 20 as const;
export const PILOT_AI_BUCKET_PREFIX = "studio-preview-ai:" as const;

export type PilotAiPurpose = "studio_classify" | "studio_answer" | "assistant_draft" | "campaign_generate";
export type PilotAiBlockReason = "pilot_branch_mismatch" | "pilot_budget_invalid" | "pilot_cohort_invalid" | "pilot_provider_invalid";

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
    | "conflicting_evidence";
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
  | { state: "active"; bucketKey: string; budgetDigest: string; allowedWorkspaceIds: readonly string[] }
  | { state: "blocked"; reason: PilotAiBlockReason };

const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const BUDGET_ID_RE = /^[a-z0-9_-]{1,80}$/i;
const PURPOSES: ReadonlySet<string> = new Set(["studio_classify", "studio_answer", "assistant_draft", "campaign_generate"]);
const REASONS: ReadonlySet<string> = new Set([
  "ok", "deadline_before_dispatch", "provider_http_error", "network_error", "timeout",
  "stream_interrupted", "invalid_provider_response", "missing_provider_request_id",
  "incomplete_usage", "settlement_record_failed", "conflicting_evidence",
]);
const PROVIDER_ID_RE = /^[\w.:-]{1,200}$/;
const PROVIDER_DETAIL_RE = /^[A-Za-z0-9_.:-]{1,80}$/;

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

export function pilotAiBucketKey(budgetId: string): string {
  return `${PILOT_AI_BUCKET_PREFIX}${budgetId}`;
}

export function pilotAiBudgetDigest(bucketKey: string): string {
  return createHash("sha256").update(bucketKey).digest("hex");
}

export function pilotAiIdempotencyKey(
  digest: string,
  kind: "baseline" | "reserved" | "settled" | "hold",
  slot?: number,
): string {
  if (kind === "reserved" || kind === "settled") {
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

export function resolvePilotAiPolicy(env: Record<string, string | undefined> = process.env): PilotAiPolicy {
  if (env.VERCEL_ENV !== "preview") return { state: "inactive" };
  const branch = (env.VERCEL_GIT_COMMIT_REF ?? "").trim();
  const budgetId = env.STUDIO_PREVIEW_AI_BUDGET_ID;
  if (branch !== PILOT_AI_BRANCH && budgetId === undefined) return { state: "inactive" };
  if (branch !== PILOT_AI_BRANCH) return { state: "blocked", reason: "pilot_branch_mismatch" };
  if (typeof budgetId !== "string" || !BUDGET_ID_RE.test(budgetId)) return { state: "blocked", reason: "pilot_budget_invalid" };
  const baseUrl = (env.LLM_BASE_URL ?? "").trim().replace(/\/$/, "");
  const model = (env.LLM_MODEL ?? "").trim();
  if (!env.OPENCODE_API_KEY?.trim() || (baseUrl && baseUrl !== PILOT_AI_BASE_URL) || (model && model !== PILOT_AI_MODEL)) {
    return { state: "blocked", reason: "pilot_provider_invalid" };
  }
  const allowedWorkspaceIds = validUuidList(env.STUDIO_CAMPAIGN_WORKSPACE_IDS);
  if (!allowedWorkspaceIds) return { state: "blocked", reason: "pilot_cohort_invalid" };
  const bucketKey = pilotAiBucketKey(budgetId);
  return { state: "active", bucketKey, budgetDigest: pilotAiBudgetDigest(bucketKey), allowedWorkspaceIds };
}
