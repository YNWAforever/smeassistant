import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ enabled: false, loadOwnerPage: vi.fn(), listConnections: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));
vi.mock("@/lib/mcp/flag", () => ({ mcpServerEnabled: () => mocks.enabled }));
vi.mock("@/lib/repositories/mcp", () => ({ mcpRepository: () => ({ listConnections: mocks.listConnections }) }));
vi.mock("@/lib/workspace/page-context", () => ({ loadOwnerPage: mocks.loadOwnerPage, ownerPageMetadata: vi.fn() }));
vi.mock("@/components/workspace/connected-ais", () => ({ ConnectedAis: () => null }));

import ConnectedAisRoute from "./page";

const props = { params: Promise.resolve({ locale: "en", workspaceSlug: "demo" }) };
const page = (role: string) => ({ locale: "en", membership: { role, userId: "u1" }, ctx: { workspace: { id: "ws", name: "Shop", timezone: "Asia/Hong_Kong" } } });

afterEach(() => vi.resetAllMocks());

describe("settings/connected-ais page", () => {
  it("is a 404 with the flag off, before any membership or database work", async () => {
    mocks.enabled = false;
    await expect(ConnectedAisRoute(props)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.loadOwnerPage).not.toHaveBeenCalled();
    expect(mocks.listConnections).not.toHaveBeenCalled();
  });

  it("lists only the member's own connections for a non-owner", async () => {
    mocks.enabled = true;
    mocks.loadOwnerPage.mockResolvedValue(page("manager"));
    mocks.listConnections.mockResolvedValue([]);
    await ConnectedAisRoute(props);
    expect(mocks.listConnections).toHaveBeenCalledWith("ws", "u1");
  });

  it("lists every member's connections for the owner", async () => {
    mocks.enabled = true;
    mocks.loadOwnerPage.mockResolvedValue(page("owner"));
    mocks.listConnections.mockResolvedValue([]);
    await ConnectedAisRoute(props);
    expect(mocks.listConnections).toHaveBeenCalledWith("ws", null);
  });
});
