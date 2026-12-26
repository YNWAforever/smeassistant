import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authorizeWorkspaceRequest = vi.fn();
const workspaces = vi.fn(),
  usage = vi.fn();

vi.mock("@/lib/auth", () => ({
  authorizeWorkspaceRequest: (...args: unknown[]) =>
    authorizeWorkspaceRequest(...args),
}));
vi.mock("@/lib/repositories/workspace-read", () => ({
  workspaceReadRepository: () => ({ workspaces, usage }),
}));

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const VIEWER = {
  ok: true,
  user: { id: "u1", email: "v@example.com", verified: true },
  membership: {
    workspaceId: WORKSPACE_ID,
    workspaceSlug: "demo",
    userId: "u1",
    email: "v@example.com",
    role: "viewer",
    locationScope: null,
  },
};

function get(workspaceId = WORKSPACE_ID) {
  return import("./route").then(({ GET }) =>
    GET(new Request(`https://app.test/api/workspaces/${workspaceId}/usage`), {
      params: Promise.resolve({ workspaceId }),
    }),
  );
}

function tables(tier: "lite" | "paid", approvedDeliveries: number, allowance: number | null) {
  workspaces.mockResolvedValue([{ tier, timezone: "Asia/Hong_Kong" }]);
  usage.mockResolvedValue({ period: "2026-09", approved_deliveries: approvedDeliveries, allowance });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-08-31T20:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("GET /api/workspaces/[workspaceId]/usage", () => {
  it("returns the current period row for any member", async () => {
    authorizeWorkspaceRequest.mockResolvedValue(VIEWER);
    tables("paid", 2, null);
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      period: "2026-09",
      approved_deliveries: 2,
      allowance: null,
      tier: "paid",
    });
    expect(usage).toHaveBeenCalledExactlyOnceWith(WORKSPACE_ID, "2026-09");
  });

  it("returns the repository's initialized lite allowance", async () => {
    authorizeWorkspaceRequest.mockResolvedValue(VIEWER);
    tables("lite", 0, 3);
    const res = await get();
    expect(res.status).toBe(200);
    expect(usage).toHaveBeenCalledExactlyOnceWith(WORKSPACE_ID, "2026-09");
    expect(await res.json()).toEqual({
      period: "2026-09",
      approved_deliveries: 0,
      allowance: 3,
      tier: "lite",
    });
  });

  it("propagates the auth status", async () => {
    authorizeWorkspaceRequest.mockResolvedValue({
      ok: false,
      status: 401,
      code: "unauthenticated",
    });
    expect((await get()).status).toBe(401);
    expect(workspaces).not.toHaveBeenCalled();
  });

  it("rejects a malformed workspace id", async () => {
    expect((await get("nope")).status).toBe(400);
  });
});
