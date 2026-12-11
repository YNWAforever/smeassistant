import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeWorkspaceRequest: vi.fn(),
  enforceRateLimit: vi.fn(),
  getBrand: vi.fn(),
  putBrand: vi.fn(),
  mergeBrandFacts: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ authorizeWorkspaceRequest: (...args: unknown[]) => mocks.authorizeWorkspaceRequest(...args) }));
vi.mock("@/lib/security/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/rate-limit")>();
  return { ...actual, enforceRateLimit: (...args: unknown[]) => mocks.enforceRateLimit(...args) };
});
vi.mock("@/lib/workspace/brand", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/workspace/brand")>();
  return { ...actual, getBrand: (...args: unknown[]) => mocks.getBrand(...args), putBrand: (...args: unknown[]) => mocks.putBrand(...args), mergeBrandFacts: (...args: unknown[]) => mocks.mergeBrandFacts(...args) };
});

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const URL_BASE = `https://app.test/api/workspaces/${WORKSPACE_ID}/brand`;
const PARAMS = { params: Promise.resolve({ workspaceId: WORKSPACE_ID }) };

function auth(role: "owner" | "manager" | "viewer") {
  return {
    ok: true,
    user: { id: "user-1", email: "o@example.com", verified: true },
    membership: { workspaceId: WORKSPACE_ID, workspaceSlug: "demo", userId: "user-1", email: "o@example.com", role, locationScope: null },
  };
}

const brand = { workspaceId: WORKSPACE_ID, voice: "warm", approvedClaims: [], prohibitedTerms: [], languages: ["zh-HK"], facts: {}, updatedAt: null };
const body = { voice: "playful", approved_claims: ["Family-run"], prohibited_terms: [], languages: ["zh-HK", "en"], facts: { since: "1998" }, locale: "en" };

function get() {
  return import("./route").then(({ GET }) => GET(new Request(URL_BASE), PARAMS));
}
function put(payload: unknown) {
  return import("./route").then(({ PUT }) => PUT(new Request(URL_BASE, { method: "PUT", body: JSON.stringify(payload) }), PARAMS));
}

beforeEach(() => {
  mocks.enforceRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 1 });
  mocks.getBrand.mockResolvedValue(brand);
  mocks.putBrand.mockResolvedValue({ ...brand, voice: "playful" });
});

afterEach(() => vi.resetAllMocks());

describe("GET /api/workspaces/[workspaceId]/brand", () => {
  it("returns the profile to any accepted member", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth("viewer"));
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ brand });
    expect(mocks.authorizeWorkspaceRequest).toHaveBeenCalledWith({ id: WORKSPACE_ID });
  });

  it("passes the auth helper's refusal through", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue({ ok: false, status: 401, code: "unauthenticated" });
    expect((await get()).status).toBe(401);
    expect(mocks.getBrand).not.toHaveBeenCalled();
  });
});

describe("PUT /api/workspaces/[workspaceId]/brand", () => {
  it.each(["identity_session_failed", "membership_dependency_unavailable"])("returns no-store 503 before writes on %s", async reason => {
    mocks.authorizeWorkspaceRequest.mockRejectedValue(new Error(reason));
    const res = await put(body);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: "unavailable" });
    expect(mocks.putBrand).not.toHaveBeenCalled();
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
  });
  it("does not hide a programming error in authorization as an outage", async () => {
    mocks.authorizeWorkspaceRequest.mockRejectedValue(new TypeError("fixture unexpected bug"));
    await expect(put(body)).rejects.toThrow("fixture unexpected bug");
    expect(mocks.putBrand).not.toHaveBeenCalled();
  });
  it("lets the owner save: validated body, per-user limiter, audit via putBrand", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth("owner"));
    const res = await put(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ brand: { ...brand, voice: "playful" } });
    expect(mocks.authorizeWorkspaceRequest).toHaveBeenCalledWith({ id: WORKSPACE_ID }, { minRole: "owner" });
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith(expect.objectContaining({ scope: "brand_update", identifiers: ["user-1"], failClosed: true }));
    expect(mocks.putBrand).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        actorId: "user-1",
        locale: "en",
        brand: { voice: "playful", approved_claims: ["Family-run"], prohibited_terms: [], languages: ["zh-HK", "en"], facts: { since: "1998" } },
      }),
    );
  });

  it("keeps revision CAS and derives write scope from authorization even when the body spoofs scope", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth("owner"));
    const revision = "22222222-2222-4222-8222-222222222222";
    const res = await put({ ...body, expectedRevisionId: revision, actorId: "another-user", workspaceId: "another-workspace" });
    expect(res.status).toBe(200);
    expect(mocks.putBrand).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: WORKSPACE_ID, actorId: "user-1", expectedRevisionId: revision,
    }));
    expect(mocks.putBrand.mock.calls[0][0].brand).not.toHaveProperty("actorId");
    expect(mocks.putBrand.mock.calls[0][0].brand).not.toHaveProperty("workspaceId");
  });

  it.each([
    ["brand_revision_conflict", 409, "brand_revision_conflict"],
    ["brand_revision_forbidden", 403, "forbidden"],
  ] as const)("preserves the database revision guard's %s refusal", async (reason, status, error) => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth("owner"));
    mocks.putBrand.mockRejectedValue(new Error(reason));
    const res = await put(body);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("is owner-only: the auth helper's 403 is returned before any write", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue({ ok: false, status: 403, code: "forbidden" });
    expect((await put(body)).status).toBe(403);
    expect(mocks.putBrand).not.toHaveBeenCalled();
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
  });

  it("400s an invalid body and 429s past the limiter", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth("owner"));
    expect((await put({ ...body, voice: "loud" })).status).toBe(400);
    expect(mocks.putBrand).not.toHaveBeenCalled();
    mocks.enforceRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 60 });
    expect((await put(body)).status).toBe(429);
  });

  it("503s when the save fails", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth("owner"));
    mocks.putBrand.mockRejectedValue(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await put(body)).status).toBe(503);
    spy.mockRestore();
  });
});

function patch(payload: unknown, headers: Record<string, string> = {}) {
  return import("./route").then(({ PATCH }) => PATCH(new Request(URL_BASE, { method: "PATCH", body: JSON.stringify(payload), headers }), PARAMS));
}

describe("PATCH /api/workspaces/[workspaceId]/brand (save task answers as shop facts)", () => {
  it("lets the owner add facts, with the actor from authorization and the page locale", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth("owner"));
    mocks.mergeBrandFacts.mockResolvedValue({ ...brand, facts: { phone: "+852 2345 6789" } });
    const res = await patch({ facts: { phone: "+852 2345 6789" }, actorId: "spoof" }, { "x-sme-locale": "en" });
    expect(res.status).toBe(200);
    expect(mocks.authorizeWorkspaceRequest).toHaveBeenCalledWith({ id: WORKSPACE_ID }, { minRole: "owner" });
    expect(mocks.mergeBrandFacts).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID, actorId: "user-1", facts: { phone: "+852 2345 6789" }, locale: "en" }));
  });

  it("refuses managers and viewers through the auth helper", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue({ ok: false, status: 403, code: "forbidden" });
    expect((await patch({ facts: { phone: "1" } })).status).toBe(403);
    expect(mocks.mergeBrandFacts).not.toHaveBeenCalled();
  });

  it("rejects an empty or malformed body before writing", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth("owner"));
    expect((await patch({ facts: {} })).status).toBe(400);
    expect((await patch({ facts: { phone: 2 } })).status).toBe(400);
    expect(mocks.mergeBrandFacts).not.toHaveBeenCalled();
  });

  it.each(["brand_profile_unset", "brand_facts_full", "brand_revision_conflict"])("answers 409 %s", async (code) => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth("owner"));
    mocks.mergeBrandFacts.mockRejectedValue(new Error(code));
    const res = await patch({ facts: { phone: "1" } });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: code });
  });

  it("answers 429 when rate limited", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth("owner"));
    mocks.enforceRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 30 });
    expect((await patch({ facts: { phone: "1" } })).status).toBe(429);
    expect(mocks.mergeBrandFacts).not.toHaveBeenCalled();
  });
});
