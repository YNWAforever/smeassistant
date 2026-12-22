import "server-only";
import type { Pool, PoolClient } from "pg";
import { isAllowedOperatorEmail } from "@/lib/auth/operator-allowlist";
import { getPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import {
  PILOT_AI_MAX_ATTEMPTS,
  PILOT_AI_MAX_SESSION_RESERVATIONS,
  PILOT_AI_MODEL,
  isValidPilotAiObservation,
  isValidPilotAiReconciliation,
  isValidProviderRequestId,
  pilotAiBudgetDigest,
  pilotAiIdempotencyKey,
  reconciledPilotObservation,
  validatePilotAiScope,
  type PilotAiObservation,
  type PilotAiPolicy,
  type PilotAiProviderError,
  type PilotAiReconciliation,
  type PilotAiReservation,
  type PilotAiReserveResult,
  type PilotAiScope,
} from "@/lib/studio/pilot-ai";

type Queryable = Pick<PoolClient, "query">;
type Connector = Pick<Pool, "connect">;

export interface StoredEvent {
  idempotency_key: string;
  event: string;
  payload: unknown;
  created_at?: Date | string | null;
}

interface ParsedReservation {
  attemptId: string;
  workspaceId: string;
  providerSessionId: string;
  pilotSessionId?: string;
  createdAt: string | null;
}

export interface ParsedHistory {
  digest: string;
  count: number;
  baseline: { startingCount: number } | null;
  reservations: Map<number, ParsedReservation>;
  reservationsBySession: Map<string, number>;
  reservationsByWorkspace: Map<string, number>;
  rawSettlements: Map<number, PilotAiObservation>;
  settlements: Map<number, PilotAiObservation>;
  reconciliations: Map<number, PilotAiReconciliation>;
  hold: boolean;
  structuralInvalid: boolean;
  invalid: boolean;
  settledAll: boolean;
  nextSlot: number | null;
}

export type PilotAiReconcileError =
  | "invalid_reconciliation"
  | "operator_not_allowed"
  | "missing_bucket"
  | "invalid_history"
  | "hold_present"
  | "conflicting_reconciliation"
  | "evidence_reused"
  | "reservation_missing"
  | "reservation_mismatch"
  | "settlement_not_unknown"
  | "usage_mismatch"
  | "statement_before_reservation"
  | "statement_from_future"
  | "statement_expired"
  | "database_error";

export type PilotAiReconciliationAssessment =
  | { ok: true; status: "eligible" | "already_reconciled"; nextSlot: number | null }
  | { ok: false; reason: PilotAiReconcileError };

export type PilotAiReconcileResult =
  | {
    ok: true;
    outcome: "dry_run" | "applied" | "already_reconciled";
    slot: number;
    disposition: PilotAiReconciliation["disposition"];
    inputTokens: number;
    outputTokens: number;
    providerRequestIdPresent: boolean;
    nextSlot: number | null;
  }
  | { ok: false; reason: PilotAiReconcileError };

export interface PilotAiLedger {
  reserve(input: { policy: Extract<PilotAiPolicy, { state: "active" }>; scope: PilotAiScope; attemptId: string }): Promise<PilotAiReserveResult>;
  settle(input: { reservation: PilotAiReservation; observation: PilotAiObservation }): Promise<{ ok: true } | { ok: false; code: "ai_accounting_pending" }>;
  reconcile(input: {
    record: PilotAiReconciliation;
    bucketKey: string;
    operatorAllowlist: string | undefined;
    apply: boolean;
    now?: Date;
  }): Promise<PilotAiReconcileResult>;
  status(bucketKey: string): Promise<{ count: number; startingCount: number | null; nextSlot: number | null; blocked: boolean }>;
}

const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const BUCKET_RE = /^studio-preview-ai:[a-z0-9_-]{1,80}$/i;
const PURPOSES = new Set(["studio_classify", "studio_answer", "assistant_draft", "campaign_generate"]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function validToken(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}

function validUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function isCompleteSettlement(observation: PilotAiObservation): boolean {
  if (observation.state === "reported") {
    return isValidProviderRequestId(observation.providerRequestId)
      && typeof observation.inputTokens === "number"
      && typeof observation.outputTokens === "number"
      && observation.reason === "ok";
  }
  return observation.state === "rejected"
    && observation.inputTokens === 0
    && observation.outputTokens === 0
    && (observation.reason === "deadline_before_dispatch" || observation.reason === "provider_rejected_unbilled");
}

export function normalizePilotAiObservation(observation: PilotAiObservation): PilotAiObservation {
  if (observation.state === "reported") {
    if (!isValidProviderRequestId(observation.providerRequestId)) {
      return { ...observation, state: "unknown", reason: "missing_provider_request_id", providerRequestId: undefined };
    }
    if (typeof observation.inputTokens !== "number" || typeof observation.outputTokens !== "number"
        || !Number.isSafeInteger(observation.inputTokens) || observation.inputTokens < 0
        || !Number.isSafeInteger(observation.outputTokens) || observation.outputTokens < 0) {
      return { ...observation, state: "unknown", reason: "incomplete_usage" };
    }
  }
  if (observation.state === "rejected") {
    const localRefusal = observation.inputTokens === 0 && observation.outputTokens === 0
      && observation.reason === "deadline_before_dispatch";
    if (!localRefusal) return { ...observation, state: "unknown", reason: "provider_http_error" };
  }
  return observation;
}

function parseReservation(row: StoredEvent, digest: string): { slot: number; reservation: ParsedReservation } | null {
  const payload = asRecord(row.payload);
  if (!payload || payload.version !== 1 || payload.budget_digest !== digest) return null;
  const slot = payload.slot;
  if (typeof slot !== "number" || !Number.isSafeInteger(slot) || slot < 1 || slot > PILOT_AI_MAX_ATTEMPTS) return null;
  if (!validUuid(payload.attempt_id) || !validUuid(payload.workspace_id) || !validUuid(payload.actor_id)) return null;
  if (typeof payload.purpose !== "string" || !PURPOSES.has(payload.purpose)) return null;
  if (payload.conversation_id !== undefined && payload.conversation_id !== null && !validUuid(payload.conversation_id)) return null;
  if (payload.run_id !== undefined && payload.run_id !== null && !validUuid(payload.run_id)) return null;
  if (!validUuid(payload.provider_session_id)) return null;
  if (payload.pilot_session_id !== undefined && !validUuid(payload.pilot_session_id)) return null;
  if (row.idempotency_key !== pilotAiIdempotencyKey(digest, "reserved", slot)) return null;
  const created = row.created_at ? new Date(row.created_at) : null;
  const createdAt = created && Number.isFinite(created.getTime()) ? created.toISOString() : null;
  return {
    slot,
    reservation: {
      attemptId: payload.attempt_id,
      workspaceId: payload.workspace_id,
      providerSessionId: payload.provider_session_id,
      ...(payload.pilot_session_id ? { pilotSessionId: payload.pilot_session_id.toLowerCase() } : {}),
      createdAt,
    },
  };
}

function parseSettlement(row: StoredEvent, digest: string): { slot: number; observation: PilotAiObservation } | null {
  const payload = asRecord(row.payload);
  if (!payload || payload.version !== 1 || payload.budget_digest !== digest) return null;
  const slot = payload.slot;
  if (typeof slot !== "number" || !Number.isSafeInteger(slot) || slot < 1 || slot > PILOT_AI_MAX_ATTEMPTS) return null;
  if (!validUuid(payload.attempt_id)) return null;
  if (!["reported", "unknown", "rejected"].includes(String(payload.state))) return null;
  if (!validToken(payload.input_tokens) || !validToken(payload.output_tokens)) return null;
  const providerRequestId = payload.provider_request_id;
  if (providerRequestId !== null && providerRequestId !== undefined && !isValidProviderRequestId(providerRequestId)) return null;
  let providerError: PilotAiProviderError | undefined;
  if (payload.provider_error !== undefined && payload.provider_error !== null) {
    const raw = asRecord(payload.provider_error);
    if (!raw || Object.keys(raw).some(key => !["http_status", "provider_code", "provider_type"].includes(key))) return null;
    providerError = {
      httpStatus: raw.http_status as number,
      ...(raw.provider_code !== undefined ? { providerCode: raw.provider_code as string } : {}),
      ...(raw.provider_type !== undefined ? { providerType: raw.provider_type as string } : {}),
    };
  }
  if (typeof payload.reason !== "string") return null;
  if (row.idempotency_key !== pilotAiIdempotencyKey(digest, "settled", slot)) return null;
  const observation: PilotAiObservation = {
    attemptId: payload.attempt_id,
    state: payload.state as PilotAiObservation["state"],
    inputTokens: payload.input_tokens,
    outputTokens: payload.output_tokens,
    ...(providerRequestId ? { providerRequestId } : {}),
    ...(providerError ? { providerError } : {}),
    reason: payload.reason as PilotAiObservation["reason"],
  };
  if (!isValidPilotAiObservation(observation)) return null;
  return { slot, observation };
}

function parseReconciliation(row: StoredEvent, digest: string): { slot: number; record: PilotAiReconciliation } | null {
  const payload = asRecord(row.payload);
  if (!payload) return null;
  const allowed = new Set([
    "version", "budget_digest", "slot", "attempt_id", "workspace_id", "provider_session_id", "operator_id",
    "provider", "model", "issued_at", "evidence_sha256", "statement_sha256", "evidence_source", "disposition",
    "provider_request_id", "input_tokens", "output_tokens",
  ]);
  if (Object.keys(payload).some(key => !allowed.has(key))) return null;
  if (typeof payload.slot !== "number" || !Number.isSafeInteger(payload.slot)) return null;
  const slot = payload.slot;
  if (row.idempotency_key !== pilotAiIdempotencyKey(digest, "reconciled", slot)) return null;
  const record: PilotAiReconciliation = {
    version: payload.version as 1,
    budgetDigest: payload.budget_digest as string,
    slot,
    attemptId: payload.attempt_id as string,
    workspaceId: payload.workspace_id as string,
    providerSessionId: payload.provider_session_id as string,
    operatorId: payload.operator_id as string,
    provider: payload.provider as "opencode",
    model: payload.model as typeof PILOT_AI_MODEL,
    issuedAt: payload.issued_at as string,
    evidenceSha256: payload.evidence_sha256 as string,
    statementSha256: payload.statement_sha256 as string,
    evidenceSource: payload.evidence_source as PilotAiReconciliation["evidenceSource"],
    disposition: payload.disposition as PilotAiReconciliation["disposition"],
    ...(payload.provider_request_id !== undefined && payload.provider_request_id !== null
      ? { providerRequestId: payload.provider_request_id as string } : {}),
    inputTokens: payload.input_tokens as number,
    outputTokens: payload.output_tokens as number,
  };
  if (record.budgetDigest !== digest || !isValidPilotAiReconciliation(record)) return null;
  return { slot, record };
}

export function summarizePilotAiHistory(input: {
  events: StoredEvent[];
  digest: string;
  count: number;
  hasBaseline: boolean;
  baselineCount?: number | null;
}): ParsedHistory {
  const { events, digest, count } = input;
  const baseline: { startingCount: number } | null = input.hasBaseline && typeof input.baselineCount === "number"
    ? { startingCount: input.baselineCount } : null;
  const reservations = new Map<number, ParsedReservation>();
  const reservationsBySession = new Map<string, number>();
  const reservationsByWorkspace = new Map<string, number>();
  const rawSettlements = new Map<number, PilotAiObservation>();
  const reconciliations = new Map<number, PilotAiReconciliation>();
  let hold = false;
  let structuralInvalid = !baseline || count < 0 || count > PILOT_AI_MAX_ATTEMPTS || (baseline !== null && count < baseline.startingCount);
  for (const row of events) {
    if (row.event === "pilot.ai_hold") {
      hold = true;
      continue;
    }
    if (row.event === "pilot.ai_reserved") {
      const parsed = parseReservation(row, digest);
      if (!parsed || reservations.has(parsed.slot)) { structuralInvalid = true; continue; }
      reservations.set(parsed.slot, parsed.reservation);
      reservationsByWorkspace.set(
        parsed.reservation.workspaceId,
        (reservationsByWorkspace.get(parsed.reservation.workspaceId) ?? 0) + 1,
      );
      if (parsed.reservation.pilotSessionId) {
        reservationsBySession.set(
          parsed.reservation.pilotSessionId,
          (reservationsBySession.get(parsed.reservation.pilotSessionId) ?? 0) + 1,
        );
      }
      continue;
    }
    if (row.event === "pilot.ai_settled") {
      const parsed = parseSettlement(row, digest);
      if (!parsed || rawSettlements.has(parsed.slot)) { structuralInvalid = true; continue; }
      rawSettlements.set(parsed.slot, parsed.observation);
      continue;
    }
    if (row.event === "pilot.ai_reconciled") {
      const parsed = parseReconciliation(row, digest);
      if (!parsed || reconciliations.has(parsed.slot)) { structuralInvalid = true; continue; }
      reconciliations.set(parsed.slot, parsed.record);
      continue;
    }
    if (row.event === "pilot.ai_baseline") continue;
    structuralInvalid = true;
  }
  if (!baseline) structuralInvalid = true;
  const starting = baseline?.startingCount ?? 0;
  for (const [slot] of reservations) if (slot <= starting || slot > count) structuralInvalid = true;
  for (const [slot, observation] of rawSettlements) {
    const reservation = reservations.get(slot);
    const rawComplete = isCompleteSettlement(observation)
      && !(observation.state === "rejected" && observation.reason === "provider_rejected_unbilled");
    if (!reservation || reservation.attemptId !== observation.attemptId
        || (observation.state !== "unknown" && !rawComplete)) {
      structuralInvalid = true;
    }
  }

  const validReconciliations = new Set<number>();
  const evidenceSlots = new Map<string, number>();
  for (const [slot, record] of reconciliations) {
    if (evidenceSlots.has(record.evidenceSha256)) {
      structuralInvalid = true;
      hold = true;
    } else {
      evidenceSlots.set(record.evidenceSha256, slot);
    }
    if (slot > count) { structuralInvalid = true; continue; }
    const reservation = reservations.get(slot);
    const raw = rawSettlements.get(slot);
    if (!reservation || record.attemptId !== reservation.attemptId
        || record.workspaceId !== reservation.workspaceId || record.providerSessionId !== reservation.providerSessionId) {
      structuralInvalid = true;
      continue;
    }
    if (raw) {
      if (raw.state !== "unknown"
          || (raw.providerRequestId !== undefined && raw.providerRequestId !== record.providerRequestId)
          || (raw.inputTokens !== null && raw.inputTokens !== record.inputTokens)
          || (raw.outputTokens !== null && raw.outputTokens !== record.outputTokens)) {
        structuralInvalid = true;
        continue;
      }
    }
    validReconciliations.add(slot);
  }

  const settlements = new Map(rawSettlements);
  for (const slot of validReconciliations) {
    const record = reconciliations.get(slot)!;
    settlements.set(slot, reconciledPilotObservation(record));
  }

  let pending = false;
  let unresolvedInvalid = false;
  const providerIds = new Set<string>();
  if (baseline) {
    for (let slot = starting + 1; slot <= count; slot += 1) {
      const reservation = reservations.get(slot);
      const settlement = settlements.get(slot);
      if (!reservation) { structuralInvalid = true; continue; }
      if (!settlement) { pending = true; continue; }
      if (!isCompleteSettlement(settlement)) {
        unresolvedInvalid = true;
        continue;
      }
      if (settlement.providerRequestId) {
        if (providerIds.has(settlement.providerRequestId)) { unresolvedInvalid = true; hold = true; }
        providerIds.add(settlement.providerRequestId);
      }
    }
  }
  const invalid = structuralInvalid || unresolvedInvalid;
  const settledAll = !!baseline && !invalid && !pending;
  const nextSlot = settledAll && !hold && count < PILOT_AI_MAX_ATTEMPTS ? count + 1 : null;
  return {
    digest, count, baseline, reservations, reservationsBySession, reservationsByWorkspace, rawSettlements, settlements, reconciliations,
    hold, structuralInvalid, invalid, settledAll, nextSlot,
  };
}

/** Pure eligibility check over locked ledger history. Database writes happen only after this returns eligible. */
export function assessPilotAiReconciliation(
  history: ParsedHistory,
  record: PilotAiReconciliation,
  now: Date,
): PilotAiReconciliationAssessment {
  if (!isValidPilotAiReconciliation(record) || record.budgetDigest !== history.digest
      || !Number.isFinite(now.getTime())) return { ok: false, reason: "invalid_reconciliation" };
  if (history.structuralInvalid) return { ok: false, reason: "invalid_history" };
  if (history.hold) return { ok: false, reason: "hold_present" };

  const existing = history.reconciliations.get(record.slot);
  if (existing) {
    return sameReconciliation(existing, record)
      ? { ok: true, status: "already_reconciled", nextSlot: history.nextSlot }
      : { ok: false, reason: "conflicting_reconciliation" };
  }
  for (const [slot, other] of history.reconciliations) {
    if (slot !== record.slot && other.evidenceSha256 === record.evidenceSha256) return { ok: false, reason: "evidence_reused" };
  }
  if (record.slot !== history.count) return { ok: false, reason: "reservation_missing" };
  const reservation = history.reservations.get(record.slot);
  if (!reservation) return { ok: false, reason: "reservation_missing" };
  if (record.attemptId !== reservation.attemptId || record.workspaceId !== reservation.workspaceId
      || record.providerSessionId !== reservation.providerSessionId) {
    return { ok: false, reason: "reservation_mismatch" };
  }
  const issued = Date.parse(record.issuedAt);
  if (issued > now.getTime()) return { ok: false, reason: "statement_from_future" };
  if (now.getTime() - issued > 86_400_000) return { ok: false, reason: "statement_expired" };
  if (!reservation.createdAt || !Number.isFinite(Date.parse(reservation.createdAt))) return { ok: false, reason: "invalid_history" };
  if (issued < Date.parse(reservation.createdAt)) return { ok: false, reason: "statement_before_reservation" };

  const raw = history.rawSettlements.get(record.slot);
  if (raw) {
    if (raw.state !== "unknown") return { ok: false, reason: "settlement_not_unknown" };
    if ((raw.providerRequestId !== undefined && raw.providerRequestId !== record.providerRequestId)
        || (raw.inputTokens !== null && raw.inputTokens !== record.inputTokens)
        || (raw.outputTokens !== null && raw.outputTokens !== record.outputTokens)) {
      return { ok: false, reason: "usage_mismatch" };
    }
  }
  const nextSlot = record.slot < PILOT_AI_MAX_ATTEMPTS ? record.slot + 1 : null;
  return { ok: true, status: "eligible", nextSlot };
}

async function lockAndLoad(client: Queryable, bucketKey: string): Promise<{ count: number; digest: string } | null> {
  const bucket = await client.query<{ request_count: number }>(
    "SELECT request_count FROM rate_limit_buckets WHERE bucket_key = $1 FOR UPDATE", [bucketKey],
  );
  if (bucket.rows.length !== 1) return null;
  const count = Number(bucket.rows[0].request_count);
  if (!Number.isSafeInteger(count) || count < 0) return null;
  return { count, digest: pilotAiBudgetDigest(bucketKey) };
}

interface PilotAiLedgerSources {
  buckets: "rate_limit_buckets" | "pilot_ops.pilot_ai_budget";
  events: "audit_events" | "pilot_ops.pilot_ai_ledger_events";
}

const APPLICATION_LEDGER_SOURCES: PilotAiLedgerSources = {
  buckets: "rate_limit_buckets",
  events: "audit_events",
};
const OPERATOR_VIEW_SOURCES: PilotAiLedgerSources = {
  buckets: "pilot_ops.pilot_ai_budget",
  events: "pilot_ops.pilot_ai_ledger_events",
};

async function readHistory(
  client: Queryable,
  budgetDigest: string,
  count: number,
  sources: PilotAiLedgerSources = APPLICATION_LEDGER_SOURCES,
): Promise<ParsedHistory> {
  const result = await client.query<StoredEvent>(
    `SELECT idempotency_key, event, payload, created_at FROM ${sources.events}
     WHERE idempotency_key LIKE $1 ORDER BY id`,
    [`pilot-ai:v1:${budgetDigest}:%`],
  );
  const baselineRow = result.rows.find(row => row.event === "pilot.ai_baseline");
  const baselinePayload = baselineRow ? asRecord(baselineRow.payload) : null;
  const baselineValid = !!baselineRow && !!baselinePayload && baselinePayload.version === 1
    && baselinePayload.budget_digest === budgetDigest
    && typeof baselinePayload.starting_count === "number" && Number.isSafeInteger(baselinePayload.starting_count)
    && baselinePayload.starting_count >= 0 && baselinePayload.starting_count <= PILOT_AI_MAX_ATTEMPTS
    && typeof baselinePayload.evidence_digest === "string" && SHA256_RE.test(baselinePayload.evidence_digest)
    && baselineRow.idempotency_key === pilotAiIdempotencyKey(budgetDigest, "baseline");
  return summarizePilotAiHistory({
    events: result.rows.filter(row => row.event !== "pilot.ai_baseline"),
    digest: budgetDigest,
    count,
    hasBaseline: baselineValid,
    baselineCount: baselineValid ? Number(baselinePayload!.starting_count) : null,
  });
}

async function appendHold(client: Queryable, digest: string, slot: number, attemptId: string, reason: string): Promise<void> {
  try {
    await client.query(
      `INSERT INTO audit_events(idempotency_key, workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
       VALUES($1,NULL,'system',NULL,'pilot.ai_hold','pilot_ai_budget',NULL,$2::jsonb)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [pilotAiIdempotencyKey(digest, "hold"), JSON.stringify({ version: 1, budget_digest: digest, slot, attempt_id: attemptId, reason })],
    );
  } catch { /* A failed hold still leaves the caller blocked by the reserve/settle return. */ }
}

async function shortTransaction<T>(pool: Connector, run: (client: PoolClient) => Promise<T>): Promise<T> {
  return withTransaction(async client => {
    await client.query("SET LOCAL lock_timeout = '1500ms'");
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    return run(client);
  }, pool as Pool);
}

async function readPilotAiStatusFrom(
  pool: Connector,
  bucketKey: string,
  sources: PilotAiLedgerSources,
  workspaceId?: string,
): Promise<{
  count: number;
  startingCount: number | null;
  nextSlot: number | null;
  blocked: boolean;
  ownerReservations?: number;
}> {
  let client: PoolClient | undefined;
  let discard = false;
  try {
    client = await pool.connect();
    // Operator preflights use a SELECT-only role. Read in a consistent
    // read-only snapshot without taking row locks or requiring UPDATE.
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    const bucket = await client.query<{ request_count: number }>(
      `SELECT request_count FROM ${sources.buckets} WHERE bucket_key = $1`, [bucketKey],
    );
    if (bucket.rows.length !== 1) {
      await client.query("ROLLBACK");
      return {
        count: 0, startingCount: null, nextSlot: null, blocked: true,
        ...(workspaceId ? { ownerReservations: 0 } : {}),
      };
    }
    const count = Number(bucket.rows[0].request_count);
    if (!Number.isSafeInteger(count) || count < 0) {
      await client.query("ROLLBACK");
      return {
        count: 0, startingCount: null, nextSlot: null, blocked: true,
        ...(workspaceId ? { ownerReservations: 0 } : {}),
      };
    }
    const digest = pilotAiBudgetDigest(bucketKey);
    const history = await readHistory(client, digest, count, sources);
    await client.query("COMMIT");
    return {
      count,
      startingCount: history.baseline?.startingCount ?? null,
      nextSlot: history.nextSlot,
      blocked: history.invalid || history.hold || !history.settledAll || count >= PILOT_AI_MAX_ATTEMPTS,
      ...(workspaceId
        ? { ownerReservations: history.reservationsByWorkspace.get(workspaceId) ?? 0 }
        : {}),
    };
  } catch {
    if (client) {
      try { await client.query("ROLLBACK"); } catch { discard = true; }
    }
    return {
      count: 0, startingCount: null, nextSlot: null, blocked: true,
      ...(workspaceId ? { ownerReservations: 0 } : {}),
    };
  } finally {
    client?.release(discard);
  }
}

export function pilotAiLedger(pool: Connector = getPool()): PilotAiLedger {
  return {
    async reserve({ policy, scope, attemptId }): Promise<PilotAiReserveResult> {
      const sessionId = policy.state === "active" && typeof policy.sessionId === "string"
        ? policy.sessionId.toLowerCase() : "";
      if (policy.state !== "active" || !validatePilotAiScope(scope) || !validUuid(attemptId)
          || !policy.allowedWorkspaceIds.includes(scope.workspaceId.toLowerCase())
          || !BUCKET_RE.test(policy.bucketKey) || policy.budgetDigest !== pilotAiBudgetDigest(policy.bucketKey)
          || !Number.isInteger(policy.ownerMaxReservations)
          || policy.ownerMaxReservations < 1 || policy.ownerMaxReservations > PILOT_AI_MAX_ATTEMPTS
          || !validUuid(sessionId)
          || !Number.isInteger(policy.sessionMaxReservations)
          || policy.sessionMaxReservations < 1 || policy.sessionMaxReservations > PILOT_AI_MAX_SESSION_RESERVATIONS) {
        return { ok: false, code: "ai_paused" };
      }
      try {
        return await shortTransaction(pool, async client => {
          const locked = await lockAndLoad(client, policy.bucketKey);
          if (!locked) return { ok: false, code: "ai_accounting_pending" } as const;
          const history = await readHistory(client, locked.digest, locked.count);
          if (history.invalid || history.hold) {
            return { ok: false, code: "ai_accounting_pending" } as const;
          }
          if (!history.settledAll) return { ok: false, code: "ai_accounting_pending" } as const;
          if (locked.count >= PILOT_AI_MAX_ATTEMPTS) return { ok: false, code: "ai_budget_reached" } as const;
          const ownerReservations = history.reservationsByWorkspace.get(scope.workspaceId.toLowerCase()) ?? 0;
          if (ownerReservations >= policy.ownerMaxReservations) {
            return { ok: false, code: "ai_budget_reached" } as const;
          }
          const sessionReservations = history.reservationsBySession.get(sessionId) ?? 0;
          if (sessionReservations >= policy.sessionMaxReservations) {
            return { ok: false, code: "ai_budget_reached" } as const;
          }
          const slot = locked.count + 1;
          const updated = await client.query<{ request_count: number }>(
            `UPDATE rate_limit_buckets SET request_count = request_count + 1, updated_at = now()
             WHERE bucket_key = $1 RETURNING request_count`, [policy.bucketKey],
          );
          if (updated.rows.length !== 1 || Number(updated.rows[0].request_count) !== slot) {
            throw new Error("pilot_counter_mismatch");
          }
          const payload = {
            version: 1,
            budget_digest: locked.digest,
            slot,
            attempt_id: attemptId,
            workspace_id: scope.workspaceId.toLowerCase(),
            actor_id: scope.actorId.toLowerCase(),
            purpose: scope.purpose,
            conversation_id: scope.conversationId?.toLowerCase() ?? null,
            run_id: scope.runId?.toLowerCase() ?? null,
            provider_session_id: scope.providerSessionId.toLowerCase(),
            pilot_session_id: sessionId,
          };
          await client.query(
            `INSERT INTO audit_events(idempotency_key, workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
             VALUES($1,$2,'user',$3,'pilot.ai_reserved','pilot_ai_attempt',$4,$5::jsonb)`,
            [pilotAiIdempotencyKey(locked.digest, "reserved", slot), scope.workspaceId, scope.actorId, attemptId, JSON.stringify(payload)],
          );
          return { ok: true, reservation: { bucketKey: policy.bucketKey, budgetDigest: locked.digest, slot, attemptId } } as const;
        });
      } catch {
        return { ok: false, code: "ai_accounting_pending" };
      }
    },

    async settle({ reservation, observation }): Promise<{ ok: true } | { ok: false; code: "ai_accounting_pending" }> {
      if (!isValidPilotAiObservation(observation) || observation.attemptId !== reservation.attemptId
          || !BUCKET_RE.test(reservation.bucketKey)) {
        return { ok: false, code: "ai_accounting_pending" };
      }
      try {
        return await shortTransaction(pool, async client => {
          const locked = await lockAndLoad(client, reservation.bucketKey);
          if (!locked || locked.digest !== reservation.budgetDigest) {
            return { ok: false, code: "ai_accounting_pending" } as const;
          }
          const history = await readHistory(client, locked.digest, locked.count);
          if (history.hold) return { ok: false, code: "ai_accounting_pending" } as const;
          const existing = history.settlements.get(reservation.slot);
          if (existing) {
            if (existing.attemptId === observation.attemptId && sameObservation(existing, observation)) return { ok: true } as const;
            await appendHold(client, locked.digest, reservation.slot, observation.attemptId, "conflicting_settlement");
            return { ok: false, code: "ai_accounting_pending" } as const;
          }
          const reserved = history.reservations.get(reservation.slot);
          if (!reserved || reserved.attemptId !== observation.attemptId || reservation.slot !== locked.count) {
            await appendHold(client, locked.digest, reservation.slot, observation.attemptId, "unknown_reservation");
            return { ok: false, code: "ai_accounting_pending" } as const;
          }
          const normalized = normalizePilotAiObservation(observation);
          if (normalized.providerRequestId) {
            for (const prior of history.settlements.values()) {
              if (prior.providerRequestId === normalized.providerRequestId && prior.attemptId !== normalized.attemptId) {
                await appendHold(client, locked.digest, reservation.slot, observation.attemptId, "duplicate_provider_request_id");
                return { ok: false, code: "ai_accounting_pending" } as const;
              }
            }
          }
          const payload = {
            version: 1,
            budget_digest: locked.digest,
            slot: reservation.slot,
            attempt_id: normalized.attemptId,
            state: normalized.state,
            input_tokens: normalized.inputTokens,
            output_tokens: normalized.outputTokens,
            provider_request_id: normalized.providerRequestId ?? null,
            provider_error: normalized.providerError ? {
              http_status: normalized.providerError.httpStatus,
              ...(normalized.providerError.providerCode ? { provider_code: normalized.providerError.providerCode } : {}),
              ...(normalized.providerError.providerType ? { provider_type: normalized.providerError.providerType } : {}),
            } : null,
            reason: normalized.reason,
          };
          await client.query(
            `INSERT INTO audit_events(idempotency_key, workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
             SELECT $1, r.workspace_id, 'system', r.actor_id, 'pilot.ai_settled', 'pilot_ai_attempt', r.entity_id, $2::jsonb
             FROM audit_events r WHERE r.idempotency_key = $3 LIMIT 1`,
            [pilotAiIdempotencyKey(locked.digest, "settled", reservation.slot), JSON.stringify(payload),
             pilotAiIdempotencyKey(locked.digest, "reserved", reservation.slot)],
          );
          return { ok: true } as const;
        });
      } catch {
        return { ok: false, code: "ai_accounting_pending" };
      }
    },

    async reconcile({ record, bucketKey, operatorAllowlist, apply, now = new Date() }): Promise<PilotAiReconcileResult> {
      if (!isValidPilotAiReconciliation(record) || !BUCKET_RE.test(bucketKey)
          || pilotAiBudgetDigest(bucketKey) !== record.budgetDigest || !Number.isFinite(now.getTime())) {
        return { ok: false, reason: "invalid_reconciliation" };
      }
      try {
        return await shortTransaction(pool, async client => {
          const operator = await client.query<{ id: string; email: string }>(
            `SELECT id, email FROM app_users
             WHERE lower(btrim(email)) = (SELECT lower(btrim(email)) FROM app_users WHERE id = $1)
             LIMIT 2`, [record.operatorId],
          );
          if (operator.rows.length !== 1 || operator.rows[0].id !== record.operatorId
              || !isAllowedOperatorEmail(operator.rows[0].email, operatorAllowlist)) {
            return { ok: false, reason: "operator_not_allowed" } as const;
          }
          const locked = await lockAndLoad(client, bucketKey);
          if (!locked) return { ok: false, reason: "missing_bucket" } as const;
          if (locked.digest !== record.budgetDigest) return { ok: false, reason: "invalid_reconciliation" } as const;
          const history = await readHistory(client, locked.digest, locked.count);
          const assessed = assessPilotAiReconciliation(history, record, now);
          if (!assessed.ok) {
            if (apply && (assessed.reason === "conflicting_reconciliation" || assessed.reason === "evidence_reused")) {
              await appendHold(client, locked.digest, record.slot, record.attemptId, assessed.reason);
            }
            return assessed;
          }
          const result = {
            ok: true,
            slot: record.slot,
            disposition: record.disposition,
            inputTokens: record.inputTokens,
            outputTokens: record.outputTokens,
            providerRequestIdPresent: Boolean(record.providerRequestId),
          } as const;
          if (assessed.status === "already_reconciled") {
            return { ...result, outcome: "already_reconciled", nextSlot: history.nextSlot } as const;
          }
          const reused = await client.query(
            "SELECT id FROM audit_events WHERE event = 'pilot.ai_reconciled' AND payload->>'evidence_sha256' = $1 AND idempotency_key <> $2 LIMIT 2",
            [record.evidenceSha256, pilotAiIdempotencyKey(locked.digest, "reconciled", record.slot)],
          );
          if (reused.rows.length > 0) {
            if (apply) await appendHold(client, locked.digest, record.slot, record.attemptId, "evidence_reused");
            return { ok: false, reason: "evidence_reused" } as const;
          }
          if (!apply) return { ...result, outcome: "dry_run", nextSlot: assessed.nextSlot } as const;

          const inserted = await client.query(
            `INSERT INTO audit_events(idempotency_key, workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
             VALUES($1,$2,'user',$3,'pilot.ai_reconciled','pilot_ai_attempt',$4,$5::jsonb)`,
            [
              pilotAiIdempotencyKey(locked.digest, "reconciled", record.slot),
              record.workspaceId,
              record.operatorId,
              record.attemptId,
              JSON.stringify({
                version: 1,
                budget_digest: record.budgetDigest,
                slot: record.slot,
                attempt_id: record.attemptId,
                workspace_id: record.workspaceId,
                provider_session_id: record.providerSessionId,
                operator_id: record.operatorId,
                provider: record.provider,
                model: record.model,
                issued_at: record.issuedAt,
                evidence_sha256: record.evidenceSha256,
                statement_sha256: record.statementSha256,
                evidence_source: record.evidenceSource,
                disposition: record.disposition,
                provider_request_id: record.providerRequestId ?? null,
                input_tokens: record.inputTokens,
                output_tokens: record.outputTokens,
              }),
            ],
          );
          if (inserted.rowCount !== 1) throw new Error("reconciliation_insert_failed");
          const updated = await readHistory(client, locked.digest, locked.count);
          if (updated.hold || updated.invalid || updated.structuralInvalid || updated.nextSlot !== assessed.nextSlot) {
            throw new Error("reconciliation_readback_failed");
          }
          return { ...result, outcome: "applied", nextSlot: updated.nextSlot } as const;
        });
      } catch {
        return { ok: false, reason: "database_error" };
      }
    },

    async status(bucketKey) {
      return readPilotAiStatusFrom(pool, bucketKey, APPLICATION_LEDGER_SOURCES);
    },
  };
}

function sameReconciliation(left: PilotAiReconciliation, right: PilotAiReconciliation): boolean {
  return left.version === right.version && left.budgetDigest === right.budgetDigest && left.slot === right.slot
    && left.attemptId === right.attemptId && left.workspaceId === right.workspaceId
    && left.providerSessionId === right.providerSessionId && left.operatorId === right.operatorId
    && left.provider === right.provider && left.model === right.model && left.issuedAt === right.issuedAt
    && left.evidenceSha256 === right.evidenceSha256 && left.statementSha256 === right.statementSha256
    && left.evidenceSource === right.evidenceSource && left.disposition === right.disposition
    && (left.providerRequestId ?? null) === (right.providerRequestId ?? null)
    && left.inputTokens === right.inputTokens && left.outputTokens === right.outputTokens;
}

function sameObservation(left: PilotAiObservation, right: PilotAiObservation): boolean {
  return left.state === right.state && left.inputTokens === right.inputTokens
    && left.outputTokens === right.outputTokens
    && (left.providerRequestId ?? null) === (right.providerRequestId ?? null)
    && sameProviderError(left.providerError, right.providerError)
    && left.reason === right.reason;
}

function sameProviderError(left: PilotAiProviderError | undefined, right: PilotAiProviderError | undefined): boolean {
  if (!left || !right) return left === right;
  return left.httpStatus === right.httpStatus
    && (left.providerCode ?? null) === (right.providerCode ?? null)
    && (left.providerType ?? null) === (right.providerType ?? null);
}

export async function recordPilotAiBaseline(
  pool: Connector,
  input: { bucketKey: string; expectedCount: number; evidenceDigest: string; operatorCode: string },
): Promise<{ ok: true } | { ok: false; reason: "missing_bucket" | "count_mismatch" | "already_recorded" | "existing_attempts" }> {
  if (!BUCKET_RE.test(input.bucketKey) || !Number.isSafeInteger(input.expectedCount)
      || input.expectedCount < 0 || input.expectedCount > PILOT_AI_MAX_ATTEMPTS
      || !SHA256_RE.test(input.evidenceDigest) || !input.operatorCode.trim()
      || input.operatorCode.trim().length > 100) {
    return { ok: false, reason: "count_mismatch" };
  }
  const digest = pilotAiBudgetDigest(input.bucketKey);
  return shortTransaction(pool, async client => {
    const locked = await lockAndLoad(client, input.bucketKey);
    if (!locked) return { ok: false, reason: "missing_bucket" } as const;
    if (locked.count !== input.expectedCount) return { ok: false, reason: "count_mismatch" } as const;
    const existing = await client.query<{ event: string }>(
      "SELECT event FROM audit_events WHERE idempotency_key LIKE $1 ORDER BY id LIMIT 1",
      [`pilot-ai:v1:${digest}:%`],
    );
    if (existing.rows.some(row => row.event === "pilot.ai_baseline")) return { ok: false, reason: "already_recorded" } as const;
    if (existing.rows.length > 0) return { ok: false, reason: "existing_attempts" } as const;
    await client.query(
      `INSERT INTO audit_events(idempotency_key, workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
       VALUES($1,NULL,'system',NULL,'pilot.ai_baseline','pilot_ai_budget',NULL,$2::jsonb)`,
      [pilotAiIdempotencyKey(digest, "baseline"), JSON.stringify({
        version: 1, budget_digest: digest, starting_count: input.expectedCount,
        evidence_digest: input.evidenceDigest.toLowerCase(), operator_code: input.operatorCode.trim(),
      })],
    );
    return { ok: true } as const;
  });
}

export async function readPilotAiStatus(
  pool: Connector,
  bucketKey: string,
): Promise<{ count: number; startingCount: number | null; nextSlot: number | null; blocked: boolean }> {
  return pilotAiLedger(pool).status(bucketKey);
}

/** Restricted operator status reader. Requires SELECT on the narrow pilot_ops views only. */
export async function readPilotAiStatusFromOperatorViews(
  pool: Connector,
  bucketKey: string,
): Promise<{ count: number; startingCount: number | null; nextSlot: number | null; blocked: boolean }> {
  return readPilotAiStatusFrom(pool, bucketKey, OPERATOR_VIEW_SOURCES);
}

/**
 * Read the global budget and one workspace's prior reservations in the same
 * restricted snapshot. Only the requested count is returned; no other owner
 * identifiers cross this interface.
 */
export async function readPilotAiSessionBudgetFromOperatorViews(
  pool: Connector,
  bucketKey: string,
  workspaceId: string,
): Promise<{
  count: number;
  startingCount: number | null;
  nextSlot: number | null;
  blocked: boolean;
  ownerReservations: number;
}> {
  if (!BUCKET_RE.test(bucketKey) || !UUID_RE.test(workspaceId)) throw new Error("invalid_operator_budget_request");
  const snapshot = await readPilotAiStatusFrom(
    pool, bucketKey, OPERATOR_VIEW_SOURCES, workspaceId.toLowerCase(),
  );
  return { ...snapshot, ownerReservations: snapshot.ownerReservations ?? 0 };
}

/**
 * Read-only control-plane input. Uses only the two restricted pilot_ops views.
 * Callers receive private ledger evidence and must keep raw payloads private.
 */
export async function readPilotAiControlLedgerFromOperatorViews(
  pool: Connector,
  bucketKey: string,
): Promise<{ count: number; events: StoredEvent[] }> {
  if (!BUCKET_RE.test(bucketKey)) throw new Error("invalid_bucket");
  let client: PoolClient | undefined;
  let discard = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    const bucket = await client.query<{ request_count: number }>(
      "SELECT request_count FROM pilot_ops.pilot_ai_budget WHERE bucket_key = $1", [bucketKey],
    );
    if (bucket.rows.length !== 1) throw new Error("invalid_bucket");
    const count = Number(bucket.rows[0].request_count);
    if (!Number.isSafeInteger(count) || count < 0 || count > PILOT_AI_MAX_ATTEMPTS) throw new Error("invalid_history");
    const digest = pilotAiBudgetDigest(bucketKey);
    const events = await client.query<StoredEvent>(
      `SELECT idempotency_key, event, payload, created_at
       FROM pilot_ops.pilot_ai_ledger_events
       WHERE idempotency_key LIKE $1
       ORDER BY id`, [`pilot-ai:v1:${digest}:%`],
    );
    await client.query("COMMIT");
    return { count, events: events.rows };
  } catch (error) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch { discard = true; }
    }
    if (error instanceof Error && error.message === "invalid_bucket") throw error;
    throw new Error("pilot_control_ledger_unavailable");
  } finally {
    client?.release(discard);
  }
}
