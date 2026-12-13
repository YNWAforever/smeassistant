import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getPool: () => ({ query }) }));
const transport = vi.fn();
const chat = [{ role: "user" as const, content: "Private draft" }];

beforeEach(() => {
  vi.resetModules();
  query.mockReset().mockResolvedValue({ rows: [] });
  transport.mockReset().mockImplementation(async () => Response.json({
    choices: [{ message: { content: "Draft" } }], usage: { prompt_tokens: 10, completion_tokens: 5 },
  }));
  vi.stubGlobal("fetch", transport);
  vi.stubEnv("OPENCODE_API_KEY", "test-only");
  vi.stubEnv("LLM_BASE_URL", "https://opencode.ai/inference/go/v1");
  vi.stubEnv("LLM_MODEL", "deepseek-v4.1-flash");
  vi.stubEnv("AI_DRAFTS_PAUSED", "");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("STUDIO_PREVIEW_AI_BUDGET_ID", "test-owner-pilot");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("blocks all three transports before dispatch on exhaustion or a reservation failure", async () => {
  const llm = await import("./llm");
  query.mockRejectedValueOnce(new Error("fixture database unavailable"));
  const paused = { ok: false, retryable: false, code: "ai_paused" };
  expect(await llm.llmCompleteDetailed("Private draft")).toMatchObject(paused);
  expect(await llm.llmChatDetailed(chat)).toMatchObject(paused);
  expect(await llm.llmChatStreamDetailed(chat, {}, vi.fn())).toMatchObject(paused);
  expect(query).toHaveBeenCalledTimes(3);
  expect(transport).not.toHaveBeenCalled();
});

it("reserves before a task draft, never stores content, and requires another slot on retry", async () => {
  const llm = await import("./llm");
  query.mockResolvedValueOnce({ rows: [{ request_count: 1 }] });
  expect((await llm.llmCompleteDetailed("Private draft", { maxTokens: 6000 })).ok).toBe(true);
  expect(await llm.llmCompleteDetailed("Private draft", { maxTokens: 6000 })).toMatchObject({ code: "ai_paused" });
  expect(transport).toHaveBeenCalledTimes(1);
  expect(query.mock.invocationCallOrder[0]).toBeLessThan(transport.mock.invocationCallOrder[0]);
  expect(query.mock.calls[1][1]).toEqual(query.mock.calls[0][1]);
  expect(JSON.stringify(query.mock.calls)).not.toContain("Private draft");
});

it.each([
  ["LLM_MODEL", "another-model"], ["LLM_BASE_URL", "https://example.test/v1"],
  ["OPENCODE_API_KEY", ""], ["STUDIO_PREVIEW_AI_BUDGET_ID", ""],
])("refuses invalid %s without sending a request", async (key, value) => {
  vi.stubEnv("LLM_API_KEY", "other-key");
  vi.stubEnv(key, value);
  const llm = await import("./llm");
  expect((await llm.llmCompleteDetailed("Draft")).ok).toBe(false);
  expect(transport).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});

it("bounds input bytes, message count and requested output before reserving", async () => {
  const llm = await import("./llm");
  await llm.llmCompleteDetailed("文".repeat(20_000));
  await llm.llmCompleteDetailed("Draft", { maxTokens: 6001 });
  await llm.llmChatDetailed(Array(129).fill(chat[0]));
  expect(query).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it.each(["production", "development", "preview"])("leaves ordinary %s deployments alone", async environment => {
  vi.stubEnv("VERCEL_ENV", environment);
  if (environment === "preview") vi.stubEnv("STUDIO_PREVIEW_AI_BUDGET_ID", undefined);
  const llm = await import("./llm");
  expect((await llm.llmCompleteDetailed("Draft")).ok).toBe(true);
  expect(transport).toHaveBeenCalledOnce();
  expect(query).not.toHaveBeenCalled();
});
