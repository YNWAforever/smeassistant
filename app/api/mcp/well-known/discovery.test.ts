import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as authorizationServer, OPTIONS as authorizationServerOptions } from "./authorization-server/route";
import { GET as protectedResource } from "./protected-resource/route";

beforeEach(() => {
  vi.stubEnv("MCP_SERVER_ENABLED", "true");
  vi.stubEnv("APP_ORIGIN", "https://kinnso.test/");
});
afterEach(() => vi.unstubAllEnvs());

describe("MCP discovery", () => {
  it("serves protected resource metadata", async () => {
    const res = await protectedResource();
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toEqual({
      resource: "https://kinnso.test/api/mcp",
      authorization_servers: ["https://kinnso.test"],
      scopes_supported: ["kinnso.read"],
    });
  });

  it("serves authorization server metadata", async () => {
    const body = await (await authorizationServer()).json();
    expect(body).toMatchObject({
      issuer: "https://kinnso.test",
      authorization_endpoint: "https://kinnso.test/en/connect-ai",
      token_endpoint: "https://kinnso.test/api/mcp/oauth/token",
      registration_endpoint: "https://kinnso.test/api/mcp/oauth/register",
      revocation_endpoint: "https://kinnso.test/api/mcp/oauth/revoke",
      code_challenge_methods_supported: ["S256"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      response_types_supported: ["code"],
    });
  });

  it("answers preflight with CORS headers", async () => {
    const res = await authorizationServerOptions();
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("fails closed with 503 when APP_ORIGIN is unset", async () => {
    vi.stubEnv("APP_ORIGIN", "");
    expect((await protectedResource()).status).toBe(503);
    expect((await authorizationServer()).status).toBe(503);
  });

  it("returns 404 when the flag is off", async () => {
    vi.stubEnv("MCP_SERVER_ENABLED", "TRUE");
    expect((await protectedResource()).status).toBe(404);
    expect((await authorizationServer()).status).toBe(404);
    expect((await authorizationServerOptions()).status).toBe(404);
  });
});
