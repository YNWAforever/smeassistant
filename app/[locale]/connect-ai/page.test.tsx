import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClient: vi.fn(),
  requireUser: vi.fn(),
  listMemberships: vi.fn(),
  workspaces: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT:${to}`); }),
  notFound: vi.fn(() => { throw new Error("NOT_FOUND"); }),
}));

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  notFound: mocks.notFound,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/en/connect-ai",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/auth", () => ({ requireUser: (...a: unknown[]) => mocks.requireUser(...a), listMemberships: (...a: unknown[]) => mocks.listMemberships(...a) }));
vi.mock("@/lib/repositories/mcp", () => ({ mcpRepository: () => ({ getClient: mocks.getClient }) }));
vi.mock("@/lib/repositories/workspace-read", () => ({ workspaceReadRepository: () => ({ workspaces: mocks.workspaces }) }));

import { renderToStaticMarkup } from "react-dom/server";

import { mcpCopy } from "@/lib/copy-mcp";

import ConnectAiPage from "./page";

const REDIRECT = "https://claude.ai/cb";
const q = { client_id: "c1", redirect_uri: REDIRECT, response_type: "code", state: "s", code_challenge: "ch", code_challenge_method: "S256" };
/** The text as React escapes it in markup, made safe for a RegExp. */
const inMarkup = (text: string) => text.replace(/'/g, "&#x27;").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

  it.each([
    ["an unsupported response_type", { response_type: "bogus" }],
    ["a plain challenge method", { code_challenge_method: "plain" }],
  ])("renders the error state, with no redirect, for %s even with a valid client and registered redirect_uri", async (_n, over) => {
    const page = await render({ ...q, ...over });
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.requireUser).not.toHaveBeenCalled();
    const html = renderToStaticMarkup(page);
    expect(html).toMatch(new RegExp(inMarkup(mcpCopy.en.consent.errorTitle)));
    expect(html).toMatch(new RegExp(inMarkup(mcpCopy.en.consent.errorBody)));
    expect(html).not.toContain(REDIRECT);
  });

  it("shows the error title and body as separate elements, not joined with ASCII punctuation", async () => {
    mocks.getClient.mockResolvedValue(null);
    const html = renderToStaticMarkup(await render(q));
    expect(html).toMatch(new RegExp(`<h1[^>]*>${inMarkup(mcpCopy.en.consent.errorTitle)}</h1>`));
    expect(html).toMatch(new RegExp(`<p[^>]*>${inMarkup(mcpCopy.en.consent.errorBody)}</p>`));
    const zh = renderToStaticMarkup(await ConnectAiPage({ params: Promise.resolve({ locale: "zh-HK" }), searchParams: Promise.resolve(q) }));
    expect(zh).not.toContain(`${mcpCopy["zh-HK"].consent.errorTitle}. `);
  });

  it("requires sign-in with returnTo set to the current path and query", async () => {
    await render(q);
    const [locale, returnTo] = mocks.requireUser.mock.calls[0] as [string, string];
    expect(locale).toBe("en");
    expect(returnTo.startsWith("/en/connect-ai?")).toBe(true);
    expect(new URLSearchParams(returnTo.split("?")[1]).get("client_id")).toBe("c1");
  });
});
