import { describe, expect, it } from "vitest";
import {
  PILOT_AI_BASE_URL,
  PILOT_AI_MODEL,
  classifyPilotAiFailure,
  isValidPilotAiObservation,
  pilotAiBucketKey,
  pilotAiBudgetDigest,
  pilotAiIdempotencyKey,
  resolvePilotAiPolicy,
  validatePilotAiScope,
} from "./pilot-ai";

const workspaceOne = "11111111-1111-4111-8111-111111111111";
const workspaceTwo = "22222222-2222-4222-8222-222222222222";
const actor = "33333333-3333-4333-8333-333333333333";
const session = "44444444-4444-4444-8444-444444444444";
const validEnv = {
  VERCEL_ENV: "preview",
  VERCEL_GIT_COMMIT_REF: "codex/studio-reliability-pilot",
  STUDIO_PREVIEW_AI_BUDGET_ID: "clean-pilot",
  STUDIO_PREVIEW_AI_SESSION_ID: session,
  STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS: "3",
  STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS: "6",
  STUDIO_CAMPAIGN_WORKSPACE_IDS: `${workspaceOne},${workspaceTwo}`,
  OPENCODE_API_KEY: "test-key",
  LLM_BASE_URL: PILOT_AI_BASE_URL,
  LLM_MODEL: PILOT_AI_MODEL,
} as const;

describe("pilot AI policy", () => {
  it("keeps production and unrelated previews on their existing path", () => {
    expect(resolvePilotAiPolicy({ VERCEL_ENV: "production" })).toEqual({ state: "inactive" });
    expect(resolvePilotAiPolicy({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "another-branch" })).toEqual({ state: "inactive" });
  });

  it("activates strict checks with an exact branch, budget, provider and cohort", () => {
    expect(resolvePilotAiPolicy(validEnv)).toEqual({
      state: "active",
      bucketKey: "studio-preview-ai:clean-pilot",
      budgetDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
      allowedWorkspaceIds: [workspaceOne, workspaceTwo],
      ownerMaxReservations: 6,
      sessionId: session,
      sessionMaxReservations: 3,
    });
  });

  it("blocks a branch or budget mismatch in strict preview mode", () => {
    const { STUDIO_PREVIEW_AI_BUDGET_ID: _budget, ...withoutBudget } = validEnv;
    expect(resolvePilotAiPolicy(withoutBudget)).toEqual({ state: "blocked", reason: "pilot_budget_invalid" });
    expect(resolvePilotAiPolicy({ ...validEnv, VERCEL_GIT_COMMIT_REF: "another-branch" })).toEqual({ state: "blocked", reason: "pilot_branch_mismatch" });
    expect(resolvePilotAiPolicy({ ...validEnv, STUDIO_PREVIEW_AI_BUDGET_ID: "../bad" })).toEqual({ state: "blocked", reason: "pilot_budget_invalid" });
  });

  it("blocks malformed cohorts and unexpected providers", () => {
    expect(resolvePilotAiPolicy({ ...validEnv, STUDIO_CAMPAIGN_WORKSPACE_IDS: `${workspaceOne},bad` })).toEqual({ state: "blocked", reason: "pilot_cohort_invalid" });
    expect(resolvePilotAiPolicy({ ...validEnv, OPENCODE_API_KEY: "" })).toEqual({ state: "blocked", reason: "pilot_provider_invalid" });
    expect(resolvePilotAiPolicy({ ...validEnv, LLM_BASE_URL: "https://example.test/v1" })).toEqual({ state: "blocked", reason: "pilot_provider_invalid" });
    expect(resolvePilotAiPolicy({ ...validEnv, LLM_MODEL: "another-model" })).toEqual({ state: "blocked", reason: "pilot_provider_invalid" });
  });

  it("requires an approved session UUID and a reservation cap between one and three", () => {
    expect(resolvePilotAiPolicy({ ...validEnv, STUDIO_PREVIEW_AI_SESSION_ID: "" }))
      .toEqual({ state: "blocked", reason: "pilot_session_invalid" });
    expect(resolvePilotAiPolicy({ ...validEnv, STUDIO_PREVIEW_AI_SESSION_ID: "not-a-session" }))
      .toEqual({ state: "blocked", reason: "pilot_session_invalid" });
    for (const cap of ["", "0", "4", "2.5", "two"]) {
      expect(resolvePilotAiPolicy({ ...validEnv, STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS: cap }))
        .toEqual({ state: "blocked", reason: "pilot_session_invalid" });
    }
    expect(resolvePilotAiPolicy({ ...validEnv, STUDIO_PREVIEW_AI_SESSION_ID: session.toUpperCase() }))
      .toMatchObject({ state: "active", sessionId: session });
    expect(resolvePilotAiPolicy({ ...validEnv, STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS: "1" }))
      .toMatchObject({ state: "active", sessionMaxReservations: 1 });
  });

  it("requires an explicit per-owner pilot allowance between one and the global cap", () => {
    const { STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS: _allowance, ...missing } = validEnv;
    expect(resolvePilotAiPolicy(missing)).toEqual({ state: "blocked", reason: "pilot_owner_allowance_invalid" });
    for (const allowance of ["", "0", "21", "2.5", "all"]) {
      expect(resolvePilotAiPolicy({ ...validEnv, STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS: allowance }))
        .toEqual({ state: "blocked", reason: "pilot_owner_allowance_invalid" });
    }
    expect(resolvePilotAiPolicy({ ...validEnv, STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS: "1" }))
      .toMatchObject({ state: "active", ownerMaxReservations: 1 });
    expect(resolvePilotAiPolicy({ ...validEnv, STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS: "20" }))
      .toMatchObject({ state: "active", ownerMaxReservations: 20 });
  });
});

describe("pilot AI owner-facing failure categories", () => {
  it.each([
    [{ httpStatus: 403, providerCode: "insufficient_quota", providerType: "quota_exceeded" }, "allowance_exhausted"],
    [{ httpStatus: 402 }, "allowance_exhausted"],
    [{ httpStatus: 429, providerCode: "usage_limit_reached" }, "allowance_exhausted"],
    [{ httpStatus: 429, providerCode: "rate_limit_exceeded" }, "rate_limited"],
    [{ httpStatus: 429 }, "rate_limited"],
    [{ httpStatus: 401, providerCode: "invalid_api_key" }, "configuration"],
    [{ httpStatus: 403 }, "configuration"],
    [{ httpStatus: 400, providerCode: "missing_session" }, "configuration"],
    [{ httpStatus: 404, providerCode: "model_not_found" }, "configuration"],
    [{ httpStatus: 500, providerType: "server_error" }, "provider_unavailable"],
    [{ httpStatus: 503 }, "provider_unavailable"],
    [{ httpStatus: 418 }, "provider_unavailable"],
  ] as const)("classifies %j as %s", (error, expected) => {
    expect(classifyPilotAiFailure(error)).toBe(expected);
  });
});

describe("pilot AI contract", () => {
  it("validates scopes and builds stable budget keys", () => {
    expect(validatePilotAiScope({ workspaceId: workspaceOne, actorId: actor, purpose: "studio_classify", providerSessionId: session })).toBe(true);
    expect(validatePilotAiScope({ workspaceId: "not-a-uuid", actorId: actor, purpose: "studio_classify", providerSessionId: session })).toBe(false);
    expect(validatePilotAiScope({ workspaceId: workspaceOne, actorId: actor, purpose: "other", providerSessionId: session })).toBe(false);
    expect(pilotAiBucketKey("clean-pilot")).toBe("studio-preview-ai:clean-pilot");
    const digest = pilotAiBudgetDigest("studio-preview-ai:clean-pilot");
    expect(pilotAiIdempotencyKey(digest, "reserved", 16)).toBe(`pilot-ai:v1:${digest}:slot:16:reserved`);
    expect(pilotAiIdempotencyKey(digest, "hold")).toBe(`pilot-ai:v1:${digest}:hold`);
  });

  it("rejects invalid token counts and unsafe provider references", () => {
    const base = { attemptId: session, state: "reported", inputTokens: 10, outputTokens: 4, providerRequestId: "req-1", reason: "ok" } as const;
    expect(isValidPilotAiObservation(base)).toBe(true);
    expect(isValidPilotAiObservation({ ...base, inputTokens: 1.5 })).toBe(false);
    expect(isValidPilotAiObservation({ ...base, outputTokens: -1 })).toBe(false);
    expect(isValidPilotAiObservation({ ...base, providerRequestId: "bad\nvalue" })).toBe(false);
  });

  it("validates optional HTTP provider diagnostics against a strict allowlist", () => {
    const unknown = {
      attemptId: session, state: "unknown", inputTokens: null, outputTokens: null,
      reason: "provider_http_error", providerError: { httpStatus: 403, providerCode: "insufficient_quota", providerType: "quota_exceeded" },
    } as const;
    expect(isValidPilotAiObservation(unknown)).toBe(true);
    expect(isValidPilotAiObservation({ ...unknown, providerError: { httpStatus: 99 } })).toBe(false);
    expect(isValidPilotAiObservation({ ...unknown, providerError: { httpStatus: "403" } })).toBe(false);
    expect(isValidPilotAiObservation({ ...unknown, providerError: { httpStatus: 403, providerCode: "bad code" } })).toBe(false);
    expect(isValidPilotAiObservation({ ...unknown, providerError: { httpStatus: 403, providerType: "line\nbreak" } })).toBe(false);
    expect(isValidPilotAiObservation({ ...unknown, providerError: { httpStatus: 403, message: "PRIVATE_PROVIDER_MESSAGE" } })).toBe(false);
    expect(isValidPilotAiObservation({ ...unknown, reason: "ok", providerError: { httpStatus: 403 } })).toBe(false);
  });
});
