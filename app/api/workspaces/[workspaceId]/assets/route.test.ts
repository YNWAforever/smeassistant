import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeWorkspaceRequest: vi.fn(),
  enforceRateLimit: vi.fn(async () => ({ allowed: true, retryAfterSeconds: 1 })),
  insertAsset: vi.fn(),
  getAsset: vi.fn(),
  listAssets: vi.fn(),
  signedUrlFor: vi.fn(async () => "https://signed/url"),
  loadWorkspaceContext: vi.fn(async () => ({ locations: [{ id: "11111111-1111-4111-8111-111111111111", name: "Yik Yam Street" }] })),
}));

vi.mock("@/lib/auth", () => ({ authorizeWorkspaceRequest: mocks.authorizeWorkspaceRequest }));
vi.mock("@/lib/security/rate-limit", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/security/rate-limit")>();
  return { ...original, enforceRateLimit: mocks.enforceRateLimit };
});
vi.mock("@/lib/workspace/assets", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/workspace/assets")>();
  return { ...original, insertAsset: mocks.insertAsset, getAsset: mocks.getAsset, listAssets: mocks.listAssets, signedUrlFor: mocks.signedUrlFor };
});
vi.mock("@/lib/workspace/audit", () => ({ ipHashFor: () => "hash" }));
vi.mock("@/lib/workspace/queries", () => ({ loadWorkspaceContext: mocks.loadWorkspaceContext }));

import { GET, POST } from "./route";

const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const LOCATION = "11111111-1111-4111-8111-111111111111";
const USER = { id: "user-1", email: "owner@example.com", verified: true };
const MEMBER = { workspaceId: WORKSPACE, workspaceSlug: "kam-man-house", userId: USER.id, email: USER.email, role: "owner", locationScope: null };

function multipart(fields: Record<string, string | Blob>, file?: { bytes: number; type: string; name?: string }): Request {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  if (file) form.set("file", new File([new Uint8Array(file.bytes)], file.name ?? "lunch.jpg", { type: file.type }));
  return new Request(`https://app.test/api/workspaces/${WORKSPACE}/assets`, { method: "POST", body: form });
}

const params = { params: Promise.resolve({ workspaceId: WORKSPACE }) };

describe("POST /api/workspaces/[workspaceId]/assets", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.enforceRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 1 });
    mocks.authorizeWorkspaceRequest.mockResolvedValue({ ok: true, user: USER, membership: MEMBER });
    mocks.getAsset.mockReset().mockResolvedValue(null);
    mocks.insertAsset.mockResolvedValue({ id: "33333333-3333-4333-8333-333333333333", storage_path: `${WORKSPACE}/33333333-3333-4333-8333-333333333333/lunch.jpg`, filename: "lunch.jpg" });
  });

  it("validates the multipart body before touching auth or storage", async () => {
    expect((await POST(multipart({ kind: "image" }), params)).status).toBe(400);
    expect((await POST(multipart({ kind: "poster" }, { bytes: 10, type: "image/jpeg" }), params)).status).toBe(400);
    expect((await POST(multipart({ kind: "image" }, { bytes: 10, type: "image/svg+xml" }), params)).status).toBe(415);
    expect((await POST(multipart({ kind: "image" }, { bytes: 5 * 1024 * 1024 + 1, type: "image/png" }), params)).status).toBe(413);
    expect((await POST(multipart({ kind: "image", location_id: "not-a-uuid" }, { bytes: 10, type: "image/png" }), params)).status).toBe(400);
    expect(mocks.authorizeWorkspaceRequest).not.toHaveBeenCalled();
    expect(mocks.insertAsset).not.toHaveBeenCalled();
  });

  it.each([
    ["notes.txt", "text/plain"],
    ["notes.md", "text/markdown"],
    ["notes.csv", "text/csv"],
  ])("rejects text-labeled binary %s through the legacy route with conversation disabled", async (name, type) => {
    vi.stubEnv("CONVERSATION_HOME_ENABLED", "false");
    vi.stubEnv("VERCEL_ENV", "production");
    const file = new File([new Uint8Array([0xc3, 0x28, 0x00])], name, { type });
    const response = await POST(multipart({ kind: "document", file }), params);

    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: "unsupported_type" });
    expect(mocks.authorizeWorkspaceRequest).not.toHaveBeenCalled();
    expect(mocks.insertAsset).not.toHaveBeenCalled();
  });

  it("401s without a session and 403s a viewer or out-of-scope manager, with the location passed to the scope check", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValueOnce({ ok: false, status: 401, code: "unauthenticated" });
    expect((await POST(multipart({ kind: "image" }, { bytes: 10, type: "image/jpeg" }), params)).status).toBe(401);
    mocks.authorizeWorkspaceRequest.mockResolvedValueOnce({ ok: false, status: 403, code: "forbidden" });
    const res = await POST(multipart({ kind: "image", location_id: LOCATION }, { bytes: 10, type: "image/jpeg" }), params);
    expect(res.status).toBe(403);
    expect(mocks.authorizeWorkspaceRequest).toHaveBeenLastCalledWith({ id: WORKSPACE }, { minRole: "manager", locationId: LOCATION });
    expect(mocks.insertAsset).not.toHaveBeenCalled();
  });

  it.each(["omitted", "empty"])("denies a scoped manager's workspace-wide upload with %s location before storage", async (location) => {
    mocks.authorizeWorkspaceRequest.mockResolvedValueOnce({ ok: true, user: USER, membership: { ...MEMBER, role: "manager", locationScope: [LOCATION] } });
    const fields: Record<string, string> = { kind: "image" };
    if (location === "empty") fields.location_id = "";
    const res = await POST(multipart(fields, { bytes: 10, type: "image/jpeg" }), params);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
    expect(mocks.insertAsset).not.toHaveBeenCalled();
  });

  it("keeps workspace-wide upload available to an unrestricted manager", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValueOnce({ ok: true, user: USER, membership: { ...MEMBER, role: "manager" } });
    const res = await POST(multipart({ kind: "image" }, { bytes: 10, type: "image/jpeg" }), params);
    expect(res.status).toBe(201);
    expect(mocks.insertAsset).toHaveBeenCalledWith(expect.objectContaining({ locationId: null }));
  });

  it("429s when the asset_upload budget is spent", async () => {
    mocks.enforceRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 120 });
    const res = await POST(multipart({ kind: "image" }, { bytes: 10, type: "image/jpeg" }), params);
    expect(res.status).toBe(429);
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith(expect.objectContaining({ scope: "asset_upload", identifiers: [USER.id], failClosed: true }));
    expect(mocks.insertAsset).not.toHaveBeenCalled();
  });

  it("passes scoped upload and audit fields and returns the id with a signed URL", async () => {
    const res = await POST(multipart({ kind: "image", location_id: LOCATION, alt_text: "  Lunch set  ", locale: "zh-HK" }, { bytes: 10, type: "image/jpeg", name: "lunch.jpg" }), params);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ assetId: "33333333-3333-4333-8333-333333333333", signedUrl: "https://signed/url" });
    expect(mocks.insertAsset).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE, locationId: LOCATION, kind: "image", filename: "lunch.jpg", contentType: "image/jpeg", altText: "Lunch set", uploadedBy: USER.id, locale: "zh-HK", ipHash: "hash" }));
  });

  it("replays only the same scoped upload and signs the existing private path", async () => {
    const fields = { kind: "image", location_id: LOCATION, upload_key: "36ad2974-5b2d-41c3-9e9b-2baae1894068", alt_text: "Lunch set" };
    const photo = { bytes: 10, type: "image/jpeg" };
    mocks.insertAsset.mockImplementation(async input => ({ id: input.id, storage_path: `${WORKSPACE}/${input.id}/${input.filename}` }));
    const first = await POST(multipart(fields, photo), params);
    expect(first.status).toBe(201);
    const { assetId } = await first.json();
    expect(assetId).toMatch(/^[a-f\d-]{36}$/);
    const committed = { id: assetId, kind: "image", location_id: LOCATION, uploaded_by: USER.id, storage_path: `${WORKSPACE}/${assetId}/lunch.jpg` };
    mocks.getAsset.mockImplementation(async (_workspace, id) => id === assetId ? committed : null);

    const retry = await POST(multipart(fields, photo), params);
    expect(retry.status).toBe(200);
    expect(retry.headers.get("cache-control")).toBe("no-store");
    expect(await retry.json()).toEqual({ assetId, signedUrl: "https://signed/url" });
    expect(mocks.insertAsset).toHaveBeenCalledTimes(1);
    expect(mocks.signedUrlFor).toHaveBeenLastCalledWith(committed.storage_path);

    mocks.authorizeWorkspaceRequest.mockResolvedValueOnce({ ok: false, status: 403, code: "forbidden" });
    const rejected = await POST(multipart(fields, photo), params);
    expect(rejected.status).toBe(403);
    expect(mocks.getAsset).toHaveBeenCalledTimes(2);
    expect(mocks.signedUrlFor).toHaveBeenCalledTimes(2);
    mocks.getAsset.mockResolvedValueOnce({ ...committed, uploaded_by: "another-member" });
    expect((await POST(multipart(fields, photo), params)).status).toBe(503);
    expect(mocks.signedUrlFor).toHaveBeenCalledTimes(2);
    expect(mocks.insertAsset).toHaveBeenCalledTimes(1);

    for (const [requestFields, file] of [
      [fields, { ...photo, bytes: 11 }],
      [{ ...fields, alt_text: "Updated description" }, photo],
      [{ ...fields, upload_key: "dbbd474a-f74b-4f71-a67a-e2d34fc2a75a" }, photo],
    ] as const) {
      const separate = await POST(multipart(requestFields, file), params);
      expect(separate.status).toBe(201);
      expect((await separate.json()).assetId).not.toBe(assetId);
    }
  });

  it("rejects a location that is not in the workspace", async () => {
    const res = await POST(multipart({ kind: "image", location_id: "44444444-4444-4444-8444-444444444444" }, { bytes: 10, type: "image/jpeg" }), params);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_location" });
    expect(mocks.insertAsset).not.toHaveBeenCalled();
  });

  it("returns unavailable when storage fails", async () => {
    mocks.insertAsset.mockRejectedValueOnce(new Error("asset_storage_upload_failed"));
    const res = await POST(multipart({ kind: "menu" }, { bytes: 10, type: "application/pdf", name: "menu.pdf" }), params);
    expect(res.status).toBe(503);
  });
});

describe("GET /api/workspaces/[workspaceId]/assets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authorizeWorkspaceRequest.mockResolvedValue({ ok: true, user: USER, membership: { ...MEMBER, role: "viewer" } });
    mocks.listAssets.mockResolvedValue([{ id: "a1", signedUrl: "https://signed/a1" }]);
  });

  it("lists assets for any accepted member with signed URLs", async () => {
    const res = await GET(new Request(`https://app.test/api/workspaces/${WORKSPACE}/assets`), params);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ assets: [{ id: "a1", signedUrl: "https://signed/a1" }] });
    expect(mocks.listAssets).toHaveBeenCalledWith(WORKSPACE, expect.any(Array));
  });

  it("401s without a session", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValueOnce({ ok: false, status: 401, code: "unauthenticated" });
    expect((await GET(new Request(`https://app.test/api/workspaces/${WORKSPACE}/assets`), params)).status).toBe(401);
  });
});
