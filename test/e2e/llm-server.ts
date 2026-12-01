import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { closeLocalServer, listen } from "./safety";

export type LlmMode = "success" | "missing" | "invalid" | "unavailable";
export type LlmFixtureOutput = (messages: unknown) => Record<string, unknown> | undefined;

async function readText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString();
}

export async function startLlmServer(outputForMessages?: LlmFixtureOutput) {
  let mode: LlmMode = "success";
  let customOutput: Record<string, unknown> | null = null;
  /** Strings are raw assistant text. Objects are serialized for the classifier or drafting agent. */
  let scripted: Array<string | Record<string, unknown>> | null = null;
  const requests: unknown[] = [];
  let held = false;
  let stopping: Promise<void> | undefined;
  const waiting = new Set<() => void>();

  function waitForRelease(res: ServerResponse): Promise<void> {
    return new Promise(resolve => {
      const done = () => {
        waiting.delete(done);
        res.off("close", done);
        resolve();
      };
      waiting.add(done);
      res.once("close", done);
    });
  }

  function releaseHeld() {
    held = false;
    for (const done of waiting) done();
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.url === "/requests" && req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(requests));
      return;
    }
    if (req.url === "/hold" && req.method === "POST") { held = true; res.end("ok"); return; }
    if (req.url === "/release" && req.method === "POST") {
      releaseHeld();
      res.end("ok");
      return;
    }
    if (req.url === "/output" && req.method === "POST") {
      const value: unknown = JSON.parse(await readText(req));
      if (value !== null && (typeof value !== "object" || Array.isArray(value))) { res.writeHead(400).end(); return; }
      customOutput = value as Record<string, unknown> | null;
      scripted = null;
      res.end("ok");
      return;
    }
    if (req.url === "/outputs" && req.method === "POST") {
      const value: unknown = JSON.parse(await readText(req));
      if (!Array.isArray(value) || !value.length || value.some(entry =>
        typeof entry !== "string" && (entry === null || typeof entry !== "object" || Array.isArray(entry))
      )) { res.writeHead(400).end(); return; }
      scripted = value as Array<string | Record<string, unknown>>;
      customOutput = null;
      res.end("ok");
      return;
    }
    if (req.url === "/mode" && req.method === "POST") {
      const requested = await readText(req) as LlmMode;
      if (!["success", "missing", "invalid", "unavailable"].includes(requested)) { res.writeHead(400).end(); return; }
      mode = requested;
      res.end("ok");
      return;
    }
    if (req.url !== "/v1/chat/completions" || req.method !== "POST") { res.writeHead(404).end(); return; }
    const requestBody = JSON.parse(await readText(req)) as { stream?: unknown; messages?: unknown };
    requests.push(requestBody);
    if (res.destroyed || stopping) return;
    if (held) await waitForRelease(res);
    if (res.destroyed || stopping) return;
    if (mode === "unavailable") { res.writeHead(503).end(); return; }
    const defaultOutput = { title: "Fixture review reply", body: "Thank you for your review. We appreciate your feedback.", acceptance_criteria: [], warnings: [], facts_used: [], facts_needed: mode === "missing" ? ["capacity"] : [] };
    const queued = scripted && scripted.length ? scripted.shift() : undefined;
    const chosen = mode === "invalid" ? "invalid-json" : queued ?? customOutput ?? outputForMessages?.(requestBody.messages) ?? defaultOutput;
    const content = typeof chosen === "string" ? chosen : JSON.stringify(chosen);
    if (requestBody.stream === true && mode !== "invalid") {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
      // A few frames so the reader has to join a fragmented SSE stream, then a
      // final usage frame and [DONE], like an OpenAI-compatible gateway.
      const frames = content.match(/[\s\S]{1,80}/g) ?? [content];
      for (const frame of frames) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: frame } }] })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {} }], usage: { prompt_tokens: 10, completion_tokens: frames.length } })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
  }
  const server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (res.destroyed || stopping) return;
      if (res.headersSent) res.destroy();
      else res.writeHead(400).end();
    });
  });
  const url = await listen(server);
  return {
    url,
    stop() {
      if (stopping) return stopping;
      stopping = closeLocalServer(server);
      releaseHeld();
      return stopping;
    },
  };
}
