import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeWorkspaceRequest: vi.fn(),
  getAsset: vi.fn(),
  updateAssetRights: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ authorizeWorkspaceRequest: mocks.authorizeWorkspaceRequest }));
vi.mock("@/lib/workspace/assets", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/workspace/assets")>();
  return { ...original, getAsset: mocks.getAsset, updateAssetRights: mocks.updateAssetRights };
});
vi.mock("@/lib/workspace/audit", () => ({ ipHashFor: () => "hash" }));

import { PATCH } from "./route";

const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const ASSET = "33333333-3333-4333-8333-333333333333";
const LOCATION = "11111111-1111-4111-8111-111111111111";
const USER = { id: "user-1", email: "owner@example.com", verified: true };
const MEMBER = { workspaceId: WORKSPACE, workspaceSlug: "kam-man-house", userId: USER.id, email: USER.email, role: "manager", locationScope: [LOCATION] };
const ROW = { id: ASSET, workspace_id: WORKSPACE, location_id: LOCATION, kind: "image", storage_path: `${WORKSPACE}/${ASSET}/lunch.jpg`, filename: "lunch.jpg", alt_text: null, rights_status: "needs_review", rights_confirmed_at: null, uploaded_by: USER.id, created_at: "2026-09-03T00:00:00Z" };

function patch(body: unknown, assetId = ASSET): Promise<Response> {
  return PATCH(
    new Request(`https://app.test/api/workspaces/${WORKSPACE}/assets/${assetId}`, { method: "PATCH", body: typeof body === "string" ? body : JSON.stringify(body) }),
    { params: Promise.resolve({ workspaceId: WORKSPACE, assetId }) },
  );
}

describe("PATCH /api/workspaces/[workspaceId]/assets/[assetId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authorizeWorkspaceRequest.mockResolvedValue({ ok: true, user: USER, membership: MEMBER });
    mocks.getAsset.mockResolvedValue(ROW);
    mocks.updateAssetRights.mockResolvedValue({ ...ROW, rights_status: "approved", rights_confirmed_at: "2026-09-03T10:00:00Z" });
  });

  it("400s invalid JSON and bodies, 404s malformed ids, before auth", async () => {
    expect((await patch("{nope")).status).toBe(400);
    expect((await patch({ rights_status: "needs_review" })).status).toBe(400);
    expect((await patch({ rights_status: "approved", decision_key: "invalid" })).status).toBe(400);
    expect((await patch({ rights_status: "approved" }, "not-a-uuid")).status).toBe(404);
    expect(mocks.authorizeWorkspaceRequest).not.toHaveBeenCalled();
  });

  it("401s without a session and 403s a viewer", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValueOnce({ ok: false, status: 401, code: "unauthenticated" });
    expect((await patch({ rights_status: "approved" })).status).toBe(401);
    mocks.authorizeWorkspaceRequest.mockResolvedValueOnce({ ok: false, status: 403, code: "forbidden" });
    expect((await patch({ rights_status: "approved" })).status).toBe(403);
    expect(mocks.updateAssetRights).not.toHaveBeenCalled();
  });

  it("checks the asset's own location against the manager's scope", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValueOnce({ ok: true, user: USER, membership: MEMBER }).mockResolvedValueOnce({ ok: false, status: 403, code: "forbidden" });
    expect((await patch({ rights_status: "approved" })).status).toBe(403);
    expect(mocks.authorizeWorkspaceRequest).toHaveBeenLastCalledWith({ id: WORKSPACE }, { minRole: "manager", locationId: LOCATION });
    expect(mocks.updateAssetRights).not.toHaveBeenCalled();
  });

  it("reserves shared asset rights decisions for members with workspace-wide edit access", async () => {
    mocks.getAsset.mockResolvedValue({ ...ROW, location_id: null });
    expect((await patch({ rights_status: "approved" })).status).toBe(403);
    expect(mocks.updateAssetRights).not.toHaveBeenCalled();

    mocks.authorizeWorkspaceRequest.mockResolvedValueOnce({ ok: true, user: USER, membership: { ...MEMBER, locationScope: null } });
    expect((await patch({ rights_status: "approved" })).status).toBe(200);
    expect(mocks.updateAssetRights).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ locationId: null }));
  });

  it("404s an asset from another workspace", async () => {
    mocks.getAsset.mockResolvedValueOnce(null);
    expect((await patch({ rights_status: "approved" })).status).toBe(404);
    expect(mocks.updateAssetRights).not.toHaveBeenCalled();
  });

  it("passes the authorized asset and audit context with the rights decision", async () => {
    const res = await patch({ rights_status: "approved", alt_text: "Lunch set", locale: "en" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, rights_status: "approved", rights_confirmed_at: "2026-09-03T10:00:00Z" });
    expect(mocks.updateAssetRights).toHaveBeenCalledWith({
      workspaceId: WORKSPACE, assetId: ASSET, locationId: LOCATION, rightsStatus: "approved", altText: "Lunch set",
      actorId: USER.id, locale: "en", ipHash: "hash",
    });
  });

  it("scopes the same decision key and reports a later conflicting decision", async () => {
    const decision = { rights_status: "approved", decision_key: "36ad2974-5b2d-41c3-9e9b-2baae1894068" };
    const first = await patch(decision);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const key = mocks.updateAssetRights.mock.calls[0]?.[0].idempotencyKey;
    expect(key).toMatch(/^[\da-f-]{36}$/);

    mocks.updateAssetRights.mockResolvedValueOnce({ ...ROW, rights_status: "rejected" });
    const late = await patch(decision);
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ error: "rights_decision_superseded" });
    expect(mocks.updateAssetRights.mock.calls[1]?.[0].idempotencyKey).toBe(key);

    mocks.updateAssetRights.mockResolvedValueOnce({ ...ROW, rights_status: "approved", alt_text: "" });
    const edited = await patch({ ...decision, alt_text: "" });
    expect(edited.status).toBe(200);
    expect(mocks.updateAssetRights.mock.calls[2]?.[0].idempotencyKey).not.toBe(key);
  });

  it("leaves alt_text untouched when it is omitted", async () => {
    await patch({ rights_status: "rejected" });
    expect(mocks.updateAssetRights).toHaveBeenCalledWith({
      workspaceId: WORKSPACE, assetId: ASSET, locationId: LOCATION, rightsStatus: "rejected",
      actorId: USER.id, locale: null, ipHash: "hash",
    });
  });
});
