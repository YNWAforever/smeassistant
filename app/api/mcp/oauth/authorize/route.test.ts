import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  listMemberships: vi.fn(),
  getClient: vi.fn(),
  createConnection: vi.fn(),
  issueCode: vi.fn(),
  recordNeonEvent: vi.fn(),
  recordStrict: vi.fn(),
  activeConnectionIds: vi.fn(),
  endConnection: vi.fn(),
  getConnection: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getUser: () => mocks.getUser(), listMemberships: (...a: unknown[]) => mocks.listMemberships(...a) }));
vi.mock("@/lib/repositories/mcp", () => ({
  mcpRepository: () => ({
    getClient: mocks.getClient,
    createConnection: mocks.createConnection,
    activeConnectionIds: mocks.activeConnectionIds,
    endConnection: mocks.endConnection,
    getConnection: mocks.getConnection,
  }),
}));
vi.mock("@/lib/mcp/oauth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/mcp/oauth")>("@/lib/mcp/oauth");
  return { ...actual, issueCode: (...a: unknown[]) => mocks.issueCode(...a) };
});
vi.mock("@/lib/workspace/audit", () => ({
  recordNeonEvent: (...a: unknown[]) => mocks.recordNeonEvent(...a),
  recordNeonEventOrThrow: (...a: unknown[]) => mocks.recordStrict(...a),
  ipHashFor: () => "iphash",
}));

import { POST } from "./route";

const ORIGIN = "https://kinnso.test";
const REDIRECT = "https://claude.ai/api/mcp/callback?keep=1";
const client = { id: "client-1", clientName: "Claude", redirectUris: [REDIRECT] };
const valid = {
  client_id: "client-1",
  redirect_uri: REDIRECT,
  response_type: "code",
  state: "st8",
  code_challenge: "chal",
  code_challenge_method: "S256",
  resource: `${ORIGIN}/api/mcp`,
  workspace_id: "ws-1",
  decision: "allow",
  locale: "zh-HK",
};

const post = (fields: Record<string, string>, headers: Record<string, string> = { origin: ORIGIN }) =>
  POST(new Request(`${ORIGIN}/api/mcp/oauth/authorize`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  }));

beforeEach(() => {
  vi.stubEnv("MCP_SERVER_ENABLED", "true");
  vi.stubEnv("APP_ORIGIN", ORIGIN);
  mocks.getUser.mockResolvedValue({ id: "user-1", email: "a@b.c", verified: true });
  mocks.listMemberships.mockResolvedValue([{ workspaceId: "ws-1" }]);
  mocks.getClient.mockResolvedValue(client);
  mocks.createConnection.mockResolvedValue({ id: "conn-1" });
  mocks.issueCode.mockResolvedValue("the-code");
  mocks.recordStrict.mockResolvedValue(undefined);
  mocks.activeConnectionIds.mockResolvedValue(["conn-1"]);
  mocks.endConnection.mockResolvedValue(true);
  mocks.getConnection.mockImplementation(async (id: string) => ({ id, clientId: "client-1", userId: "user-1", workspaceId: "ws-1", locale: "en" }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  Object.values(mocks).forEach((m) => m.mockReset());
});

describe("POST /api/mcp/oauth/authorize", () => {
  it("404s when the flag is off", async () => {
    vi.stubEnv("MCP_SERVER_ENABLED", "false");
    expect((await post(valid)).status).toBe(404);
  });

  it("rejects a cross-origin request and a request with neither Origin nor Referer (CSRF)", async () => {
    expect((await post(valid, { origin: "https://evil.test" })).status).toBe(403);
    expect((await post(valid, {})).status).toBe(403);
    expect(mocks.createConnection).not.toHaveBeenCalled();
  });

  it("accepts a same-origin Referer when Origin is absent", async () => {
    const res = await post(valid, { referer: `${ORIGIN}/zh-HK/connect-ai?x=1` });
    expect(res.status).toBe(303);
  });

  it("401s without a signed-in user", async () => {
    mocks.getUser.mockResolvedValue(null);
    expect((await post(valid)).status).toBe(401);
  });

  it("never redirects for an unknown client or an unregistered redirect_uri", async () => {
    mocks.getClient.mockResolvedValue(null);
    let res = await post(valid);
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();

    mocks.getClient.mockResolvedValue(client);
    res = await post({ ...valid, redirect_uri: "https://evil.test/cb" });
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect(mocks.createConnection).not.toHaveBeenCalled();
  });

  it("cancel redirects with access_denied and the state, keeping the existing query", async () => {
    const res = await post({ ...valid, decision: "cancel" });
    expect(res.status).toBe(303);
    const url = new URL(res.headers.get("location")!);
    expect(url.origin + url.pathname).toBe("https://claude.ai/api/mcp/callback");
    expect(url.searchParams.get("keep")).toBe("1");
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("st8");
    expect(mocks.createConnection).not.toHaveBeenCalled();
  });

  it("re-validates the query: a bad challenge method redirects with invalid_request", async () => {
    const res = await post({ ...valid, code_challenge_method: "plain" });
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
    expect(mocks.createConnection).not.toHaveBeenCalled();
  });

  it("rejects a wrong resource with invalid_target and a wrong scope with invalid_scope", async () => {
    let res = await post({ ...valid, resource: "https://other.test/api/mcp" });
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("invalid_target");
    res = await post({ ...valid, scope: "kinnso.write" });
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("invalid_scope");
    res = await post({ ...valid, response_type: "token" });
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("unsupported_response_type");
  });

  it("403s when the user is not an accepted member of the chosen workspace", async () => {
    mocks.listMemberships.mockResolvedValue([{ workspaceId: "other-ws" }]);
    expect((await post(valid)).status).toBe(403);
    expect(mocks.createConnection).not.toHaveBeenCalled();
  });

  it("allow creates the connection, issues a code, audits it and redirects with code and state", async () => {
    const res = await post(valid);
    expect(res.status).toBe(303);
    expect(mocks.createConnection).toHaveBeenCalledWith({ clientId: "client-1", userId: "user-1", workspaceId: "ws-1", locale: "zh-HK" });
    expect(mocks.issueCode).toHaveBeenCalledWith(expect.anything(), {
      connectionId: "conn-1",
      redirectUri: REDIRECT,
      codeChallenge: "chal",
      resource: `${ORIGIN}/api/mcp`,
    });
    expect(mocks.recordStrict).toHaveBeenCalledWith(expect.objectContaining({
      event: "ai_connection.created",
      workspaceId: "ws-1",
      actorType: "user",
      actorId: "user-1",
      payload: { client_name: "Claude" },
    }));
    // The created event is written before the code is issued.
    expect(mocks.recordStrict.mock.invocationCallOrder[0]).toBeLessThan(mocks.issueCode.mock.invocationCallOrder[0]);
    expect(mocks.endConnection).not.toHaveBeenCalled();
    const url = new URL(res.headers.get("location")!);
    expect(url.searchParams.get("code")).toBe("the-code");
    expect(url.searchParams.get("state")).toBe("st8");
    expect(url.searchParams.get("keep")).toBe("1");
  });

  it("stores the canonical resource when the client omitted it, and defaults an unknown locale to en", async () => {
    const { resource: _omit, ...rest } = valid;
    void _omit;
    await post({ ...rest, locale: "fr" });
    expect(mocks.createConnection).toHaveBeenCalledWith(expect.objectContaining({ locale: "en" }));
    expect(mocks.issueCode).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ resource: `${ORIGIN}/api/mcp` }));
  });

  it("issues no code when the created event cannot be recorded", async () => {
    mocks.recordStrict.mockRejectedValue(new Error("db down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await post(valid);
    expect(res.status).toBe(503);
    expect(res.headers.get("location")).toBeNull();
    expect(mocks.issueCode).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("replaces the member's earlier connection to the same app and workspace, recording one revoked event", async () => {
    mocks.activeConnectionIds.mockResolvedValue(["conn-old", "conn-1"]);
    const res = await post(valid);
    expect(res.status).toBe(303);
    expect(mocks.activeConnectionIds).toHaveBeenCalledWith({ clientId: "client-1", userId: "user-1", workspaceId: "ws-1" });
    expect(mocks.endConnection).toHaveBeenCalledTimes(1);
    expect(mocks.endConnection).toHaveBeenCalledWith("conn-old", "replaced", "member");
    expect(mocks.recordNeonEvent).toHaveBeenCalledWith(expect.objectContaining({
      event: "ai_connection.revoked", entityId: "conn-old", actorId: "user-1",
      payload: { by: "member", reason: "replaced", client_name: "Claude" },
    }));
  });
});
