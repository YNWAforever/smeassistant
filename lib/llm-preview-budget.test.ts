import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createExecutionBudget } from "./jobs/execution-budget";

const ledger = vi.hoisted(() => ({ reserve: vi.fn(), settle: vi.fn() }));
vi.mock("@/lib/repositories/pilot-ai-ledger", () => ({
  pilotAiLedger: () => ({ reserve: ledger.reserve, settle: ledger.settle }),
}));

const transport = vi.fn();
const workspaceId = "11111111-1111-4111-8111-111111111111";
const actorId = "22222222-2222-4222-8222-222222222222";
const conversationId = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const sessionId = "55555555-5555-4555-8555-555555555555";
const approvedSessionId = "66666666-6666-4666-8666-666666666666";
const bucketKey = "studio-preview-ai:test-owner-pilot";
const digest = "a".repeat(64);
const chat = [{ role: "user" as const, content: "Private draft" }];
const scope = (purpose: "studio_classify" | "assistant_draft" | "studio_answer" | "campaign_generate") => ({
  workspaceId, actorId, purpose, conversationId, providerSessionId: sessionId,
  ...(purpose === "assistant_draft" || purpose === "campaign_generate" ? { runId } : {}),
});

let slot = 5;

beforeEach(() => {
  vi.resetModules();
  slot = 5;
  ledger.reserve.mockReset().mockImplementation(async (input: { attemptId: string }) => ({
    ok: true as const, reservation: { bucketKey, budgetDigest: digest, slot: ++slot, attemptId: input.attemptId },
  }));
  ledger.settle.mockReset().mockResolvedValue({ ok: true });
  transport.mockReset().mockImplementation(async () => Response.json({
    id: "cmp-1",
    choices: [{ message: { content: "Draft" } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  }));
  vi.stubGlobal("fetch", transport);
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_KEY_SLOT", undefined);
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_STANDBY_API_KEY", undefined);
  vi.stubEnv("OPENCODE_API_KEY", "fixture-credential");
  vi.stubEnv("LLM_BASE_URL", "https://opencode.ai/inference/go/v1");
  vi.stubEnv("LLM_MODEL", "deepseek-v4.1-flash");
  vi.stubEnv("AI_DRAFTS_PAUSED", "");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("VERCEL_GIT_COMMIT_REF", "codex/studio-reliability-pilot");
  vi.stubEnv("STUDIO_PREVIEW_AI_BUDGET_ID", "test-owner-pilot");
  vi.stubEnv("STUDIO_PREVIEW_AI_SESSION_ID", approvedSessionId);
  vi.stubEnv("STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS", "3");
  vi.stubEnv("STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS", "6");
  vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", workspaceId);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("blocks all three transports before dispatch on reservation uncertainty", async () => {
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_KEY_SLOT", "standby");
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_STANDBY_API_KEY", "standby-fixture");
  const llm = await import("./llm");
  ledger.reserve.mockResolvedValueOnce({ ok: false, code: "ai_accounting_pending" });
  ledger.reserve.mockResolvedValueOnce({ ok: false, code: "ai_accounting_pending" });
  ledger.reserve.mockResolvedValueOnce({ ok: false, code: "ai_accounting_pending" });
  expect(await llm.llmCompleteDetailed("Private draft", { pilotAi: scope("assistant_draft") })).toMatchObject({ ok: false, code: "ai_accounting_pending", retryable: false });
  expect(await llm.llmChatDetailed(chat, { pilotAi: scope("studio_classify") })).toMatchObject({ ok: false, code: "ai_accounting_pending", retryable: false });
  expect(await llm.llmChatStreamDetailed(chat, { pilotAi: scope("studio_answer") }, vi.fn())).toMatchObject({ ok: false, code: "ai_accounting_pending", retryable: false });
  expect(ledger.reserve).toHaveBeenCalledTimes(3);
  expect(transport).not.toHaveBeenCalled();
});

it("uses the selected standby on the pinned endpoint with a reservation", async () => {
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_KEY_SLOT", "standby");
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_STANDBY_API_KEY", " standby-fixture ");
  vi.stubEnv("OPENCODE_API_KEY", "");
  vi.stubEnv("LLM_BASE_URL", "");
  vi.stubEnv("OPENROUTER_KEY", "other-provider-fixture");
  const llm = await import("./llm");

  expect((await llm.llmChatDetailed(chat, { pilotAi: scope("studio_classify") })).ok).toBe(true);
  expect(transport).toHaveBeenCalledExactlyOnceWith(
    "https://opencode.ai/inference/go/v1/chat/completions",
    expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer standby-fixture" }) }),
  );
  expect(ledger.reserve).toHaveBeenCalledOnce();
  expect(ledger.reserve.mock.invocationCallOrder[0]).toBeLessThan(transport.mock.invocationCallOrder[0]);
  expect(ledger.settle).toHaveBeenCalledOnce();
  expect(JSON.stringify(ledger.reserve.mock.calls)).not.toContain("standby-fixture");
});

it("blocks a selected standby with no secret before reserving", async () => {
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_KEY_SLOT", "standby");
  const llm = await import("./llm");

  expect(await llm.llmChatDetailed(chat, { pilotAi: scope("studio_classify") }))
    .toMatchObject({ ok: false, retryable: false });
  expect(ledger.reserve).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it("honors AI pause when the standby is ready", async () => {
  vi.stubEnv("AI_DRAFTS_PAUSED", "true");
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_KEY_SLOT", "standby");
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_STANDBY_API_KEY", "standby-fixture");
  const llm = await import("./llm");

  expect(await llm.llmChatDetailed(chat, { pilotAi: scope("studio_classify") }))
    .toMatchObject({ ok: false, code: "ai_paused", retryable: false });
  expect(ledger.reserve).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it("refuses all three transports before dispatch when the approved session cap is exhausted", async () => {
  const llm = await import("./llm");
  ledger.reserve.mockResolvedValue({ ok: false, code: "ai_budget_reached" });
  expect(await llm.llmCompleteDetailed("Private draft", { pilotAi: scope("assistant_draft") }))
    .toMatchObject({ ok: false, code: "ai_budget_reached", retryable: false });
  expect(await llm.llmChatDetailed(chat, { pilotAi: scope("studio_classify") }))
    .toMatchObject({ ok: false, code: "ai_budget_reached", retryable: false });
  expect(await llm.llmChatStreamDetailed(chat, { pilotAi: scope("studio_answer") }, vi.fn()))
    .toMatchObject({ ok: false, code: "ai_budget_reached", retryable: false });
  expect(ledger.reserve).toHaveBeenCalledTimes(3);
  expect(transport).not.toHaveBeenCalled();
});

it("reserves before a task draft, never stores content and refuses another slot", async () => {
  const llm = await import("./llm");
  expect((await llm.llmCompleteDetailed("Private draft", { maxTokens: 6000, pilotAi: scope("assistant_draft") })).ok).toBe(true);
  ledger.reserve.mockResolvedValueOnce({ ok: false, code: "ai_budget_reached" });
  expect(await llm.llmCompleteDetailed("Private draft", { maxTokens: 6000, pilotAi: scope("assistant_draft") })).toMatchObject({ code: "ai_budget_reached" });
  expect(transport).toHaveBeenCalledTimes(1);
  expect(ledger.reserve.mock.invocationCallOrder[0]).toBeLessThan(transport.mock.invocationCallOrder[0]);
  expect(ledger.reserve.mock.calls[0][0].policy).toMatchObject({
    sessionId: approvedSessionId,
    sessionMaxReservations: 3,
  });
  expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({
    reservation: expect.objectContaining({ slot: 6 }),
    observation: expect.objectContaining({ state: "reported", providerRequestId: "cmp-1", inputTokens: 10, outputTokens: 5 }),
  }));
  expect(JSON.stringify(ledger.reserve.mock.calls)).not.toContain("Private draft");
});

it("refuses a measured empty-stream fallback when the approved session has no reservation left", async () => {
  const llm = await import("./llm");
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({
        id: "cmp-empty",
        choices: [{ delta: {} }],
        usage: { prompt_tokens: 12, completion_tokens: 0 },
      })}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  transport.mockResolvedValueOnce(new Response(stream, {
    status: 200, headers: { "content-type": "text/event-stream" },
  }));
  ledger.reserve
    .mockResolvedValueOnce({
      ok: true as const,
      reservation: { bucketKey, budgetDigest: digest, slot: 6, attemptId: "66666666-6666-4666-8666-666666666666" },
    })
    .mockResolvedValueOnce({ ok: false as const, code: "ai_budget_reached" as const });
  const outcome = await llm.llmChatStreamDetailed(chat, { pilotAi: scope("studio_answer") }, vi.fn());
  expect(outcome).toMatchObject({ ok: false, code: "ai_budget_reached", retryable: false, streamed: false });
  expect(ledger.reserve).toHaveBeenCalledTimes(2);
  expect(ledger.settle).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(1);
});

it.each(["direct", "budgeted", "stream"] as const)("persists only allowlisted HTTP provider diagnostics on the %s pilot path", async mode => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_STANDBY_API_KEY", "standby-fixture");
  const sentinel = "PRIVATE_PROVIDER_MESSAGE_DO_NOT_PERSIST";
  transport.mockResolvedValueOnce(Response.json({
    error: { code: "insufficient_quota", type: "quota_exceeded", message: sentinel },
  }, { status: 403, headers: { "x-request-id": "req-denied-403" } }));
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const budget = mode === "direct" ? undefined : createExecutionBudget({ durationMs: 5000 });
  const llm = await import("./llm");
  try {
    const purpose = mode === "stream" ? "studio_answer" as const : "studio_classify" as const;
    const options = { pilotAi: scope(purpose), ...(budget ? { executionBudget: budget } : {}) };
    const outcome = mode === "stream"
      ? await llm.llmChatStreamDetailed(chat, options, vi.fn())
      : await llm.llmChatDetailed(chat, options);
    expect(outcome).toMatchObject({
      ok: false, code: "ai_accounting_pending", retryable: false, providerFailure: "allowance_exhausted",
    });
    expect(transport).toHaveBeenCalledOnce();
    expect(transport.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${process.env.OPENCODE_API_KEY}`);
    expect(ledger.settle).toHaveBeenCalledOnce();
    expect(ledger.settle).toHaveBeenCalledWith({
      reservation: expect.objectContaining({ slot: 6 }),
      observation: {
        attemptId: expect.any(String),
        state: "unknown",
        inputTokens: null,
        outputTokens: null,
        providerRequestId: "req-denied-403",
        reason: "provider_http_error",
        providerError: { httpStatus: 403, providerCode: "insufficient_quota", providerType: "quota_exceeded" },
      },
    });
    expect(JSON.stringify(ledger.settle.mock.calls)).not.toContain(sentinel);
    expect(logged).toHaveBeenCalledWith("[llm] API error", {
      status: 403,
      model: "deepseek-v4.1-flash",
      provider: "opencode.ai",
      providerCode: "insufficient_quota",
      providerType: "quota_exceeded",
    });
    expect(JSON.stringify(logged.mock.calls)).not.toContain(sentinel);
  } finally {
    budget?.dispose();
  }
});

it("drops unsafe provider detail while retaining the safe HTTP failure status", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const sentinel = "PRIVATE_UNTRUSTED_DETAIL";
  transport.mockResolvedValueOnce(Response.json({
    error: { code: "bad code with spaces", type: `line\n${sentinel}`, message: sentinel },
  }, { status: 429 }));
  vi.spyOn(console, "error").mockImplementation(() => {});
  const llm = await import("./llm");
  const outcome = await llm.llmChatDetailed(chat, { pilotAi: scope("studio_classify") });
  expect(outcome).toMatchObject({ ok: false, code: "ai_accounting_pending", providerFailure: "rate_limited" });
  const observation = ledger.settle.mock.calls[0][0].observation;
  expect(observation.providerError).toEqual({ httpStatus: 429 });
  expect(observation).not.toHaveProperty("providerRequestId");
  expect(JSON.stringify(ledger.settle.mock.calls)).not.toContain(sentinel);
});

it.each([
  ["LLM_MODEL", "another-model"], ["LLM_BASE_URL", "https://example.test/v1"],
  ["OPENCODE_API_KEY", ""], ["STUDIO_PREVIEW_AI_BUDGET_ID", ""],
  ["STUDIO_PREVIEW_OPENCODE_KEY_SLOT", "unsupported"],
  ["STUDIO_PREVIEW_AI_SESSION_ID", ""], ["STUDIO_PREVIEW_AI_SESSION_ID", "not-a-session"],
  ["STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS", "0"],
  ["STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS", "4"],
])("refuses invalid %s without reserving or sending a request", async (key, value) => {
  vi.stubEnv("LLM_API_KEY", "other-key");
  vi.stubEnv(key, value);
  const llm = await import("./llm");
  expect(await llm.llmCompleteDetailed("Draft", { pilotAi: scope("assistant_draft") })).toMatchObject({ ok: false, code: "ai_paused" });
  expect(ledger.reserve).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it("refuses missing scopes and oversized pilot requests before reserving", async () => {
  const llm = await import("./llm");
  expect(await llm.llmCompleteDetailed("Draft")).toMatchObject({ ok: false, code: "ai_paused" });
  expect(await llm.llmCompleteDetailed("x".repeat(50_000), { pilotAi: scope("assistant_draft") })).toMatchObject({ ok: false, code: "ai_paused" });
  expect(await llm.llmCompleteDetailed("Draft", { maxTokens: 6001, pilotAi: scope("assistant_draft") })).toMatchObject({ ok: false, code: "ai_paused" });
  expect(await llm.llmChatDetailed(Array(129).fill(chat[0]), { pilotAi: scope("studio_classify") })).toMatchObject({ ok: false, code: "ai_paused" });
  expect(ledger.reserve).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it.each(["production", "development", "preview"])("leaves ordinary %s deployments alone", async environment => {
  vi.stubEnv("VERCEL_ENV", environment);
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_KEY_SLOT", "standby");
  vi.stubEnv("STUDIO_PREVIEW_OPENCODE_STANDBY_API_KEY", "standby-fixture");
  if (environment === "preview") {
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", undefined);
    vi.stubEnv("STUDIO_PREVIEW_AI_BUDGET_ID", undefined);
  }
  const llm = await import("./llm");
  expect((await llm.llmCompleteDetailed("Draft")).ok).toBe(true);
  expect(transport.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${process.env.OPENCODE_API_KEY}`);
  expect(transport).toHaveBeenCalledOnce();
  expect(ledger.reserve).not.toHaveBeenCalled();
});
