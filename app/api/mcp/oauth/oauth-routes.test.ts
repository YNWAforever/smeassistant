import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  findActiveToken: vi.fn(),
  endConnection: vi.fn(),
  getConnection: vi.fn(),
  getClient: vi.fn(),
  record: vi.fn(),
  repository: vi.fn(),
  enforceRateLimit: vi.fn(),
  exchangeCode: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/lib/repositories/mcp", () => ({ mcpRepository: (...a: unknown[]) => mocks.repository(...a) }));
vi.mock("@/lib/workspace/audit", () => ({ recordNeonEvent: (...a: unknown[]) => mocks.record(...a) }));
vi.mock("@/lib/security/rate-limit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/security/rate-limit")>("@/lib/security/rate-limit");
  return { ...actual, enforceRateLimit: (...a: unknown[]) => mocks.enforceRateLimit(...a) };
});
vi.mock("@/lib/mcp/oauth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/mcp/oauth")>("@/lib/mcp/oauth");
  return { ...actual, exchangeCode: (...a: unknown[]) => mocks.exchangeCode(...a), refresh: (...a: unknown[]) => mocks.refresh(...a) };
});

import { hashSecret } from "@/lib/mcp/oauth";
import { POST as register } from "./register/route";
import { POST as revoke } from "./revoke/route";
import { POST as token } from "./token/route";

const form = (fields: Record<string, string>) =>
  new Request("https://kinnso.test/api/mcp/oauth/x", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
const jsonReq = (body: unknown) =>
  new Request("https://kinnso.test/api/mcp/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.stubEnv("MCP_SERVER_ENABLED", "true");
  mocks.repository.mockReturnValue({
    createClient: mocks.createClient,
    findActiveToken: mocks.findActiveToken,
    endConnection: mocks.endConnection,
    getConnection: mocks.getConnection,
    getClient: mocks.getClient,
  });
  mocks.getConnection.mockResolvedValue({ id: "conn", clientId: "cid", userId: "u1", workspaceId: "w1", locale: "zh-HK", state: "ended" });
  mocks.getClient.mockResolvedValue({ id: "cid", clientName: "Claude" });
  mocks.endConnection.mockResolvedValue(true);
  mocks.enforceRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 3600 });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("flag off", () => {
  it("404s every route without touching the repository or limiter", async () => {
    vi.stubEnv("MCP_SERVER_ENABLED", "false");
    expect((await register(jsonReq({}))).status).toBe(404);
    expect((await token(form({ grant_type: "refresh_token" }))).status).toBe(404);
    expect((await revoke(form({ token: "t", client_id: "c" }))).status).toBe(404);
    expect(mocks.repository).not.toHaveBeenCalled();
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
  });
});

describe("register", () => {
  it("creates a public client", async () => {
    mocks.createClient.mockResolvedValue({ id: "cid", clientName: "Claude", redirectUris: ["https://claude.ai/cb"] });
    const res = await register(jsonReq({ client_name: "  Claude  ", redirect_uris: ["https://claude.ai/cb"] }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      client_id: "cid",
      client_name: "Claude",
      redirect_uris: ["https://claude.ai/cb"],
      token_endpoint_auth_method: "none",
    });
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith(expect.objectContaining({ scope: "mcp_register", failClosed: true }));
    expect(mocks.createClient).toHaveBeenCalledWith(
      expect.objectContaining({ clientName: "Claude", redirectUris: ["https://claude.ai/cb"], registrationIpHash: expect.stringMatching(/^[0-9a-f]{64}$/) }),
    );
  });

  it("rejects an invalid redirect with invalid_redirect_uri", async () => {
    const res = await register(jsonReq({ client_name: "X", redirect_uris: ["http://evil.test/cb"] }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_redirect_uri");
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("rejects a missing, blank or over-long client_name", async () => {
    for (const client_name of [undefined, "   ", "x".repeat(101), 5]) {
      const res = await register(jsonReq({ client_name, redirect_uris: ["https://claude.ai/cb"] }));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("invalid_client_metadata");
    }
  });

  it("rejects a body that is not JSON", async () => {
    const res = await register(new Request("https://kinnso.test/x", { method: "POST", body: "nope" }));
    expect(res.status).toBe(400);
  });

  it("returns 429 over the limit and 503 when the limiter is down", async () => {
    mocks.enforceRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 30 });
    const limited = await register(jsonReq({ client_name: "X", redirect_uris: ["https://claude.ai/cb"] }));
    expect(limited.status).toBe(429);
    mocks.enforceRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 3600, unavailable: true });
    const down = await register(jsonReq({ client_name: "X", redirect_uris: ["https://claude.ai/cb"] }));
    expect(down.status).toBe(503);
    expect(mocks.createClient).not.toHaveBeenCalled();
  });
});

describe("token", () => {
  const tokens = { access_token: "a", token_type: "Bearer", expires_in: 3600, refresh_token: "r", scope: "kinnso.read" };

  it("exchanges a code and sets no-store", async () => {
    mocks.exchangeCode.mockResolvedValue(tokens);
    const res = await token(form({ grant_type: "authorization_code", code: "c", client_id: "cid", redirect_uri: "https://claude.ai/cb", code_verifier: "v", resource: "https://kinnso.test/api/mcp" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual(tokens);
    expect(mocks.exchangeCode).toHaveBeenCalledWith(expect.anything(), {
      code: "c", clientId: "cid", redirectUri: "https://claude.ai/cb", codeVerifier: "v", resource: "https://kinnso.test/api/mcp",
    });
  });

  it("refreshes a token", async () => {
    mocks.refresh.mockResolvedValue(tokens);
    const res = await token(form({ grant_type: "refresh_token", refresh_token: "r0", client_id: "cid" }));
    expect(res.status).toBe(200);
    expect(mocks.refresh).toHaveBeenCalledWith(expect.anything(), { refreshToken: "r0", clientId: "cid" }, expect.any(Function));
  });

  it("is rate limited per client and IP, fail-closed: 429 over the limit, 503 when the limiter is down", async () => {
    mocks.refresh.mockResolvedValue(tokens);
    await token(form({ grant_type: "refresh_token", refresh_token: "r0", client_id: "cid" }));
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith(expect.objectContaining({ scope: "mcp_token", identifiers: ["cid"], failClosed: true }));
    mocks.refresh.mockClear();
    mocks.enforceRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 30 });
    expect((await token(form({ grant_type: "refresh_token", refresh_token: "r0", client_id: "cid" }))).status).toBe(429);
    mocks.enforceRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 3600, unavailable: true });
    expect((await token(form({ grant_type: "refresh_token", refresh_token: "r0", client_id: "cid" }))).status).toBe(503);
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("returns the OAuthError body with 400 on a bad grant", async () => {
    const error = { error: "invalid_grant", error_description: "nope" };
    mocks.exchangeCode.mockResolvedValue(error);
    const res = await token(form({ grant_type: "authorization_code", code: "c", client_id: "cid", redirect_uri: "u", code_verifier: "v" }));
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual(error);
  });

  it("rejects missing parameters and unknown grant types", async () => {
    const missing = await token(form({ grant_type: "authorization_code", client_id: "cid" }));
    expect(missing.status).toBe(400);
    expect((await missing.json()).error).toBe("invalid_request");
    const unknown = await token(form({ grant_type: "password" }));
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).error).toBe("unsupported_grant_type");
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("revoke", () => {
  it("ends the whole connection for the owning client's token", async () => {
    mocks.findActiveToken.mockImplementation(async (hash: string, kind: string) =>
      hash === hashSecret("tok") && kind === "refresh" ? { connectionId: "conn", clientId: "cid" } : null,
    );
    const res = await revoke(form({ token: "tok", client_id: "cid", token_type_hint: "refresh_token" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
    expect(mocks.endConnection).toHaveBeenCalledWith("conn", "disconnected", "member");
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "w1", actorType: "user", actorId: "u1", event: "ai_connection.revoked", entityId: "conn",
      payload: { by: "member", reason: "disconnected", client_name: "Claude" },
    }));
  });

  it("records nothing when the connection was already ended", async () => {
    mocks.findActiveToken.mockResolvedValue({ connectionId: "conn", clientId: "cid" });
    mocks.endConnection.mockResolvedValue(false);
    expect((await revoke(form({ token: "tok", client_id: "cid" }))).status).toBe(200);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("is rate limited per IP, fail-closed", async () => {
    await revoke(form({ token: "tok", client_id: "cid" }));
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith(expect.objectContaining({ scope: "mcp_revoke", failClosed: true }));
    mocks.enforceRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 30 });
    expect((await revoke(form({ token: "tok", client_id: "cid" }))).status).toBe(429);
    mocks.enforceRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 3600, unavailable: true });
    expect((await revoke(form({ token: "tok", client_id: "cid" }))).status).toBe(503);
    expect(mocks.findActiveToken).toHaveBeenCalledTimes(2);
  });

  it("does nothing for another client's token or an unknown token, yet still returns 200", async () => {
    mocks.findActiveToken.mockResolvedValueOnce({ connectionId: "conn", clientId: "other" });
    expect((await revoke(form({ token: "tok", client_id: "cid" }))).status).toBe(200);
    mocks.findActiveToken.mockResolvedValue(null);
    expect((await revoke(form({ token: "unknown", client_id: "cid" }))).status).toBe(200);
    expect((await revoke(form({}))).status).toBe(200);
    expect(mocks.endConnection).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
  });
});
