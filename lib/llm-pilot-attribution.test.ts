import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
const bucketKey = "studio-preview-ai:attribution-test";
const digest = "b".repeat(64);
const chat = [{ role: "user" as const, content: "Private draft" }];
const scope = (purpose: "studio_classify" | "studio_answer" | "assistant_draft" = "studio_answer") => ({
  workspaceId, actorId, purpose, conversationId, providerSessionId: sessionId,
  ...(purpose === "assistant_draft" ? { runId } : {}),
});
let slot = 0;
const events: string[] = [];

function sse(chunks: string[], done = true): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (done) controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream", "x-request-id": "req-header" } });
}
function jsonBody(overrides: Record<string, unknown> = {}) {
  return Response.json({ id: "cmp-1", choices: [{ message: { content: "Draft" } }], usage: { prompt_tokens: 10, completion_tokens: 5 }, ...overrides });
}

beforeEach(() => {
  vi.resetModules();
  slot = 0;
  events.length = 0;
  ledger.reserve.mockReset().mockImplementation(async (input: { attemptId: string }) => {
    events.push("reserve");
    return { ok: true as const, reservation: { bucketKey, budgetDigest: digest, slot: ++slot, attemptId: input.attemptId } };
  });
  ledger.settle.mockReset().mockImplementation(async () => { events.push("settle"); return { ok: true }; });
  transport.mockReset().mockImplementation(async () => { events.push("fetch"); return jsonBody(); });
  vi.stubGlobal("fetch", transport);
  vi.stubEnv("OPENCODE_API_KEY", "fixture-credential");
  vi.stubEnv("LLM_BASE_URL", "https://opencode.ai/inference/go/v1");
  vi.stubEnv("LLM_MODEL", "deepseek-v4.1-flash");
  vi.stubEnv("AI_DRAFTS_PAUSED", "");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("VERCEL_GIT_COMMIT_REF", "codex/studio-reliability-pilot");
  vi.stubEnv("STUDIO_PREVIEW_AI_BUDGET_ID", "attribution-test");
  vi.stubEnv("STUDIO_PREVIEW_AI_SESSION_ID", approvedSessionId);
  vi.stubEnv("STUDIO_PREVIEW_AI_SESSION_MAX_RESERVATIONS", "3");
  vi.stubEnv("STUDIO_PREVIEW_AI_OWNER_MAX_RESERVATIONS", "6");
  vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", workspaceId);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("strict pilot transport accounting", () => {
  it("holds a response with missing identity and never sends a second request", async () => {
    const llm = await import("./llm");
    transport.mockResolvedValueOnce(jsonBody({ id: undefined }));
    expect(await llm.llmChatDetailed(chat, { pilotAi: scope("studio_classify") })).toMatchObject({
      ok: false, code: "ai_accounting_pending", retryable: false, usagePending: true,
    });
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({
      observation: expect.objectContaining({ state: "unknown", reason: "missing_provider_request_id" }),
    }));
    expect(transport).toHaveBeenCalledTimes(1);
    expect((transport.mock.calls[0][1] as RequestInit).headers).toMatchObject({ "x-opencode-session": sessionId });
  });

  it("holds incomplete token counts and does not expose text as an ok result", async () => {
    const llm = await import("./llm");
    transport.mockResolvedValueOnce(jsonBody({ usage: { prompt_tokens: 10 } }));
    const outcome = await llm.llmCompleteDetailed("Draft", { pilotAi: scope("assistant_draft") });
    expect(outcome).toMatchObject({ ok: false, code: "ai_accounting_pending" });
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({
      observation: expect.objectContaining({ state: "unknown", reason: "incomplete_usage" }),
    }));
  });

  it("records the action observation before the pilot settlement and reuses the action attempt id", async () => {
    const llm = await import("./llm");
    const attemptId = "66666666-6666-4666-8666-666666666666";
    const action = vi.fn(async () => { events.push("action"); });
    const outcome = await llm.llmChatDetailed(chat, {
      pilotAi: { ...scope("assistant_draft"), attemptId },
      onUsageObservation: action,
    });
    expect(outcome.ok).toBe(true);
    expect(ledger.reserve.mock.calls[0][0].attemptId).toBe(attemptId);
    expect(events).toEqual(["reserve", "fetch", "action", "settle"]);
  });

  it("settles a measured stream and preserves the request deadline", async () => {
    const llm = await import("./llm");
    const delta = vi.fn();
    transport.mockResolvedValueOnce(sse([
      `data: ${JSON.stringify({ id: "cmp-stream", choices: [{ delta: { content: "Hello" } }] })}\n\n`,
      `data: ${JSON.stringify({ id: "cmp-stream", choices: [], usage: { prompt_tokens: 12, completion_tokens: 4 } })}\n\n`,
    ]));
    const outcome = await llm.llmChatStreamDetailed(chat, { pilotAi: scope("studio_answer") }, delta);
    expect(outcome).toMatchObject({ ok: true, streamed: true, result: { text: "Hello", usage: { inputTokens: 12, outputTokens: 4 } } });
    expect(delta).toHaveBeenCalledWith("Hello");
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({
      observation: expect.objectContaining({ state: "reported", providerRequestId: "cmp-stream", inputTokens: 12, outputTokens: 4 }),
    }));
  });

  it("falls back only after a fully measured empty stream and gives the fallback a new reservation", async () => {
    const llm = await import("./llm");
    transport.mockResolvedValueOnce(sse([
      `data: ${JSON.stringify({ id: "cmp-empty", choices: [{ delta: {} }], usage: { prompt_tokens: 12, completion_tokens: 0 } })}\n\n`,
    ]));
    transport.mockResolvedValueOnce(jsonBody({ id: "cmp-fallback" }));
    const outcome = await llm.llmChatStreamDetailed(chat, { pilotAi: scope("studio_answer") }, vi.fn());
    expect(outcome).toMatchObject({ ok: true, streamed: false });
    expect(ledger.reserve).toHaveBeenCalledTimes(2);
    expect(ledger.settle).toHaveBeenCalledTimes(2);
  });

  it("does not fall back on a network failure or missing stream terminator", async () => {
    const llm = await import("./llm");
    transport.mockResolvedValueOnce(sse([
      `data: ${JSON.stringify({ id: "cmp-cut", choices: [{ delta: { content: "Partial" } }], usage: { prompt_tokens: 12, completion_tokens: 4 } })}\n\n`,
    ], false));
    const outcome = await llm.llmChatStreamDetailed(chat, { pilotAi: scope("studio_answer") }, vi.fn());
    expect(outcome).toMatchObject({ ok: false, code: "ai_accounting_pending", usagePending: true, text: "Partial", streamed: true });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({
      observation: expect.objectContaining({ state: "unknown", reason: "stream_interrupted" }),
    }));
  });
});
