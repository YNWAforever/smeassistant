import { beforeEach, describe, expect, it, vi } from "vitest"

const { insightsRepo, connectionRepo } = vi.hoisted(() => ({
  insightsRepo: { listLatest: vi.fn() },
  connectionRepo: { activeConnection: vi.fn() },
}))

vi.mock("@/lib/repositories/instagram-insights", () => ({ instagramInsightsRepository: () => insightsRepo }))
vi.mock("@/lib/repositories/instagram-connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/repositories/instagram-connection")>()
  return { ...actual, instagramConnectionRepository: () => connectionRepo }
})

import { loadInstagramInsightsPanel } from "./instagram-insights-state"

const WORKSPACE = "2f1c1f80-0000-4000-8000-000000000001"
const CONNECTION = {
  id: "11111111-1111-4111-8111-111111111111",
  status: "active",
  scopes: ["instagram_basic", "instagram_manage_insights"],
  accessTokenEncrypted: "sealed",
  refreshTokenEncrypted: null,
  expiresAt: null,
  accountRef: JSON.stringify({ id: "17841400000000000", username: "kinnso.demo" }),
  updatedAt: null,
}

beforeEach(() => {
  insightsRepo.listLatest.mockReset()
  connectionRepo.activeConnection.mockReset()
})

describe("loadInstagramInsightsPanel", () => {
  it("returns null without any SQL while the flag is off", async () => {
    await expect(loadInstagramInsightsPanel({ workspaceId: WORKSPACE })).resolves.toBeNull();
    expect(insightsRepo.listLatest).not.toHaveBeenCalled();
    expect(connectionRepo.activeConnection).not.toHaveBeenCalled();
  })

  it("reads observations only for the active connection generation", async () => {
    insightsRepo.listLatest.mockResolvedValue([
      { id: "row-1", workspaceId: WORKSPACE, connectionId: CONNECTION.id, accountRef: "17841400000000000", scope: "account", mediaRef: null, metric: "impressions", periodStart: "2026-11-16T08:00:00.000Z", periodEnd: "2026-11-17T08:00:00+0000", value: 120, unavailableReason: null, observedAt: "2026-11-18T00:00:00.000Z" },
      { id: "row-2", workspaceId: WORKSPACE, connectionId: CONNECTION.id, accountRef: "17841400000000000", scope: "account", mediaRef: null, metric: "reach", periodStart: null, periodEnd: null, value: null, unavailableReason: "no_data", observedAt: "2026-11-17T00:00:00.000Z" },
    ]);
    connectionRepo.activeConnection.mockResolvedValue(CONNECTION);

    const panel = await loadInstagramInsightsPanel({ workspaceId: WORKSPACE, enabled: true });
    expect(insightsRepo.listLatest).toHaveBeenCalledWith(WORKSPACE, {
      accountRef: "17841400000000000",
      connectionId: CONNECTION.id,
    });
    expect(panel).toEqual({
      enabled: true,
      connectionActive: true,
      observedAt: "2026-11-18T00:00:00.000Z",
      values: [
        { scope: "account", mediaRef: null, metric: "impressions", periodEnd: "2026-11-17T08:00:00+0000", value: 120, factType: "Observed", unavailableReason: null, observedAt: "2026-11-18T00:00:00.000Z" },
        { scope: "account", mediaRef: null, metric: "reach", periodEnd: null, value: null, factType: "Observed", unavailableReason: "no_data", observedAt: "2026-11-17T00:00:00.000Z" },
      ],
    });
  })

  it("returns no values at all when no connection is active, without reading observations", async () => {
    connectionRepo.activeConnection.mockResolvedValue(null);
    const panel = await loadInstagramInsightsPanel({ workspaceId: WORKSPACE, enabled: true });
    expect(panel).toEqual({ enabled: true, connectionActive: false, observedAt: null, values: [] });
    expect(insightsRepo.listLatest).not.toHaveBeenCalled();
  })

  it("returns no values when the active connection no longer carries the insights scopes, without reading observations", async () => {
    connectionRepo.activeConnection.mockResolvedValue({ ...CONNECTION, scopes: ["instagram_basic", "instagram_content_publish"] });
    const panel = await loadInstagramInsightsPanel({ workspaceId: WORKSPACE, enabled: true });
    expect(panel).toEqual({ enabled: true, connectionActive: false, observedAt: null, values: [] });
    expect(insightsRepo.listLatest).not.toHaveBeenCalled();
  })

  it("returns no values when the stored account ref cannot be parsed", async () => {
    connectionRepo.activeConnection.mockResolvedValue({ ...CONNECTION, accountRef: "not-json" });
    const panel = await loadInstagramInsightsPanel({ workspaceId: WORKSPACE, enabled: true });
    expect(panel).toEqual({ enabled: true, connectionActive: false, observedAt: null, values: [] });
    expect(insightsRepo.listLatest).not.toHaveBeenCalled();
  })

  it("hides the panel instead of failing the page when a read fails", async () => {
    connectionRepo.activeConnection.mockRejectedValue(new Error("db down"));
    await expect(loadInstagramInsightsPanel({ workspaceId: WORKSPACE, enabled: true })).resolves.toBeNull();

    connectionRepo.activeConnection.mockResolvedValue(CONNECTION);
    insightsRepo.listLatest.mockRejectedValue(new Error("db down"));
    await expect(loadInstagramInsightsPanel({ workspaceId: WORKSPACE, enabled: true })).resolves.toBeNull();
  })
})
