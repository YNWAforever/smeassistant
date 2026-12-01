import { once } from "node:events";
import { request } from "node:http";
import { expect, it, vi } from "vitest";
import { startLlmServer } from "./llm-server";

const post = (origin: string, path: string, body?: string) => fetch(`${origin}${path}`, {
  method: "POST", body, signal: AbortSignal.timeout(5_000),
});

async function waitForCompletionRequest(origin: string) {
  await expect.poll(async () => {
    const response = await fetch(`${origin}/requests`, { signal: AbortSignal.timeout(3_000) });
    return (await response.json() as unknown[]).length;
  }, { timeout: 4_000 }).toBe(1);
}

it("stops with a draft response held and never asks the fixture to generate it", async () => {
  const generate = vi.fn(() => ({ body: "Practice reply" }));
  const llm = await startLlmServer(generate);
  try {
    expect(await (await post(llm.url, "/hold")).text()).toBe("ok");
    const completion = post(llm.url, "/v1/chat/completions", '{"messages":[]}');
    const settled = completion.catch((error: unknown) => error);
    await waitForCompletionRequest(llm.url);
    expect(generate).not.toHaveBeenCalled();
    const stopping = llm.stop();
    expect(llm.stop()).toBe(stopping);
    await stopping;
    expect(await settled).toMatchObject({ message: "fetch failed" });
    expect(generate).not.toHaveBeenCalled();
    await expect(fetch(llm.url)).rejects.toThrow("fetch failed");
  } finally {
    await llm.stop();
  }
}, 10_000);

it("releases a held stream normally and still serves the next scripted draft", async () => {
  const llm = await startLlmServer();
  try {
    expect(await (await post(llm.url, "/outputs", '["第一個回覆",{"body":"第二個回覆"}]')).text()).toBe("ok");
    expect(await (await post(llm.url, "/hold")).text()).toBe("ok");
    const stream = post(llm.url, "/v1/chat/completions", '{"stream":true}');
    void stream.catch(() => undefined);
    await waitForCompletionRequest(llm.url);
    expect(await (await post(llm.url, "/release")).text()).toBe("ok");
    const response = await stream;
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(await response.text()).toMatch(/第一個回覆[\s\S]*data: \[DONE\]/);
    const next = await post(llm.url, "/v1/chat/completions", "{}");
    expect(await next.json()).toMatchObject({ choices: [{ message: { content: '{"body":"第二個回覆"}' } }] });
  } finally {
    await llm.stop();
  }
}, 10_000);

it("disconnects an incomplete JSON request without an unhandled rejection", async () => {
  const llm = await startLlmServer();
  const partial = request(`${llm.url}/v1/chat/completions`, {
    method: "POST", headers: { "content-length": "16", expect: "100-continue" },
  });
  const deadline = AbortSignal.timeout(5_000);
  const disconnected = once(partial, "close", { signal: deadline }).catch(error => {
    if (error.code !== "ECONNRESET") throw error;
  });
  void disconnected.catch(() => undefined);
  try {
    const accepted = once(partial, "continue", { signal: deadline });
    partial.flushHeaders();
    await accepted;
    partial.write('{"messages":');
    const stopping = llm.stop();
    await disconnected;
    await stopping;
    expect(partial.writableEnded).toBe(false);
    await expect.poll(() => partial.closed).toBe(true);
  } finally {
    partial.destroy();
    await llm.stop();
  }
}, 10_000);
