import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeWorkspaceRequest: vi.fn(),
  listConnections: vi.fn(),
  endConnection: vi.fn(),
  recordNeonEvent: vi.fn(),
  enabled: true,
}));

vi.mock("@/lib/auth", () => ({ authorizeWorkspaceRequest: (...a: unknown[]) => mocks.authorizeWorkspaceRequest(...a) }));
vi.mock("@/lib/mcp/flag", () => ({ mcpServerEnabled: () => mocks.enabled }));
vi.mock("@/lib/repositories/mcp", () => ({ mcpRepository: () => ({ listConnections: mocks.listConnections, endConnection: mocks.endConnection }) }));
vi.mock("@/lib/workspace/audit", () => ({ recordNeonEvent: (...a: unknown[]) => mocks.recordNeonEvent(...a), ipHashFor: () => null }));

const WS = "11111111-1111-4111-8111-111111111111";
const CONN = "22222222-2222-4222-8222-222222222222";
const OWNER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEMBER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function auth(userId: string, role: "owner" | "manager" | "viewer") {
  return { ok: true, user: { id: userId, email: "x@example.com", verified: true }, membership: { workspaceId: WS, workspaceSlug: "demo", userId, email: "x@example.com", role, locationScope: null } };
}
function connection(userId: string) {
  return { id: CONN, userId, workspaceId: WS, clientName: "Claude", userEmail: "m@example.com", locale: "en", state: "active" };
}
async function del(workspaceId = WS, connectionId = CONN) {
  const { DELETE } = await import("./route");
  return DELETE(new Request("https://app.test/x", { method: "DELETE" }), { params: Promise.resolve({ workspaceId, connectionId }) });
}

beforeEach(() => {
  mocks.enabled = true;
  mocks.endConnection.mockResolvedValue(true);
  mocks.recordNeonEvent.mockResolvedValue(undefined);
});
afterEach(() => vi.resetAllMocks());

describe("DELETE /api/workspaces/[workspaceId]/mcp-connections/[connectionId]", () => {
  it("404s with the flag off, before auth", async () => {
    mocks.enabled = false;
    expect((await del()).status).toBe(404);
    expect(mocks.authorizeWorkspaceRequest).not.toHaveBeenCalled();
  });

  it("lets the owner end anyone's connection with ended_by owner and records it", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth(OWNER, "owner"));
    mocks.listConnections.mockResolvedValue([connection(MEMBER)]);
    const res = await del();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mocks.authorizeWorkspaceRequest).toHaveBeenCalledWith({ id: WS });
    expect(mocks.endConnection).toHaveBeenCalledWith(CONN, "disconnected", "owner");
    expect(mocks.recordNeonEvent).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WS, event: "ai_connection.revoked", payload: { by: "owner", reason: "disconnected", client_name: "Claude" } }));
  });

  it("lets a member end their own connection with ended_by member", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth(MEMBER, "manager"));
    mocks.listConnections.mockResolvedValue([connection(MEMBER)]);
    expect((await del()).status).toBe(200);
    expect(mocks.endConnection).toHaveBeenCalledWith(CONN, "disconnected", "member");
  });

  it("is member-ended when the owner ends their own", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth(OWNER, "owner"));
    mocks.listConnections.mockResolvedValue([connection(OWNER)]);
    await del();
    expect(mocks.endConnection).toHaveBeenCalledWith(CONN, "disconnected", "member");
  });

  it("403s a viewer who targets another member's connection and ends nothing", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth(OTHER, "viewer"));
    mocks.listConnections.mockResolvedValue([connection(MEMBER)]);
    expect((await del()).status).toBe(403);
    expect(mocks.endConnection).not.toHaveBeenCalled();
    expect(mocks.recordNeonEvent).not.toHaveBeenCalled();
  });

  it("404s a connection that is not active in this workspace", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth(OWNER, "owner"));
    mocks.listConnections.mockResolvedValue([]);
    expect((await del()).status).toBe(404);
    expect(mocks.endConnection).not.toHaveBeenCalled();
  });

  it("does not record a second revoke when it was ended concurrently", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue(auth(OWNER, "owner"));
    mocks.listConnections.mockResolvedValue([connection(MEMBER)]);
    mocks.endConnection.mockResolvedValue(false);
    expect((await del()).status).toBe(200);
    expect(mocks.recordNeonEvent).not.toHaveBeenCalled();
  });

  it("passes through an authorization failure", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue({ ok: false, status: 401, code: "unauthenticated" });
    expect((await del()).status).toBe(401);
  });
});
