import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const auth = vi.hoisted(() => vi.fn());
const getConversation = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ authorizeWorkspaceRequest: auth }));
vi.mock("@/lib/repositories/studio", () => ({ studioRepository: () => ({ getConversation }) }));
vi.mock("@/lib/repositories/studio-campaign-state", () => ({ readCampaignStates: read }));

const workspaceId = "11111111-1111-4111-8111-111111111111";
const conversationId = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";
const userId = "44444444-4444-4444-8444-444444444444";
const locationId = "55555555-5555-4555-8555-555555555555";
const member = { workspaceId, userId, role: "owner", locationScope: null };
const chat = { workspace_id: workspaceId, id: conversationId, created_by: userId, status: "active", location_id: locationId };
function call(ids = [requestId]) {
  const params = new URLSearchParams({ workspaceId });
  for (const id of ids) params.append("requestId", id);
  return GET(new Request("http://localhost/api/studio/conversations/" + conversationId + "/campaigns?" + params),
    { params: Promise.resolve({ conversationId }) });
}

describe("campaign status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of ["CONVERSATION_HOME_ENABLED", "CONVERSATION_STUDIO_ENABLED", "OFFER_PROMOTIONS_ENABLED", "STUDIO_CAMPAIGN_ENABLED"]) vi.stubEnv(key, "true");
    vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", workspaceId);
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("VERCEL_ENV", undefined);
    auth.mockResolvedValue({ ok: true, membership: member });
    getConversation.mockResolvedValue(chat);
    read.mockResolvedValue([{ requestId, status: "pending" }]);
  });
  afterEach(() => { vi.unstubAllEnvs(); });
  it("gates the tenant before looking at member data", async () => {
    vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", conversationId);
    expect((await call()).status).toBe(404);
    expect(auth).not.toHaveBeenCalled();
  });
  it("bounds the page and rejects arbitrary identifiers", async () => {
    for (const ids of [[], ["invalid"], Array(51).fill(requestId)]) expect((await call(ids)).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
  });
  it("rejects a restricted manager in a different branch", async () => {
    auth.mockResolvedValue({ ok: true, membership: { ...member, role: "manager", locationScope: [] } });
    expect((await call()).status).toBe(404);
    expect(read).not.toHaveBeenCalled();
  });
  it("checks the saved chat and batches request IDs without caching", async () => {
    const reply = await call([requestId, requestId]);
    expect(reply.status).toBe(200);
    expect(reply.headers.get("Cache-Control")).toContain("no-store");
    expect(read).toHaveBeenCalledExactlyOnceWith({ workspaceId, locationId, conversationId },userId,[requestId]);
    expect(await reply.json()).toEqual({ campaigns: [{ requestId, status: "pending" }] });
  });
  it("never echoes internal errors or returns data after access loss", async () => {
    read.mockRejectedValueOnce(new Error("internal-private"));
    const error = await call();
    expect(error.status).toBe(503);
    expect(await error.text()).not.toContain("internal-private");
    getConversation.mockResolvedValue(null);
    expect((await call()).status).toBe(404);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
