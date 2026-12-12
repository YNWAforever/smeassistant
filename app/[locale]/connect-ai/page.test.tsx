import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClient: vi.fn(),
  requireUser: vi.fn(),
  listMemberships: vi.fn(),
  workspaces: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT:${to}`); }),
  notFound: vi.fn(() => { throw new Error("NOT_FOUND"); }),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect, notFound: mocks.notFound }));
vi.mock("@/lib/auth", () => ({ requireUser: (...a: unknown[]) => mocks.requireUser(...a), listMemberships: (...a: unknown[]) => mocks.listMemberships(...a) }));
vi.mock("@/lib/repositories/mcp", () => ({ mcpRepository: () => ({ getClient: mocks.getClient }) }));
vi.mock("@/lib/repositories/workspace-read", () => ({ workspaceReadRepository: () => ({ workspaces: mocks.workspaces }) }));

import ConnectAiPage from "./page";

const REDIRECT = "https://claude.ai/cb";
const q = { client_id: "c1", redirect_uri: REDIRECT, response_type: "code", state: "s", code_challenge: "ch", code_challenge_method: "S256" };
const render = (query: Record<string, string>) => ConnectAiPage({ params: Promise.resolve({ locale: "en" }), searchParams: Promise.resolve(query) });

beforeEach(() => {
  vi.stubEnv("MCP_SERVER_ENABLED", "true");
  vi.stubEnv("APP_ORIGIN", "https://k.test");
  mocks.getClient.mockResolvedValue({ id: "c1", clientName: "Claude", redirectUris: [REDIRECT] });
  mocks.requireUser.mockResolvedValue({ id: "u1" });
  mocks.listMemberships.mockResolvedValue([{ workspaceId: "w1", workspaceSlug: "shop" }]);
  mocks.workspaces.mockResolvedValue([{ id: "w1", business_name: "Shop A" }]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  Object.values(mocks).forEach((m) => m.mockClear());
});

describe("connect-ai page", () => {
  it("404s when the flag is off", async () => {
    vi.stubEnv("MCP_SERVER_ENABLED", "");
    await expect(render(q)).rejects.toThrow("NOT_FOUND");
  });

  it("renders the error state, with no redirect, for an unknown client or unregistered redirect_uri", async () => {
    mocks.getClient.mockResolvedValue(null);
    await expect(render(q)).resolves.toBeTruthy();
    mocks.getClient.mockResolvedValue({ id: "c1", clientName: "Claude", redirectUris: [REDIRECT] });
    await expect(render({ ...q, redirect_uri: "https://evil.test/cb" })).resolves.toBeTruthy();
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.requireUser).not.toHaveBeenCalled();
  });

  it("redirects a redirectable error back to the client", async () => {
    await expect(render({ ...q, code_challenge_method: "plain" })).rejects.toThrow(`REDIRECT:${REDIRECT}?error=invalid_request&state=s`);
  });

  it("requires sign-in with returnTo set to the current path and query", async () => {
    await render(q);
    const [locale, returnTo] = mocks.requireUser.mock.calls[0] as [string, string];
    expect(locale).toBe("en");
    expect(returnTo.startsWith("/en/connect-ai?")).toBe(true);
    expect(new URLSearchParams(returnTo.split("?")[1]).get("client_id")).toBe("c1");
  });
});
