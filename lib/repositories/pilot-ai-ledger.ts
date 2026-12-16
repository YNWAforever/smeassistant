import "server-only";
import type { Pool, PoolClient } from "pg";
import { getPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import {
  PILOT_AI_MAX_ATTEMPTS,
  isValidPilotAiObservation,
  isValidProviderRequestId,
  pilotAiBudgetDigest,
  pilotAiIdempotencyKey,
  validatePilotAiScope,
  type PilotAiObservation,
  type PilotAiPolicy,
  type PilotAiProviderError,
  type PilotAiReservation,
  type PilotAiReserveResult,
  type PilotAiScope,
} from "@/lib/studio/pilot-ai";

type Queryable = Pick<PoolClient, "query">;
type Connector = Pick<Pool, "connect">;

interface StoredEvent {
  idempotency_key: string;
  event: string;
  payload: unknown;
}

interface ParsedHistory {
  baseline: { startingCount: number } | null;
  reservations: Map<number, { attemptId: string }>;
  settlements: Map<number, PilotAiObservation>;
  hold: boolean;
  invalid: boolean;
  settledAll: boolean;
  nextSlot: number | null;
}

export interface PilotAiLedger {
  reserve(input: { policy: Extract<PilotAiPolicy, { state: "active" }>; scope: PilotAiScope; attemptId: string }): Promise<PilotAiReserveResult>;
  settle(input: { reservation: PilotAiReservation; observation: PilotAiObservation }): Promise<{ ok: true } | { ok: false; code: "ai_accounting_pending" }>;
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
    && observation.reason === "deadline_before_dispatch";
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

function parseReservation(row: StoredEvent, digest: string): { slot: number; attemptId: string } | null {
  const payload = asRecord(row.payload);
  if (!payload || payload.version !== 1 || payload.budget_digest !== digest) return null;
  const slot = payload.slot;
  if (typeof slot !== "number" || !Number.isSafeInteger(slot) || slot < 1 || slot > PILOT_AI_MAX_ATTEMPTS) return null;
  if (!validUuid(payload.attempt_id) || !validUuid(payload.workspace_id) || !validUuid(payload.actor_id)) return null;
  if (typeof payload.purpose !== "string" || !PURPOSES.has(payload.purpose)) return null;
  if (payload.conversation_id !== undefined && payload.conversation_id !== null && !validUuid(payload.conversation_id)) return null;
  if (payload.run_id !== undefined && payload.run_id !== null && !validUuid(payload.run_id)) return null;
  if (!validUuid(payload.provider_session_id)) return null;
  if (row.idempotency_key !== pilotAiIdempotencyKey(digest, "reserved", slot)) return null;
  return { slot, attemptId: payload.attempt_id };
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
  const reservations = new Map<number, { attemptId: string }>();
  const settlements = new Map<number, PilotAiObservation>();
  let hold = false;
  let invalid = !baseline || count < 0 || count > PILOT_AI_MAX_ATTEMPTS || (baseline !== null && count < baseline.startingCount);
  for (const row of events) {
    if (row.event === "pilot.ai_hold") {
      hold = true;
      continue;
    }
    if (row.event === "pilot.ai_reserved") {
      const parsed = parseReservation(row, digest);
      if (!parsed || reservations.has(parsed.slot)) { invalid = true; continue; }
      reservations.set(parsed.slot, { attemptId: parsed.attemptId });
      continue;
    }
    if (row.event === "pilot.ai_settled") {
      const parsed = parseSettlement(row, digest);
      if (!parsed || settlements.has(parsed.slot)) { invalid = true; continue; }
      settlements.set(parsed.slot, parsed.observation);
      continue;
    }
    if (row.event === "pilot.ai_baseline") continue;
    invalid = true;
  }
  if (!baseline) invalid = true;
  const starting = baseline?.startingCount ?? 0;
  for (const [slot] of reservations) if (slot <= starting || slot > count) invalid = true;
  for (const [slot, observation] of settlements) {
    const reservation = reservations.get(slot);
    if (!reservation || reservation.attemptId !== observation.attemptId || !isCompleteSettlement(observation)) {
      invalid = true;
    }
  }
  let pending = false;
  const providerIds = new Set<string>();
  if (baseline) {
    for (let slot = starting + 1; slot <= count; slot += 1) {
      const reservation = reservations.get(slot);
      const settlement = settlements.get(slot);
      if (!reservation) { invalid = true; continue; }
      if (!settlement) { pending = true; continue; }
      if (isCompleteSettlement(settlement) && settlement.providerRequestId) {
        if (providerIds.has(settlement.providerRequestId)) { invalid = true; hold = true; }
        providerIds.add(settlement.providerRequestId);
      }
    }
  }
  const settledAll = !!baseline && !invalid && !pending;
  const nextSlot = settledAll && !hold && count < PILOT_AI_MAX_ATTEMPTS ? count + 1 : null;
  return { baseline, reservations, settlements, hold, invalid, settledAll, nextSlot };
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

async function readHistory(client: Queryable, budgetDigest: string, count: number): Promise<ParsedHistory> {
  const result = await client.query<StoredEvent>(
    `SELECT idempotency_key, event, payload FROM audit_events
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

export function pilotAiLedger(pool: Connector = getPool()): PilotAiLedger {
  return {
    async reserve({ policy, scope, attemptId }): Promise<PilotAiReserveResult> {
      if (policy.state !== "active" || !validatePilotAiScope(scope) || !validUuid(attemptId)
          || !policy.allowedWorkspaceIds.includes(scope.workspaceId.toLowerCase())) {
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

    async status(bucketKey) {
      try {
        return await shortTransaction(pool, async client => {
          const locked = await lockAndLoad(client, bucketKey);
          if (!locked) return { count: 0, startingCount: null, nextSlot: null, blocked: true };
          const history = await readHistory(client, locked.digest, locked.count);
          return {
            count: locked.count,
            startingCount: history.baseline?.startingCount ?? null,
            nextSlot: history.nextSlot,
            blocked: history.invalid || history.hold || !history.settledAll || locked.count >= PILOT_AI_MAX_ATTEMPTS,
          };
        });
      } catch {
        return { count: 0, startingCount: null, nextSlot: null, blocked: true };
      }
    },
  };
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
