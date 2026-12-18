import { describe, expect, it } from "vitest";
import {
  assessPilotAiReconciliation,
  normalizePilotAiObservation,
  summarizePilotAiHistory,
} from "./pilot-ai-ledger";
import { pilotAiBudgetDigest, pilotAiIdempotencyKey, type PilotAiObservation } from "@/lib/studio/pilot-ai";

const digest = pilotAiBudgetDigest("studio-preview-ai:clean-pilot");
const attemptOne = "11111111-1111-4111-8111-111111111111";
const attemptTwo = "22222222-2222-4222-8222-222222222222";
const workspace = "33333333-3333-4333-8333-333333333333";
const actor = "44444444-4444-4444-8444-444444444444";
const session = "55555555-5555-4555-8555-555555555555";
const randomWorkspace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const randomSession = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const baseline = {
  idempotency_key: pilotAiIdempotencyKey(digest, "baseline"),
  event: "pilot.ai_baseline",
  payload: { version: 1, budget_digest: digest, starting_count: 5, evidence_digest: "a".repeat(64), operator_code: "OP-01" },
};
function reservation(slot: number, attemptId: string, pilotSessionId?: string) {
  return {
    idempotency_key: pilotAiIdempotencyKey(digest, "reserved", slot),
    event: "pilot.ai_reserved",
    created_at: "2026-12-16T14:38:45.000Z",
    payload: {
      version: 1, budget_digest: digest, slot, attempt_id: attemptId, workspace_id: workspace,
      actor_id: actor, purpose: "studio_answer", conversation_id: null, run_id: null, provider_session_id: session,
      ...(pilotSessionId ? { pilot_session_id: pilotSessionId } : {}),
    },
  };
}

function reconciliation(slot: number, attemptId: string, overrides: Record<string, unknown> = {}) {
  const record = {
    version: 1,
    budgetDigest: digest,
    slot,
    attemptId,
    workspaceId: workspace,
    providerSessionId: session,
    operatorId: actor,
    provider: "opencode",
    model: "deepseek-v4.1-flash",
    issuedAt: "2026-12-16T15:04:00.000Z",
    evidenceSha256: String(slot).padStart(64, "c"),
    statementSha256: "d".repeat(64),
    evidenceSource: "provider_usage_export",
    disposition: "reported",
    providerRequestId: `confirmed-${slot}`,
    inputTokens: 50,
    outputTokens: 20,
    ...overrides,
  };
  return {
    idempotency_key: `pilot-ai:v1:${digest}:slot:${slot}:reconciled`,
    event: "pilot.ai_reconciled",
    payload: {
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
    },
  };
}

const unresolved = (slot: number, attemptId: string) => settlement(slot, attemptId, {
  state: "unknown", inputTokens: null, outputTokens: null, providerRequestId: undefined, reason: "provider_http_error",
});
function settlement(slot: number, attemptId: string, overrides: Partial<PilotAiObservation> = {}) {
  const observation: PilotAiObservation = {
    attemptId, state: "reported", inputTokens: 12, outputTokens: 4, providerRequestId: `req-${slot}`, reason: "ok", ...overrides,
  };
  return {
    idempotency_key: pilotAiIdempotencyKey(digest, "settled", slot),
    event: "pilot.ai_settled",
    payload: {
      version: 1, budget_digest: digest, slot, attempt_id: attemptId, state: observation.state,
      input_tokens: observation.inputTokens, output_tokens: observation.outputTokens,
      provider_request_id: observation.providerRequestId ?? null, reason: observation.reason,
      ...(observation.providerError ? {
        provider_error: {
          http_status: observation.providerError.httpStatus,
          ...(observation.providerError.providerCode ? { provider_code: observation.providerError.providerCode } : {}),
          ...(observation.providerError.providerType ? { provider_type: observation.providerError.providerType } : {}),
        },
      } : {}),
    },
  };
}

describe("pilot AI ledger history", () => {
  it("accepts the verified starting count before the first reserved slot", () => {
    const history = summarizePilotAiHistory({ events: [], digest, count: 5, hasBaseline: true, baselineCount: 5 });
    expect(history).toMatchObject({ invalid: false, hold: false, settledAll: true, nextSlot: 6 });
    expect(baseline.event).toBe("pilot.ai_baseline");
  });

  it("counts reservations by approved pilot session while retaining legacy rows without that field", () => {
    const approved = "66666666-6666-4666-8666-666666666666";
    const otherApproved = "77777777-7777-4777-8777-777777777777";
    const history = summarizePilotAiHistory({
      events: [
        reservation(6, attemptOne, approved),
        reservation(7, attemptTwo, approved),
        reservation(8, "88888888-8888-4888-8888-888888888888", otherApproved),
        reservation(9, "99999999-9999-4999-8999-999999999999"),
      ],
      digest, count: 9, hasBaseline: true, baselineCount: 5,
    });
    expect(history.structuralInvalid).toBe(false);
    expect(history.reservationsBySession.get(approved)).toBe(2);
    expect(history.reservationsBySession.get(otherApproved)).toBe(1);
    expect(history.reservationsBySession.size).toBe(2);
    expect(history.reservationsByWorkspace.get(workspace)).toBe(4);
    expect(history.reservationsByWorkspace.size).toBe(1);
  });

  it("rejects malformed approved-session reservation metadata", () => {
    const invalid = reservation(6, attemptOne);
    (invalid.payload as Record<string, unknown>).pilot_session_id = "not-a-session";
    expect(summarizePilotAiHistory({
      events: [invalid], digest, count: 6, hasBaseline: true, baselineCount: 5,
    }).structuralInvalid).toBe(true);
  });

  it("blocks on a pending or unknown prior slot and releases after a complete settlement", () => {
    const pending = summarizePilotAiHistory({
      events: [reservation(6, attemptOne)], digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    expect(pending).toMatchObject({ invalid: false, settledAll: false, nextSlot: null });
    const settled = summarizePilotAiHistory({
      events: [reservation(6, attemptOne), settlement(6, attemptOne)], digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    expect(settled).toMatchObject({ invalid: false, settledAll: true, nextSlot: 7 });
    const unknown = summarizePilotAiHistory({
      events: [reservation(6, attemptOne), settlement(6, attemptOne, { state: "unknown", inputTokens: null, outputTokens: null, providerRequestId: undefined, reason: "missing_provider_request_id" })],
      digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    expect(unknown).toMatchObject({ invalid: true });
  });

  it("rejects duplicate provider identities and malformed records", () => {
    const duplicate = summarizePilotAiHistory({
      events: [
        reservation(6, attemptOne), settlement(6, attemptOne),
        reservation(7, attemptTwo), settlement(7, attemptTwo, { providerRequestId: "req-6" }),
      ],
      digest, count: 7, hasBaseline: true, baselineCount: 5,
    });
    expect(duplicate.hold).toBe(true);
    const malformed = summarizePilotAiHistory({
      events: [{ ...reservation(6, attemptOne), payload: { version: 1 } }], digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    expect(malformed.invalid).toBe(true);
    const missingBaseline = summarizePilotAiHistory({ events: [], digest, count: 5, hasBaseline: false });
    expect(missingBaseline.invalid).toBe(true);
  });

  it("holds missing identity or incomplete usage instead of settling reported", () => {
    const base: PilotAiObservation = { attemptId: attemptOne, state: "reported", inputTokens: 4, outputTokens: 2, providerRequestId: "req-1", reason: "ok" };
    expect(normalizePilotAiObservation({ ...base, providerRequestId: undefined })).toMatchObject({ state: "unknown", reason: "missing_provider_request_id" });
    expect(normalizePilotAiObservation({ ...base, inputTokens: null })).toMatchObject({ state: "unknown", reason: "incomplete_usage" });
    expect(normalizePilotAiObservation({ ...base, state: "rejected", inputTokens: 0, outputTokens: 0, reason: "deadline_before_dispatch" }))
      .toMatchObject({ state: "rejected" });
  });

  it("retains validated HTTP diagnostics on an unknown settlement and rejects untrusted extras", () => {
    const providerError = { httpStatus: 403, providerCode: "insufficient_quota", providerType: "quota_exceeded" } as const;
    const unknown = settlement(6, attemptOne, {
      state: "unknown", inputTokens: null, outputTokens: null, providerRequestId: undefined,
      reason: "provider_http_error", providerError,
    });
    const history = summarizePilotAiHistory({
      events: [reservation(6, attemptOne), unknown], digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    expect(history.invalid).toBe(true);
    expect(history.settlements.get(6)?.providerError).toEqual(providerError);

    const unsafe = settlement(6, attemptOne, {
      state: "unknown", inputTokens: null, outputTokens: null, providerRequestId: undefined,
      reason: "provider_http_error", providerError,
    });
    (unsafe.payload as Record<string, unknown>).provider_error = {
      http_status: 403, provider_code: "bad code", message: "PRIVATE_PROVIDER_MESSAGE",
    };
    expect(summarizePilotAiHistory({
      events: [reservation(6, attemptOne), unsafe], digest, count: 6, hasBaseline: true, baselineCount: 5,
    }).invalid).toBe(true);
  });

  it("resolves a pending or unknown reservation through append-only evidence without changing raw usage", () => {
    const rawUnknown = unresolved(6, attemptOne);
    const reported = reconciliation(6, attemptOne);
    const history = summarizePilotAiHistory({
      events: [reservation(6, attemptOne), rawUnknown, reported], digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    expect(history).toMatchObject({ structuralInvalid: false, invalid: false, hold: false, settledAll: true, nextSlot: 7 });
    expect(history.settlements.get(6)).toMatchObject({
      state: "reported", inputTokens: 50, outputTokens: 20, providerRequestId: "confirmed-6", reason: "ok",
    });
    expect(history.rawSettlements.get(6)).toMatchObject({
      state: "unknown", inputTokens: null, outputTokens: null, reason: "provider_http_error",
    });
    expect(history.reconciliations.get(6)).toMatchObject({
      disposition: "reported", evidenceSource: "provider_usage_export", statementSha256: "d".repeat(64),
    });

    const rejection = reconciliation(6, attemptOne, {
      evidenceSha256: "e".repeat(64), evidenceSource: "provider_rejection_confirmation",
      disposition: "rejected_unbilled", providerRequestId: undefined, inputTokens: 0, outputTokens: 0,
    });
    const pending = summarizePilotAiHistory({
      events: [reservation(6, attemptOne), rejection], digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    expect(pending).toMatchObject({ structuralInvalid: false, invalid: false, settledAll: true, nextSlot: 7 });
    expect(pending.rawSettlements.has(6)).toBe(false);
    expect(pending.settlements.get(6)).toMatchObject({
      state: "rejected", inputTokens: 0, outputTokens: 0, reason: "provider_rejected_unbilled",
    });
  });

  it.each([
    ["attempt", { attemptId: attemptTwo }],
    ["workspace", { workspaceId: randomWorkspace }],
    ["provider session", { providerSessionId: randomSession }],
  ])("rejects a reconciliation with a mismatched %s", (_name, patch) => {
    const history = summarizePilotAiHistory({
      events: [reservation(6, attemptOne), unresolved(6, attemptOne), reconciliation(6, attemptOne, patch as Record<string, unknown>)],
      digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    expect(history).toMatchObject({ structuralInvalid: true, invalid: true, settledAll: false, nextSlot: null });
  });

  it("requires reconciliation to preserve known request identity and token counts", () => {
    const raw = settlement(6, attemptOne, {
      state: "unknown", inputTokens: 12, outputTokens: 4, providerRequestId: "observed-request", reason: "incomplete_usage",
    });
    const matched = reconciliation(6, attemptOne, { providerRequestId: "observed-request", inputTokens: 12, outputTokens: 4 });
    expect(summarizePilotAiHistory({
      events: [reservation(6, attemptOne), raw, matched], digest, count: 6, hasBaseline: true, baselineCount: 5,
    })).toMatchObject({ invalid: false, settledAll: true, nextSlot: 7 });
    for (const patch of [{ providerRequestId: "different-request" }, { inputTokens: 13 }, { outputTokens: 5 }]) {
      const history = summarizePilotAiHistory({
        events: [reservation(6, attemptOne), raw, reconciliation(6, attemptOne, patch)], digest, count: 6, hasBaseline: true, baselineCount: 5,
      });
      expect(history).toMatchObject({ structuralInvalid: true, invalid: true, nextSlot: null });
    }
  });

  it("refuses reconciliation of a known complete settlement, malformed evidence, or reused evidence", () => {
    const alreadyKnown = summarizePilotAiHistory({
      events: [reservation(6, attemptOne), settlement(6, attemptOne), reconciliation(6, attemptOne)],
      digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    expect(alreadyKnown).toMatchObject({ structuralInvalid: true, invalid: true, nextSlot: null });

    const unsafe = reconciliation(6, attemptOne);
    (unsafe.payload as Record<string, unknown>).message = "PRIVATE_PROVIDER_MESSAGE";
    expect(summarizePilotAiHistory({
      events: [reservation(6, attemptOne), unresolved(6, attemptOne), unsafe],
      digest, count: 6, hasBaseline: true, baselineCount: 5,
    }).invalid).toBe(true);

    const reused = summarizePilotAiHistory({
      events: [
        reservation(6, attemptOne), unresolved(6, attemptOne),
        reconciliation(6, attemptOne, { evidenceSha256: "e".repeat(64) }),
        reservation(7, attemptTwo), unresolved(7, attemptTwo),
        reconciliation(7, attemptTwo, { evidenceSha256: "e".repeat(64), providerRequestId: "confirmed-7" }),
      ],
      digest, count: 7, hasBaseline: true, baselineCount: 5,
    });
    expect(reused).toMatchObject({ invalid: true, hold: true, nextSlot: null });

    const conflicting = summarizePilotAiHistory({
      events: [reservation(6, attemptOne), unresolved(6, attemptOne), reconciliation(6, attemptOne),
        reconciliation(6, attemptOne, { statementSha256: "f".repeat(64) })],
      digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    expect(conflicting).toMatchObject({ structuralInvalid: true, invalid: true, nextSlot: null });
  });

  it("assesses reconciliation against the locked history, including timing and idempotence", () => {
    const rawUnknown = unresolved(6, attemptOne);
    const record = reconciliation(6, attemptOne).payload;
    const asRecord = {
      version: 1 as const, budgetDigest: record.budget_digest, slot: 6, attemptId: attemptOne, workspaceId: workspace,
      providerSessionId: session, operatorId: actor, provider: "opencode" as const, model: "deepseek-v4.1-flash" as const,
      issuedAt: record.issued_at, evidenceSha256: record.evidence_sha256, statementSha256: record.statement_sha256,
      evidenceSource: "provider_usage_export" as const, disposition: "reported" as const,
      providerRequestId: record.provider_request_id!, inputTokens: record.input_tokens, outputTokens: record.output_tokens,
    };
    const baseHistory = summarizePilotAiHistory({
      events: [reservation(6, attemptOne), rawUnknown], digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    const now = new Date("2026-12-16T15:05:00.000Z");
    expect(assessPilotAiReconciliation(baseHistory, asRecord, now)).toEqual({ ok: true, status: "eligible", nextSlot: 7 });
    expect(assessPilotAiReconciliation(baseHistory, { ...asRecord, issuedAt: "2026-12-16T14:00:00.000Z" }, now))
      .toEqual({ ok: false, reason: "statement_before_reservation" });
    expect(assessPilotAiReconciliation(baseHistory, { ...asRecord, issuedAt: "2026-12-16T15:06:00.000Z" }, now))
      .toEqual({ ok: false, reason: "statement_from_future" });
    expect(assessPilotAiReconciliation(baseHistory, { ...asRecord, statementSha256: "not-a-digest" }, now))
      .toEqual({ ok: false, reason: "invalid_reconciliation" });

    const applied = summarizePilotAiHistory({
      events: [reservation(6, attemptOne), rawUnknown, reconciliation(6, attemptOne)], digest, count: 6, hasBaseline: true, baselineCount: 5,
    });
    expect(assessPilotAiReconciliation(applied, asRecord, now)).toEqual({ ok: true, status: "already_reconciled", nextSlot: 7 });
    expect(assessPilotAiReconciliation(applied, { ...asRecord, statementSha256: "f".repeat(64) }, now))
      .toEqual({ ok: false, reason: "conflicting_reconciliation" });
  });
});
