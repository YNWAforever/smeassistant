import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
  vi.stubEnv("OPENCODE_API_KEY", "fixture-credential");
  vi.stubEnv("LLM_BASE_URL", "https://opencode.ai/inference/go/v1");
  vi.stubEnv("LLM_MODEL", "deepseek-v4.1-flash");
  vi.stubEnv("AI_DRAFTS_PAUSED", "");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("VERCEL_GIT_COMMIT_REF", "codex/studio-reliability-pilot");
  vi.stubEnv("STUDIO_PREVIEW_AI_BUDGET_ID", "test-owner-pilot");
  vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", workspaceId);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("blocks all three transports before dispatch on reservation uncertainty", async () => {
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

it("reserves before a task draft, never stores content and refuses another slot", async () => {
  const llm = await import("./llm");
  expect((await llm.llmCompleteDetailed("Private draft", { maxTokens: 6000, pilotAi: scope("assistant_draft") })).ok).toBe(true);
  ledger.reserve.mockResolvedValueOnce({ ok: false, code: "ai_budget_reached" });
  expect(await llm.llmCompleteDetailed("Private draft", { maxTokens: 6000, pilotAi: scope("assistant_draft") })).toMatchObject({ code: "ai_budget_reached" });
  expect(transport).toHaveBeenCalledTimes(1);
  expect(ledger.reserve.mock.invocationCallOrder[0]).toBeLessThan(transport.mock.invocationCallOrder[0]);
  expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({
    reservation: expect.objectContaining({ slot: 6 }),
    observation: expect.objectContaining({ state: "reported", providerRequestId: "cmp-1", inputTokens: 10, outputTokens: 5 }),
  }));
  expect(JSON.stringify(ledger.reserve.mock.calls)).not.toContain("Private draft");
});

it.each([
  ["LLM_MODEL", "another-model"], ["LLM_BASE_URL", "https://example.test/v1"],
  ["OPENCODE_API_KEY", ""], ["STUDIO_PREVIEW_AI_BUDGET_ID", ""],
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
  if (environment === "preview") {
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", undefined);
    vi.stubEnv("STUDIO_PREVIEW_AI_BUDGET_ID", undefined);
  }
  const llm = await import("./llm");
  expect((await llm.llmCompleteDetailed("Draft")).ok).toBe(true);
  expect(transport).toHaveBeenCalledOnce();
  expect(ledger.reserve).not.toHaveBeenCalled();
});
