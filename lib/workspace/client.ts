import type { WorkspaceAgentKey, TemplateKey } from "@/lib/workspace/templates";
import type { CampaignCommand } from "@/lib/studio/types";
import type { ActionOverview } from "@/lib/workspace/overview";
import type { Offer, OfferInput } from "@/lib/workspace/offers";
import type { PackOverview } from "@/lib/workspace/packs-model";
import type { OwnerCheckCommand, OwnerCheckRecord } from "@/lib/workspace/owner-review-check";
import { isLocale, type Locale } from "@/lib/locale";
import { EXPECTED_ACTOR } from "./expected-actor";
import { LOCALE_HEADER } from "@/lib/funnel/locale-redirect";

/**
 * Browser-side helpers for the Phase 4 mutation routes (CLAUDE.md §3.2.3,
 * CONTRACT-4 "lib/workspace/client.ts"). Every helper returns a discriminated
 * result and never throws: a network failure, a non-JSON body or an offline
 * browser all come back as `{ ok: false }` so the editor can keep the local
 * text and show the right banner. The export helper mints one idempotency key
 * per (version, mode) and remembers it in sessionStorage, so a retry after a
 * dropped response can never count a second delivery (guardrail 7).
 */
export type MutationActor = { userId: string; workspaceId?: string; revoke: () => void };
export type ClientResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

export type RunActionResult = { runId: string; state: "succeeded" | "failed"; versionId?: string; versionNo?: number; factsNeeded?: string[]; error?: string; usagePending?: boolean };
export type SaveVersionResult = { versionId: string; versionNo: number };
export type ApproveVersionResult = { state: "approved"; delivery_state: "export_ready"; idempotent: boolean };
export type DecideVersionResult = { state: "changes_requested" | "rejected" };
export type ExportVersionResult = {
  deliveryId: string;
  counted: boolean;
  receiptCounted?: boolean;
  usage: { period: string; approved_deliveries: number; allowance: number | null } | null;
  usagePending?: boolean;
  needsGesture?: boolean;
};
export type UpdateActionResult = { action: ActionOverview };
/**
 * POST /api/actions with run:true already reports the run's real outcome --
 * `state`, `factsNeeded`, or `runError` when the agent could not start. This
 * type omitted them, so the Create page could only see "HTTP 201" and told the
 * owner a draft was being prepared even when the run had already failed or
 * come back needing input.
 */
export type CreateObjectiveActionResult = {
  actionId: string;
  runId?: string;
  versionId?: string;
  state?: "succeeded" | "failed";
  factsNeeded?: string[];
  runError?: string;
  usagePending?: boolean;
};
export type UploadAssetResult = { assetId: string; signedUrl: string | null };
export type SetAssetRightsResult = { ok: true; rights_status: "approved" | "rejected"; rights_confirmed_at: string | null };

/**
 * `completed` is deliberately absent. Completion is a consequence of an owner
 * assertion, written by POST /api/actions/[id]/applied in the same transaction
 * as the action_applications row -- see
 * docs/superpowers/specs/2026-09-16-applied-evidence-design.md. A bare PATCH
 * that set it would put an action in the loop's terminal state with no record
 * of what the owner actually did; the route now rejects it with 400.
 */
export type ActionPatch = { action_state?: "dismissed"; assignee_user_id?: string | null; due_at?: string | null; provided_inputs?: Record<string, unknown> };
export type ExportMode = "export" | "copy";

const JSON_HEADERS = { "Content-Type": "application/json" };

function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * The page's locale (`/{locale}/owner/...`). The proxy stamps `x-sme-locale`
 * only on locale-prefixed page requests, never on `/api/*`, so a route that
 * falls back to that header (`localeFrom`) answered every English or zh-TW
 * owner in zh-HK. A `locale` in the body still wins on the server.
 */
export function pageLocale(pathname: string | undefined = typeof window === "undefined" ? undefined : window.location.pathname): Locale | null {
  const first = pathname?.split("/")[1];
  return isLocale(first) ? first : null;
}

function withPageLocale(headers: HeadersInit | undefined): Headers {
  const merged = new Headers(headers);
  const locale = pageLocale();
  if (locale && !merged.has(LOCALE_HEADER)) merged.set(LOCALE_HEADER, locale);
  return merged;
}

async function request<T>(url: string, init: RequestInit, actor?: MutationActor): Promise<ClientResult<T>> {
  if (isOffline()) return { ok: false, status: 0, error: "offline" };
  let response: Response;
  try {
    const headers = withPageLocale(init.headers);
    if (actor) headers.set(EXPECTED_ACTOR, actor.userId);
    response = await fetch(url, { credentials: "same-origin", ...init, headers });
  } catch {
    return { ok: false, status: 0, error: "network" };
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const error = body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : `http_${response.status}`;
    if (response.status === 401 || (response.status === 403 && error === "actor_changed")) actor?.revoke();
    return { ok: false, status: response.status, error };
  }
  return { ok: true, data: body as T };
}

function post<T>(url: string, body: unknown, actor?: MutationActor): Promise<ClientResult<T>> {
  return request<T>(url, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body ?? {}) }, actor);
}

type FollowUpCommand = { versionId: string; locale: string } & (
  | { decision: "pending"; mode?: ExportMode }
  | { decision: "not_yet" | "later"; expectedRecordId: string }
);

export function recordCopyFollowUp(actionId: string, command: FollowUpCommand, actor?: MutationActor): Promise<ClientResult<{ id: string }>> {
  const { versionId, decision, locale } = command;
  return post(`/api/actions/${encodeURIComponent(actionId)}/copy-follow-up`, {
    versionId, decision, locale,
    ...(decision === "pending" ? { mode: command.mode } : { expectedRecordId: command.expectedRecordId }),
  }, actor);
}

export function recordOwnerCheck(actionId: string, command: OwnerCheckCommand & { locale?: string }): Promise<ClientResult<{ record: OwnerCheckRecord; duplicate: boolean }>> {
  return post(`/api/actions/${encodeURIComponent(actionId)}/owner-check`, command);
}

type StandardRunInput = { agentKey?: WorkspaceAgentKey; inputs?: Record<string, unknown> };
export type CampaignRunResult = Omit<RunActionResult, "state"> & {
  state: RunActionResult["state"] | "queued" | "running" | "timed_out" | "cancelled";
  replayed?: boolean;
};
export function runAction(actionId: string, body: { campaign: CampaignCommand }, actor?: MutationActor): Promise<ClientResult<CampaignRunResult>>;
export function runAction(actionId: string, body?: StandardRunInput, actor?: MutationActor): Promise<ClientResult<RunActionResult>>;
export function runAction(actionId: string, body: StandardRunInput | { campaign: CampaignCommand } = {}, actor?: MutationActor): Promise<ClientResult<CampaignRunResult>> {
  return post(`/api/actions/${encodeURIComponent(actionId)}/run`, body, actor);
}

export function saveVersion(actionId: string, body: { body: string; alt_text?: string; base_version_id?: string | null }, actor?: MutationActor): Promise<ClientResult<SaveVersionResult>> {
  return post(`/api/actions/${encodeURIComponent(actionId)}/versions`, body, actor);
}

/**
 * Redeem a Visibility Operator draft the server is holding. Deliberately has no
 * `body` parameter: the text is read from `action_runs.output`, so the version
 * is recorded as agent-authored and linked to the run that costs it. Sending
 * the text from here is what made a model's words read as a member's.
 */
export function saveAssistantVersion(actionId: string, body: { assistant_run_id: string; base_version_id?: string | null }, actor?: MutationActor): Promise<ClientResult<SaveVersionResult>> {
  return post(`/api/actions/${encodeURIComponent(actionId)}/versions`, body, actor);
}

export function approveVersion(versionId: string, comment?: string, actor?: MutationActor): Promise<ClientResult<ApproveVersionResult>> {
  return post(`/api/versions/${encodeURIComponent(versionId)}/approve`, comment ? { comment } : {}, actor);
}

export function decideVersion(versionId: string, decision: "changes_requested" | "rejected", comment?: string, actor?: MutationActor): Promise<ClientResult<DecideVersionResult>> {
  const path = decision === "changes_requested" ? "request-changes" : "reject";
  return post(`/api/versions/${encodeURIComponent(versionId)}/${path}`, comment ? { comment } : {}, actor);
}

export function updateAction(actionId: string, patch: ActionPatch, actor?: MutationActor): Promise<ClientResult<UpdateActionResult>> {
  return request(`/api/actions/${encodeURIComponent(actionId)}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(patch) }, actor);
}

export type MarkAppliedResult = { applicationId: string; alreadyRecorded?: boolean };
export type RetractAppliedResult = { retracted: number };

/**
 * The owner's assertion that this action is live in the world. `output_version_id`
 * names the approved version they published, so the record says which draft was
 * applied; it is omitted for a checklist action, which has no version. The route
 * rejects a version that is not approved with 409 `version_not_applicable`.
 */
export function markApplied(actionId: string, body: { output_version_id?: string | null; note?: string } = {}, actor?: MutationActor): Promise<ClientResult<MarkAppliedResult>> {
  return post(`/api/actions/${encodeURIComponent(actionId)}/applied`, body, actor);
}

/** Withdraws the claim. The assertion row is stamped, never deleted, so the history survives. */
export function retractApplied(actionId: string, actor?: MutationActor): Promise<ClientResult<RetractAppliedResult>> {
  return request(`/api/actions/${encodeURIComponent(actionId)}/applied`, { method: "DELETE", headers: JSON_HEADERS }, actor);
}

export function createObjectiveAction(body: { workspace_id: string; template_key: TemplateKey; location_id?: string | null; objective: string; inputs?: Record<string, unknown>; run?: boolean }): Promise<ClientResult<CreateObjectiveActionResult>> {
  return post("/api/actions", body);
}

export function uploadAsset(workspaceId: string, input: { file: File | Blob; kind: "image" | "document" | "menu"; location_id?: string | null; alt_text?: string; filename?: string }): Promise<ClientResult<UploadAssetResult>> {
  const form = new FormData();
  const filename = input.filename ?? (input.file instanceof File ? input.file.name : "asset");
  form.set("file", input.file, filename);
  form.set("kind", input.kind);
  if (input.location_id) form.set("location_id", input.location_id);
  if (input.alt_text) form.set("alt_text", input.alt_text);
  return request(`/api/workspaces/${encodeURIComponent(workspaceId)}/assets`, { method: "POST", body: form });
}

/** P2.5 item 24: omit `ids` to mark every unread notification of the caller's read. */
export function markNotificationsRead(workspaceId: string, ids?: string[]): Promise<ClientResult<{ ok: true; marked: number }>> {
  return request(`/api/workspaces/${encodeURIComponent(workspaceId)}/notifications`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(ids ? { ids } : {}) });
}

export function setAssetRights(workspaceId: string, assetId: string, body: { rights_status: "approved" | "rejected"; alt_text?: string }): Promise<ClientResult<SetAssetRightsResult>> {
  return request(`/api/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(assetId)}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(body) });
}

// ---------------------------------------------------------------------------
// Export with a remembered idempotency key
// ---------------------------------------------------------------------------

const KEY_PREFIX = "sme.export-key.";
/** In-memory fallback for browsers where sessionStorage throws (private mode, blocked storage) or on the server. */
const memoryKeys = new Map<string, string>();

function storage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return null;
    const probe = `${KEY_PREFIX}probe`;
    window.sessionStorage.setItem(probe, "1");
    window.sessionStorage.removeItem(probe);
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const base64 = typeof btoa === "function" ? btoa(binary) : Buffer.from(binary, "binary").toString("base64");
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 22-char base64url token (16 random bytes); matches the route's 16–64 char rule. */
export function mintIdempotencyKey(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return toBase64Url(bytes);
}

function intentName(versionId: string, mode: ExportMode, actor?: MutationActor) {
  const scope = actor ? `${actor.userId}.${actor.workspaceId ?? ""}.` : "";
  return `${KEY_PREFIX}${scope}${versionId}.${mode}`;
}

function rememberedKey(name: string) {
  try {
    const existing = storage()?.getItem(name);
    if (existing && /^[A-Za-z0-9_-]{16,64}$/.test(existing)) return existing;
  } catch {
    return memoryKeys.get(name);
  }
  return memoryKeys.get(name);
}

export function idempotencyKeyFor(versionId: string, mode: ExportMode, actor?: MutationActor): string {
  const name = intentName(versionId, mode, actor);
  const existing = rememberedKey(name);
  if (existing) return existing;
  const store = storage();
  const key = mintIdempotencyKey();
  if (store) {
    try {
      store.setItem(name, key);
    } catch {
      memoryKeys.set(name, key);
    }
  } else {
    memoryKeys.set(name, key);
  }
  return key;
}

/** Test/reset hook: drop the remembered key for a version + mode. */
export function forgetIdempotencyKey(versionId: string, mode: ExportMode, actor?: MutationActor): void {
  const name = intentName(versionId, mode, actor);
  memoryKeys.delete(name);
  try { storage()?.removeItem(name); } catch { return; }
}

export function clearExportIntents(): void {
  memoryKeys.clear();
  try {
    const store = storage();
    if (store) for (const name of Object.keys(store)) if (name.startsWith(KEY_PREFIX)) store.removeItem(name);
  } catch { return; }
}

function validReceipt(receipt: ExportVersionResult | null, scoped: boolean): receipt is ExportVersionResult {
  if (typeof receipt?.deliveryId !== "string" || !receipt.deliveryId.trim() || typeof receipt.counted !== "boolean") return false;
  if (scoped && (typeof receipt.receiptCounted !== "boolean" || (receipt.counted && !receipt.receiptCounted))) return false;
  const usage = receipt.usage;
  if (usage === null) return scoped && receipt.usagePending === true;
  return !receipt.usagePending && typeof usage?.period === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(usage.period) &&
    Number.isSafeInteger(usage.approved_deliveries) && usage.approved_deliveries >= 0 &&
    (usage.allowance === null || (Number.isSafeInteger(usage.allowance) && usage.allowance >= 0));
}

const invalidReceipt = { ok: false, status: 200, error: "invalid_receipt" } as const;

function exportRequest(actor?: MutationActor, key?: string) {
  const headers = new Headers(JSON_HEADERS);
  if (actor?.workspaceId) headers.set("x-sme-expected-workspace", actor.workspaceId);
  if (key) headers.set("x-sme-export-key", key);
  return { headers, signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(15000) : undefined };
}

export async function checkExportReceipt(versionId: string, mode: ExportMode, actor: MutationActor, key?: string): Promise<ClientResult<ExportVersionResult | null>> {
  const result = await request<{ versionId: string; mode: ExportMode; receipt: ExportVersionResult | null }>(
    `/api/versions/${encodeURIComponent(versionId)}/export?mode=${mode}`,
    { method: "GET", cache: "no-store", ...exportRequest(actor, key) }, actor,
  );
  if (!result.ok) return result;
  if (result.data?.versionId !== versionId || result.data.mode !== mode) return invalidReceipt;
  const receipt = result.data.receipt;
  if (receipt !== null && (!validReceipt(receipt, true) || receipt.counted)) return invalidReceipt;
  return { ok: true, data: receipt };
}

export async function exportVersion(versionId: string, mode: ExportMode, actor?: MutationActor): Promise<ClientResult<ExportVersionResult>> {
  const previous = rememberedKey(intentName(versionId, mode, actor));
  if (!previous && actor?.workspaceId) {
    const prior = await checkExportReceipt(versionId, mode, actor);
    if (!prior.ok) return prior;
    if (prior.data) return { ok: true, data: { ...prior.data, needsGesture: true } };
  }
  const key = previous ?? idempotencyKeyFor(versionId, mode, actor);
  const result = await request<ExportVersionResult & { versionId: string; mode: ExportMode }>(
    `/api/versions/${encodeURIComponent(versionId)}/export`,
    { method: "POST", ...exportRequest(actor), body: JSON.stringify({ mode, idempotency_key: key }) }, actor,
  );
  if (result.ok && validReceipt(result.data, Boolean(actor?.workspaceId)) &&
      (!actor?.workspaceId || (result.data.versionId === versionId && result.data.mode === mode))) return result;
  const failure = result.ok ? invalidReceipt : result;
  if (actor?.workspaceId && (failure.status >= 500 || failure.error === "network" || failure.error === "invalid_receipt")) {
    const recovered = await checkExportReceipt(versionId, mode, actor, key);
    if (recovered.ok && recovered.data) return { ok: true, data: { ...recovered.data, needsGesture: true } };
  }
  return failure;
}

// ---------------------------------------------------------------------------
// Phase 6: rescan, notification preferences, team, brand, Instagram handle
// (CONTRACT-6 "UI contracts"). Same never-throw result shape as above.
// ---------------------------------------------------------------------------

export type RescanResult = { jobId: string };
export type NotificationPreferences = { notifyRescanComplete?: boolean; notifyRegressionAlert?: boolean; notifyMonthlyDigest?: boolean };
export type MyMailPreferences = { rescanComplete?: boolean; regressionAlert?: boolean; locale: string };
export type InviteMemberResult = { memberId: string };
export type MemberPatch = { role?: "manager" | "viewer"; location_scope?: string[] | null };
export type BrandInput = { voice: string; approved_claims: string[]; prohibited_terms: string[]; languages: string[]; facts: Record<string, string>;expectedRevisionId?:string|null };
export type ConfirmInstagramHandleResult = { ok: true; handle: string | null; revision: number };

function patch<T>(url: string, body: unknown): Promise<ClientResult<T>> {
  return request<T>(url, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(body ?? {}) });
}

/** Enqueue only. The scanning page starts processing and polls the same job. */
export async function rescanLocation(workspaceId: string, locationId: string, consent: { policyVersion: string; locale?: string }): Promise<ClientResult<RescanResult>> {
  return post<RescanResult>(`/api/workspaces/${encodeURIComponent(workspaceId)}/rescan`, {
    locationId,
    // The route parses these through the same contract the scan wizard uses.
    // The version must come from the server (see RescanButton) -- computing it
    // in the browser silently yields the default, and any deployment with an
    // override would then 409 forever.
    public_evidence_consent: true,
    consent_policy_version: consent.policyVersion,
    ...(consent.locale ? { locale: consent.locale } : {}),
  });
}

export function saveNotificationPreferences(workspaceId: string, prefs: NotificationPreferences): Promise<ClientResult<{ ok: true }>> {
  return patch(`/api/workspaces/${encodeURIComponent(workspaceId)}/notification-preferences`, prefs);
}

/** Any member's own two mail switches (../notification-preferences is the owner-only workspace gate). `locale` is always sent. */
export function saveMyMailPreferences(workspaceId: string, prefs: MyMailPreferences): Promise<ClientResult<{ ok: true }>> {
  return patch(`/api/workspaces/${encodeURIComponent(workspaceId)}/my-mail-preferences`, prefs);
}

export function inviteMember(workspaceId: string, body: { email: string; role: "manager" | "viewer"; locale?: string }): Promise<ClientResult<InviteMemberResult>> {
  return post(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`, body);
}

export function resendInvitation(workspaceId: string, memberId: string, locale: string): Promise<ClientResult<{ invitation: { status: string }; invitedAt: string }>> {
  return post(`/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberId)}/resend`, { locale });
}

export function removeMember(workspaceId: string, memberId: string): Promise<ClientResult<{ ok: true }>> {
  return request(`/api/workspaces/${encodeURIComponent(workspaceId)}/members?memberId=${encodeURIComponent(memberId)}`, { method: "DELETE" });
}

export function updateMember(workspaceId: string, memberId: string, body: MemberPatch): Promise<ClientResult<{ ok: true }>> {
  return patch(`/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberId)}`, body);
}

export function saveBrand(workspaceId: string, brand: BrandInput): Promise<ClientResult<{brand:import('./brand').BrandProfile}>> {
  return request(`/api/workspaces/${encodeURIComponent(workspaceId)}/brand`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify(brand) });
}

/** Adds a task's answers to the shop profile (owner only; QA F-04). */
export function saveBrandFacts(workspaceId: string, facts: Record<string, string>): Promise<ClientResult<{brand:import('./brand').BrandProfile}>> {
  return request(`/api/workspaces/${encodeURIComponent(workspaceId)}/brand`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify({ facts }) });
}

export async function confirmInstagramHandle(workspaceId: string, input: {
  locationId: string; expectedRevision: number; handle: string | null; locale: Locale;
}): Promise<ClientResult<ConfirmInstagramHandleResult>> {
  const result = await post<ConfirmInstagramHandleResult>(`/api/workspaces/${encodeURIComponent(workspaceId)}/instagram-handle`, input);
  if (!result.ok) return result;
  const saved = result.data;
  if (saved?.ok !== true || !Number.isSafeInteger(saved.revision) || saved.revision < 1 ||
      (saved.revision !== input.expectedRevision && saved.revision !== input.expectedRevision + 1) ||
      (input.handle === null ? saved.handle !== null : typeof saved.handle !== "string" || !saved.handle)) {
    return { ok: false, status: 200, error: "invalid_response" };
  }
  return result;
}

/**
 * Withdraws the Google Business Profile connection. `disconnected` is false
 * when there was nothing active to withdraw -- a second click, or another tab
 * that got there first -- which is a success, not an error, so the caller can
 * refresh either way.
 */
export type DisconnectGoogleResult = { ok: true; disconnected: boolean };

export function disconnectGoogleConnection(workspaceId: string, locale?: string): Promise<ClientResult<DisconnectGoogleResult>> {
  return request(`/api/workspaces/${encodeURIComponent(workspaceId)}/google-connection`, {
    method: "DELETE",
    headers: JSON_HEADERS,
    body: JSON.stringify(locale ? { locale } : {}),
  });
}

/**
 * Withdraws the workspace's Instagram (Meta Graph) connection. Same contract
 * as the Google disconnect: `disconnected: false` means there was nothing
 * usable to withdraw, which is still the end state the owner asked for.
 */
export type DisconnectInstagramResult = { ok: true; disconnected: boolean };

export function disconnectInstagramConnection(workspaceId: string, locale?: string): Promise<ClientResult<DisconnectInstagramResult>> {
  return request(`/api/workspaces/${encodeURIComponent(workspaceId)}/instagram-connection`, {
    method: "DELETE",
    headers: JSON_HEADERS,
    body: JSON.stringify(locale ? { locale } : {}),
  });
}

// ---------------------------------------------------------------------------
// P4.1: confirmed offers and promotion drafts (design 3.1). Same never-throw
// result shape. The routes answer 404 until OFFER_PROMOTIONS_ENABLED is on, so
// none of these is reachable from a page that is not rendered.
// ---------------------------------------------------------------------------

export type OfferResult = { offer: Offer };
export type ConfirmOfferResult = { kind: "confirmed" | "already-confirmed"; revision: number };
export type ArchiveOfferResult = { kind: "archived" | "already-archived"; cancelledActions: number };
export type PromotionChannel = "instagram" | "google";
export type CreatePromotionsResult = { actions: Array<{
  channel: PromotionChannel; actionId: string; created: boolean;
  latestVersion?: { versionId: string; versionNo: number; offerRevision: number | null; body?: string };
}> };
export type UsageResult = { period: string; approved_deliveries: number; allowance: number | null; tier: string };

export function createOffer(workspaceId: string, body: OfferInput): Promise<ClientResult<OfferResult>> {
  return post(`/api/workspaces/${encodeURIComponent(workspaceId)}/offers`, body);
}

/** `expected_revision` is the revision the editor loaded; a stale one answers 409 `offer_revision_changed`. */
export function updateOffer(offerId: string, expectedRevision: number, body: OfferInput): Promise<ClientResult<OfferResult>> {
  return patch(`/api/offers/${encodeURIComponent(offerId)}`, { ...body, expected_revision: expectedRevision });
}

export function confirmOffer(offerId: string, expectedRevision: number): Promise<ClientResult<ConfirmOfferResult>> {
  return post(`/api/offers/${encodeURIComponent(offerId)}/confirm`, { expected_revision: expectedRevision });
}

export function archiveOffer(offerId: string): Promise<ClientResult<ArchiveOfferResult>> {
  return post(`/api/offers/${encodeURIComponent(offerId)}/archive`, {});
}

/** One action per channel; a repeat or a double click returns the same ids with `created: false`. Calls no model. */
export function createPromotions(
  offerId: string, channels?: PromotionChannel[], scope?: Pick<CampaignCommand, "conversationId" | "expectedOfferRevision">,
  actor?: MutationActor,
): Promise<ClientResult<CreatePromotionsResult>> {
  if (scope && channels?.length !== 1) return Promise.resolve({ ok: false, status: 400, error: "invalid_campaign" });
  const payload = scope ? { channels, conversationId: scope.conversationId, expectedOfferRevision: scope.expectedOfferRevision } : { channels };
  return post(`/api/offers/${encodeURIComponent(offerId)}/promotions`, payload, actor);
}

/** The same read the sidebar and the delivery card use, so the disclosure quotes the real allowance. */
export function getUsage(workspaceId: string): Promise<ClientResult<UsageResult>> {
  return request(`/api/workspaces/${encodeURIComponent(workspaceId)}/usage`, { method: "GET" });
}

// ---------------------------------------------------------------------------
// P4.2 work packs (docs/superpowers/specs/2026-10-02-work-packs-design.md 3.1)
// ---------------------------------------------------------------------------

/**
 * Starts (or returns) the open starter pack. Creates or reuses its three
 * actions and never calls a model; the caller then runs each item through
 * `runAction`. `locationId: null` is an explicit workspace-wide pack.
 */
export function startPack(workspaceId: string, locationId: string | null): Promise<ClientResult<{ pack: PackOverview; created: boolean }>> {
  return post(`/api/workspaces/${encodeURIComponent(workspaceId)}/packs`, { location_id: locationId });
}

export function getOpenPack(workspaceId: string, locationId: string | null): Promise<ClientResult<{ pack: PackOverview | null }>> {
  return request(`/api/workspaces/${encodeURIComponent(workspaceId)}/packs?location=${locationId ? encodeURIComponent(locationId) : "none"}`, { method: "GET" });
}

/** Ends one AI app's connection to the workspace (owner: any; member: own). */
export function disconnectAiConnection(workspaceId: string, connectionId: string): Promise<ClientResult<{ ok: true }>> {
  return request(`/api/workspaces/${encodeURIComponent(workspaceId)}/mcp-connections/${encodeURIComponent(connectionId)}`, { method: "DELETE" });
}
