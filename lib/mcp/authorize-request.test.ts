import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { McpClient } from "@/lib/repositories/mcp";

import { validateAuthorizeRequest } from "./authorize-request";

const client = { id: "c1", clientName: "X", redirectUris: ["https://x.test/cb"] } as McpClient;
const base = { client_id: "c1", redirect_uri: "https://x.test/cb", response_type: "code", state: "s", code_challenge: "ch", code_challenge_method: "S256" };

beforeEach(() => vi.stubEnv("APP_ORIGIN", "https://k.test/"));
afterEach(() => vi.unstubAllEnvs());

describe("validateAuthorizeRequest", () => {
  it("accepts a valid request and stores the canonical resource when omitted", () => {
    const r = validateAuthorizeRequest(base, client);
    expect(r).toEqual({ ok: true, params: { clientId: "c1", redirectUri: "https://x.test/cb", state: "s", codeChallenge: "ch", resource: "https://k.test/api/mcp" } });
  });
  it("is not redirectable for an unknown client or unregistered redirect_uri", () => {
    expect(validateAuthorizeRequest(base, null)).toMatchObject({ ok: false, redirectable: false });
    expect(validateAuthorizeRequest({ ...base, redirect_uri: "https://x.test/cb/" }, client)).toMatchObject({ ok: false, redirectable: false });
  });
  it("accepts URLSearchParams and the explicit resource, and accepts scope kinnso.read", () => {
    const q = new URLSearchParams({ ...base, scope: "kinnso.read", resource: "https://k.test/api/mcp" });
    expect(validateAuthorizeRequest(q, client).ok).toBe(true);
  });
  it.each([
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ code_challenge: "" }, "invalid_request"],
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ scope: "other" }, "invalid_scope"],
    [{ resource: "https://k.test/other" }, "invalid_target"],
  ])("redirectable error for %j", (patch, error) => {
    expect(validateAuthorizeRequest({ ...base, ...patch }, client)).toMatchObject({ ok: false, redirectable: true, error, redirectUri: "https://x.test/cb", state: "s" });
  });
});
