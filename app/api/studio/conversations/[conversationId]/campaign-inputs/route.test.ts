import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), chat: vi.fn(), inputs: vi.fn(), workspaces: vi.fn(), locations: vi.fn(), voice: vi.fn(), enabled: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ authorizeWorkspaceRequest: mocks.auth }));
vi.mock("@/lib/repositories/studio", () => ({ studioRepository: () => ({ getConversation: mocks.chat }) }));
vi.mock("@/lib/studio/flag", () => ({ studioCampaignEnabled: mocks.enabled }));
vi.mock("@/lib/studio/campaign-inputs", () => ({ loadStudioCampaignInputs: mocks.inputs }));
vi.mock("@/lib/repositories/artifacts", () => ({ artifactRepository: () => ({ assistantBrand: mocks.voice }) }));
vi.mock("@/lib/repositories/workspace-read", () => ({
  workspaceReadRepository: () => ({ workspaces: mocks.workspaces, locations: mocks.locations }),
}));

const workspaceId = "11111111-1111-4111-8111-111111111111";
const conversationId = "22222222-2222-4222-8222-222222222222";
const userId = "33333333-3333-4333-8333-333333333333";
const locationId = "44444444-4444-4444-8444-444444444444";
const membership = { workspaceId, userId, role: "manager", locationScope: [locationId] };
const chat = { id: conversationId, workspace_id: workspaceId, location_id: locationId, status: "active",
  created_by: "other", access_role: "editor" };
const inputs = { locationSlug: "central", status: "ready", offers: [] };
function get(locale = "zh-TW") {
  return GET(new Request(`https://example.test/?workspaceId=${workspaceId}&locale=${locale}&location=wrong&market=tw`),
    { params: Promise.resolve({ conversationId }) });
}

describe("scoped campaign inputs", () => {
  beforeEach(() => {
    mocks.enabled.mockReturnValue(true);
    mocks.auth.mockResolvedValue({ ok: true, membership });
    mocks.chat.mockResolvedValue(chat);
    mocks.locations.mockResolvedValue([{ id: locationId, workspace_id: workspaceId, slug: "central" }]);
    mocks.workspaces.mockResolvedValue([{ id: workspaceId, market: "hk" }]);
    mocks.voice.mockResolvedValue({ voice: "warm", facts: { hidden: "private" } });
    mocks.inputs.mockResolvedValue(inputs);
  });
  afterEach(() => vi.clearAllMocks());

  it("derives the current location, market and voice without adding a usage row", async () => {
    const response = await get();
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(await response.json()).toEqual({ workspaceId, conversationId, locationId, userId, inputs });
    expect(mocks.chat).toHaveBeenCalledExactlyOnceWith({ workspaceId, actorId: userId, conversationId });
    expect(mocks.voice).toHaveBeenCalledExactlyOnceWith(workspaceId);
    expect(mocks.inputs).toHaveBeenCalledExactlyOnceWith({
      membership, locale: "zh-TW", voice: "warm", market: "hk",
      scope: { workspaceId, conversationId, locationId, locationSlug: "central", writable: true },
    });
  });
  it("keeps an authorized workspace-wide chat workspace-wide", async () => {
    mocks.auth.mockResolvedValue({ ok: true, membership: { ...membership, role: "owner", locationScope: null } });
    mocks.chat.mockResolvedValue({ ...chat, created_by: userId, location_id: null, access_role: "owner" });
    mocks.inputs.mockResolvedValue({ ...inputs, locationSlug: "all" });
    expect(await (await get()).json()).toMatchObject({ locationId: null, inputs: { locationSlug: "all" } });
    expect(mocks.inputs.mock.calls[0][0].scope).toMatchObject({ locationId: null, locationSlug: "all" });
  });
  it("gates the workspace and rejects bad locales before reading the conversation", async () => {
    mocks.enabled.mockReturnValueOnce(false);
    expect((await get()).status).toBe(404);
    expect((await get("bad")).status).toBe(400);
    expect(mocks.chat).not.toHaveBeenCalled();
  });
  it.each([
    { status: "archived" }, { access_role: "viewer" }, { created_by: "other", access_role: "owner" },
    { location_id: null }, { location_id: "other" }, { workspace_id: "other" }, { id: "other" },
  ])("refuses stale or mismatched chat access %j", async overrides => {
    mocks.chat.mockResolvedValue({ ...chat, ...overrides });
    expect([403, 404]).toContain((await get()).status);
    expect(mocks.inputs).not.toHaveBeenCalled();
    expect(mocks.voice).not.toHaveBeenCalled();
  });
  it("rejects a workspace viewer even if the chat belongs to them", async () => {
    mocks.auth.mockResolvedValue({ ok: true, membership: { ...membership, role: "viewer" } });
    mocks.chat.mockResolvedValue({ ...chat, created_by: userId, access_role: "owner" });
    expect((await get()).status).toBe(403);
    expect(mocks.inputs).not.toHaveBeenCalled();
  });
  it("does not echo exceptions or fall back to another location", async () => {
    mocks.locations.mockRejectedValueOnce(new Error("private"));
    const response = await get();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private");
    expect(mocks.inputs).not.toHaveBeenCalled();
  });
});
