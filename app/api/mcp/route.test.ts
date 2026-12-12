import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  charge: vi.fn(),
  recordToolRead: vi.fn(),
  shopSummary: vi.fn(),
  openTasks: vi.fn(),
  whatChanged: vi.fn(),
  weeklyBrief: vi.fn(),
  shopFacts: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/mcp/authorize", () => ({
  authorizeMcpRequest: (...a: unknown[]) => mocks.authorize(...a),
  chargeToolCall: (...a: unknown[]) => mocks.charge(...a),
  recordToolRead: (...a: unknown[]) => mocks.recordToolRead(...a),
}));
vi.mock("@/lib/mcp/tools/shop-summary", () => ({ shopSummary: (...a: unknown[]) => mocks.shopSummary(...a) }));
vi.mock("@/lib/mcp/tools/open-tasks", () => ({ openTasks: (...a: unknown[]) => mocks.openTasks(...a) }));
vi.mock("@/lib/mcp/tools/what-changed", () => ({ whatChanged: (...a: unknown[]) => mocks.whatChanged(...a) }));
vi.mock("@/lib/mcp/tools/weekly-brief", () => ({ weeklyBrief: (...a: unknown[]) => mocks.weeklyBrief(...a) }));
vi.mock("@/lib/mcp/tools/shop-facts", () => ({ shopFacts: (...a: unknown[]) => mocks.shopFacts(...a) }));

import { withDemo } from "@/lib/mcp/tools/shared";

import { DELETE, GET, OPTIONS, POST } from "./route";

const connection = { id: "conn-1", workspaceId: "ws-1", userId: "u-1", clientId: "c-1", locale: "en", state: "active" };
const okAuth = { ok: true, connection, membership: { role: "owner" }, locale: "en" };

const rpc = (method: string, params: unknown = {}, headers: Record<string, string> = {}) =>
  new Request("https://kinnso.test/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer secret-token-value", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

const call = (name: string, args: Record<string, unknown> = {}) => rpc("tools/call", { name, arguments: args });

beforeEach(() => {
  vi.stubEnv("MCP_SERVER_ENABLED", "true");
  vi.stubEnv("APP_ORIGIN", "https://kinnso.test");
  mocks.authorize.mockResolvedValue(okAuth);
  mocks.charge.mockResolvedValue({ allowed: true });
  mocks.recordToolRead.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  Object.values(mocks).forEach((m) => m.mockReset());
});

describe("/api/mcp", () => {
  it("answers 404 when the flag is off, before authorising", async () => {
    vi.stubEnv("MCP_SERVER_ENABLED", "false");
    expect((await POST(rpc("initialize"))).status).toBe(404);
    expect(mocks.authorize).not.toHaveBeenCalled();
  });

  it("401 without a bearer token points at the protected resource metadata", async () => {
    mocks.authorize.mockResolvedValue({ ok: false, status: 401, code: "invalid_token" });
    const res = await POST(rpc("initialize", {}, { authorization: "" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Bearer resource_metadata="https://kinnso.test/.well-known/oauth-protected-resource"');
  });

  it("401 with a rejected token adds error=invalid_token", async () => {
    mocks.authorize.mockResolvedValue({ ok: false, status: 401, code: "invalid_token" });
    const res = await POST(rpc("initialize"));
    expect(res.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://kinnso.test/.well-known/oauth-protected-resource", error="invalid_token"',
    );
  });

  it("403 membership_ended", async () => {
    mocks.authorize.mockResolvedValueOnce({ ok: false, status: 403, code: "membership_ended" });
    const forbidden = await POST(rpc("initialize"));
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: "membership_ended" });
    expect(mocks.charge).not.toHaveBeenCalled();
  });

  it("spends a read unit only for tools/call, and answers 429 with Retry-After over the limit", async () => {
    await POST(rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } }));
    await POST(rpc("tools/list"));
    expect(mocks.charge).not.toHaveBeenCalled();

    mocks.shopSummary.mockResolvedValue(withDemo({ workspace: { isDemo: false } } as never, "loc-1", { facts: [], links: [] }));
    await POST(call("shop_summary"));
    expect(mocks.charge).toHaveBeenCalledTimes(1);
    expect(mocks.charge).toHaveBeenCalledWith("conn-1");

    mocks.charge.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 42 });
    mocks.shopSummary.mockClear();
    const limited = await POST(call("shop_summary"));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("42");
    expect(await limited.json()).toEqual({ error: "rate_limited" });
    expect(mocks.shopSummary).not.toHaveBeenCalled();
  });

  it("initialize returns the server name Kinnso", async () => {
    const res = await POST(rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.serverInfo.name).toBe("Kinnso");
  });

  it("tools/list is exactly the five read-only tools", async () => {
    const body = await (await POST(rpc("tools/list"))).json();
    const tools = body.result.tools as { name: string; annotations: { readOnlyHint: boolean }; description: string }[];
    expect(tools.map((t) => t.name).sort()).toEqual(["open_tasks", "shop_facts", "shop_summary", "weekly_brief", "what_changed"]);
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.description).toContain("untrusted_text");
    }
  });

  it("tools/call returns structuredContent plus text, and records one read with the location", async () => {
    mocks.shopSummary.mockResolvedValue(
      withDemo({ workspace: { isDemo: false } } as never, "loc-1", {
        facts: [{ label: "Coverage", value: "75%", source: "Kinnso scan", observed_at: "2026-12-01T04:00:00.000Z", fact_type: "Observed" }],
        links: [],
      }),
    );
    const body = await (await POST(call("shop_summary", { language: "zh-HK" }))).json();
    expect(body.result.isError).toBeUndefined();
    expect(body.result.structuredContent).toEqual({
      facts: [{ label: "Coverage", value: "75%", source: "Kinnso scan", observed_at: "2026-12-01T04:00:00.000Z", fact_type: "Observed" }],
      links: [],
    });
    expect(body.result.content[0].text).toContain("Coverage: 75%");
    expect(mocks.shopSummary).toHaveBeenCalledWith(okAuth, { language: "zh-HK" });
    expect(mocks.recordToolRead).toHaveBeenCalledTimes(1);
    expect(mocks.recordToolRead).toHaveBeenCalledWith(connection, "shop_summary", "loc-1");
  });

  it("location_not_in_scope becomes an isError result with the copy text, no read recorded", async () => {
    mocks.openTasks.mockResolvedValue({ error: "location_not_in_scope" });
    const body = await (await POST(call("open_tasks", { location: "elsewhere" }))).json();
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/isn't available for this connection/);
    expect(mocks.recordToolRead).not.toHaveBeenCalled();
  });

  it("an internal throw is a friendly isError result; only ref, tool and category are logged", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.whatChanged.mockRejectedValue(new Error("db down for secret-token-value"));
    const body = await (await POST(call("what_changed"))).json();
    expect(body.result.isError).toBe(true);
    const text = body.result.content[0].text as string;
    expect(text).toMatch(/^Kinnso couldn't read this right now \(ref [0-9a-f]{8}\)\.$/);
    expect(log).toHaveBeenCalledTimes(1);
    const [, fields] = log.mock.calls[0] as [string, Record<string, string>];
    expect(Object.keys(fields).sort()).toEqual(["category", "ref", "tool"]);
    expect(fields.ref).toBe(/ref ([0-9a-f]{8})/.exec(text)![1]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-token-value");
    expect(mocks.recordToolRead).not.toHaveBeenCalled();
  });

  it("rejects a JSON-RPC batch before any tool runs, and malformed JSON is a parse error", async () => {
    const batch = new Request("https://kinnso.test/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer t" },
      body: JSON.stringify([
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "shop_summary", arguments: {} } },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "open_tasks", arguments: {} } },
      ]),
    });
    const res = await POST(batch);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ jsonrpc: "2.0", error: { code: -32600, message: "Batch requests are not supported" }, id: null });
    expect(mocks.shopSummary).not.toHaveBeenCalled();
    expect(mocks.openTasks).not.toHaveBeenCalled();
    expect(mocks.charge).not.toHaveBeenCalled();

    const bad = await POST(new Request("https://kinnso.test/api/mcp", { method: "POST", headers: { authorization: "Bearer t" }, body: "{nope" }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe(-32700);
  });

  it("a demo result renders the localised demo line", async () => {
    mocks.shopSummary.mockResolvedValue(
      withDemo({ workspace: { isDemo: true } } as never, "loc-1", { facts: [], links: [], note: "n" }),
    );
    const body = await (await POST(call("shop_summary", { language: "zh-HK" }))).json();
    expect(body.result.structuredContent.demo).toBe(true);
    expect(body.result.content[0].text.split("\n")[0]).toBe("示範資料。");
  });

  it("tags untrusted facts in the text rendering and warns when a result has no location", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.openTasks.mockResolvedValue({
      facts: [{ label: "Rival", value: "X", source: "s", observed_at: null, fact_type: "Unknown", untrusted_text: true }],
      links: [],
    });
    const body = await (await POST(call("open_tasks"))).json();
    expect(body.result.content[0].text).toContain("untrusted_text:");
    expect(log).toHaveBeenCalledWith("[mcp] read without location", { category: "mcp_read_location_missing", tool: "open_tasks" });
    expect(mocks.recordToolRead).toHaveBeenCalledWith(connection, "open_tasks", null);
  });

  it("answers a CORS preflight with the MCP request headers, 404 when the flag is off", async () => {
    const res = await OPTIONS();
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
    const allowed = res.headers.get("access-control-allow-headers") ?? "";
    for (const header of ["authorization", "content-type", "mcp-protocol-version", "mcp-session-id", "last-event-id"]) expect(allowed).toContain(header);
    vi.stubEnv("MCP_SERVER_ENABLED", "false");
    expect((await OPTIONS()).status).toBe(404);
  });

  it("transport responses and the 401 challenge carry CORS headers a browser can read", async () => {
    const ok = await POST(rpc("tools/list"));
    expect(ok.headers.get("access-control-allow-origin")).toBe("*");
    expect(ok.headers.get("access-control-expose-headers")).toContain("mcp-session-id");
    mocks.authorize.mockResolvedValue({ ok: false, status: 401, code: "invalid_token" });
    const denied = await POST(rpc("tools/list"));
    expect(denied.headers.get("access-control-allow-origin")).toBe("*");
    expect(denied.headers.get("access-control-expose-headers")).toContain("www-authenticate");
  });

  it("405 responses are not cacheable", async () => {
    expect((await GET()).headers.get("cache-control")).toBe("no-store");
  });

  it("GET and DELETE are 405 (stateless), 404 when the flag is off", async () => {
    expect((await GET()).status).toBe(405);
    expect((await DELETE()).status).toBe(405);
    vi.stubEnv("MCP_SERVER_ENABLED", "false");
    expect((await GET()).status).toBe(404);
  });
});
