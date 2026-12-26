import { afterEach, describe, expect, it, vi } from "vitest";
import { ScanInputConflict } from "@/lib/workspace/location-instagram";

const authorizeWorkspaceRequest = vi.fn();
const workspaceUpdate = vi.fn();

vi.mock("@/lib/auth", () => ({ authorizeWorkspaceRequest: (...args: unknown[]) => authorizeWorkspaceRequest(...args) }));
vi.mock("@/lib/repositories/workspace-profile", () => ({ workspaceProfileRepository: () => ({ setInstagramHandle: workspaceUpdate }) }));

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const LOCATION_ID = "22222222-2222-4222-8222-222222222222";
const branch = { locationId: LOCATION_ID, expectedRevision: 2 };

const OWNER_AUTH = {
  ok: true,
  user: { id: "user-1", email: "o@example.com", verified: true },
  membership: { workspaceId: WORKSPACE_ID, workspaceSlug: "demo", userId: "user-1", email: "o@example.com", role: "owner", locationScope: null },
};

function post(body: unknown, workspaceId = WORKSPACE_ID) {
  return import("./route").then(({ POST }) =>
    POST(
      new Request(`https://app.test/api/workspaces/${workspaceId}/instagram-handle`, { method: "POST", body: JSON.stringify(body) }),
      { params: Promise.resolve({ workspaceId }) },
    ),
  );
}

afterEach(() => vi.resetAllMocks());

describe("POST /api/workspaces/[workspaceId]/instagram-handle", () => {
  it("QA28 treats an explicit null as a scoped, revision-checked clear", async () => {
    authorizeWorkspaceRequest.mockResolvedValue(OWNER_AUTH);
    workspaceUpdate.mockResolvedValue({ handle: null, revision: 3 });
    const result = await post({ ...branch, handle: null });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true, handle: null, revision: 3 });
    expect(workspaceUpdate).toHaveBeenCalledWith(expect.objectContaining({ ...branch, workspaceId: WORKSPACE_ID, actorId: "user-1", handle: null }));
  });

  it("QA28 requires a specific branch, revision and deliberate value", async () => {
    authorizeWorkspaceRequest.mockResolvedValue(OWNER_AUTH);
    for (const body of [
      { handle: "fixture" }, { ...branch, locationId: "all", handle: "fixture" },
      { locationId: LOCATION_ID, handle: "fixture" }, { ...branch, expectedRevision: -1, handle: "fixture" },
      { ...branch, expectedRevision: 1.5, handle: "fixture" }, { ...branch, expectedRevision: "2", handle: "fixture" },
      branch, { ...branch, handle: "  " }, { ...branch, handle: false }, null,
    ]) expect((await post(body)).status).toBe(400);
    expect(workspaceUpdate).not.toHaveBeenCalled();
  });

  it("submits a normalised handle and authenticated actor for atomic save, sync and audit", async () => {
    authorizeWorkspaceRequest.mockResolvedValue(OWNER_AUTH);
    workspaceUpdate.mockResolvedValue({ handle: "kammanhouse.hk", revision: 3 });

    const res = await post({ ...branch, handle: "@KamManHouse.hk", locale: "zh-HK", actorId: "other", workspaceId: "other" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, handle: "kammanhouse.hk", revision: 3 });
    expect(authorizeWorkspaceRequest).toHaveBeenCalledWith({ id: WORKSPACE_ID }, { minRole: "owner", locationId: LOCATION_ID });
    expect(workspaceUpdate).toHaveBeenCalledWith({ ...branch, workspaceId: WORKSPACE_ID, actorId: "user-1", locale: "zh-HK", handle: "kammanhouse.hk" });
  });

  it("accepts a profile URL and rejects a malformed handle without writing", async () => {
    authorizeWorkspaceRequest.mockResolvedValue(OWNER_AUTH);
    workspaceUpdate.mockResolvedValue({ handle: "kammanhouse.hk", revision: 3 });

    expect(await (await post({ ...branch, handle: "https://www.instagram.com/kammanhouse.hk/" })).json()).toEqual({ ok: true, handle: "kammanhouse.hk", revision: 3 });
    expect(workspaceUpdate).toHaveBeenCalledWith(expect.objectContaining({ handle: "kammanhouse.hk" }));
    expect((await post({ ...branch, handle: "not a handle!" })).status).toBe(400);
    expect((await post({ ...branch, handle: "https://instagram.com/p/Cabc123" })).status).toBe(400);
    expect(workspaceUpdate).toHaveBeenCalledTimes(1);
  });

  it("maps the authorization outcome straight to the response and never touches the database", async () => {
    authorizeWorkspaceRequest.mockResolvedValue({ ok: false, status: 401, code: "unauthenticated" });
    expect((await post({ ...branch, handle: "kmh" })).status).toBe(401);

    // A manager is refused: integrations are an owner setting (§3.9).
    authorizeWorkspaceRequest.mockResolvedValue({ ok: false, status: 403, code: "forbidden" });
    const forbidden = await post({ ...branch, handle: "kmh" });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: "forbidden" });

    authorizeWorkspaceRequest.mockResolvedValue({ ok: false, status: 404, code: "not_found" });
    expect((await post({ ...branch, handle: "kmh" })).status).toBe(404);
    expect(workspaceUpdate).not.toHaveBeenCalled();
  });

  it("400s a malformed workspace id before authorizing", async () => {
    expect((await post({ handle: "kmh" }, "not-a-uuid")).status).toBe(400);
    expect(authorizeWorkspaceRequest).not.toHaveBeenCalled();
  });

  it("QA28 never reports success for an out-of-scope branch, stale revision or failed primary sync", async () => {
    authorizeWorkspaceRequest.mockResolvedValue(OWNER_AUTH);
    workspaceUpdate.mockResolvedValueOnce(null).mockRejectedValueOnce(new ScanInputConflict());
    expect((await post({ ...branch, handle: "kmh" })).status).toBe(403);
    const response = await post({ ...branch, handle: "kmh" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "scan_input_conflict" });
  });

  it("500s without detail when the workspace update fails", async () => {
    authorizeWorkspaceRequest.mockResolvedValue(OWNER_AUTH);
    workspaceUpdate.mockRejectedValue(new Error("db.internal"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await post({ ...branch, handle: "kmh" });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/db\.internal/);
    consoleError.mockRestore();
  });
});
