import { describe, expect, it, vi } from "vitest";

import type { Membership } from "@/lib/auth";
import type { McpConnection, McpTokenRow } from "@/lib/repositories/mcp";

import { authorizeMcpRequest, recordToolRead, type McpAuthorizeDeps } from "./authorize";
import { hashSecret } from "./oauth";

vi.mock("@/lib/auth", () => ({ membershipForUser: vi.fn() }));
vi.mock("@/lib/repositories/mcp", () => ({ mcpRepository: () => ({}) }));
vi.mock("@/lib/workspace/audit", () => ({ recordNeonEvent: vi.fn() }));

const connection: McpConnection = {
  id: "conn-1", clientId: "client-1", userId: "u1", workspaceId: "w1", scope: "kinnso.read", locale: "zh-HK",
  state: "active", endedReason: null, endedBy: null, createdAt: new Date(), lastUsedAt: null,
};
const viewer: Membership = { workspaceId: "w1", workspaceSlug: "shop", userId: "u1", email: "a@x.test", role: "viewer", locationScope: null };
const tokenRow = { connectionId: "conn-1" } as McpTokenRow;

function setup(over: Partial<McpAuthorizeDeps> = {}) {
  const repo = {
    findActiveToken: vi.fn(async (hash: string) => (hash === hashSecret("good") ? tokenRow : null)),
    getConnection: vi.fn(async () => connection),
    endConnection: vi.fn(async () => true),
    touchConnection: vi.fn(async () => undefined),
    getClient: vi.fn(async () => null),
    upsertHourlyRead: vi.fn(async () => undefined),
  };
  const record = vi.fn(async () => undefined);
  const deps: McpAuthorizeDeps = {
    enabled: () => true,
    repo,
    membershipForUser: vi.fn(async () => viewer),
    consume: vi.fn(async () => ({ allowed: true, retryAfterSeconds: 0 })),
    record,
    ...over,
  };
  return { deps, repo, record };
}
const req = (authorization?: string) => new Request("https://kinnso.test/api/mcp", { method: "POST", headers: authorization ? { authorization } : {} });

describe("authorizeMcpRequest", () => {
  it("answers 404 when the flag is off, before touching anything", async () => {
    const { deps, repo } = setup({ enabled: () => false });
    expect(await authorizeMcpRequest(req("Bearer good"), deps)).toEqual({ ok: false, status: 404, code: "not_found" });
    expect(repo.findActiveToken).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", undefined],
    ["wrong scheme", "Basic good"],
    ["no token", "Bearer"],
    ["extra part", "Bearer good extra"],
    ["unknown token", "Bearer nope"],
  ])("rejects a %s bearer with 401 invalid_token", async (_n, header) => {
    const { deps } = setup();
    expect(await authorizeMcpRequest(req(header), deps)).toEqual({ ok: false, status: 401, code: "invalid_token" });
  });

  it("accepts the scheme case-insensitively and returns the connection, membership and locale", async () => {
    const { deps } = setup();
    expect(await authorizeMcpRequest(req("bEaReR good"), deps)).toEqual({ ok: true, connection, membership: viewer, locale: "zh-HK" });
  });

  it("rejects a token whose connection is missing or already ended", async () => {
    const missing = setup();
    missing.repo.getConnection.mockResolvedValue(null as never);
    expect(await authorizeMcpRequest(req("Bearer good"), missing.deps)).toEqual({ ok: false, status: 401, code: "invalid_token" });
    const ended = setup();
    ended.repo.getConnection.mockResolvedValue({ ...connection, state: "ended" } as never);
    expect(await authorizeMcpRequest(req("Bearer good"), ended.deps)).toEqual({ ok: false, status: 401, code: "invalid_token" });
    expect(ended.deps.membershipForUser).not.toHaveBeenCalled();
  });

  it("ends the connection once and records one revoked event when membership is gone", async () => {
    const { deps, repo, record } = setup({ membershipForUser: vi.fn(async () => null) });
    expect(await authorizeMcpRequest(req("Bearer good"), deps)).toEqual({ ok: false, status: 403, code: "membership_ended" });
    expect(repo.endConnection).toHaveBeenCalledWith("conn-1", "membership_lost", "system");
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "w1", event: "ai_connection.revoked", payload: { by: "system", reason: "membership_lost" },
    }));
    // A second request racing in finds the connection already ended: no second event.
    repo.endConnection.mockResolvedValueOnce(false);
    await authorizeMcpRequest(req("Bearer good"), deps);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("lets a database failure propagate instead of ending the connection", async () => {
    const { deps, repo } = setup({ membershipForUser: vi.fn(async () => { throw new Error("membership_dependency_unavailable"); }) });
    await expect(authorizeMcpRequest(req("Bearer good"), deps)).rejects.toThrow("membership_dependency_unavailable");
    expect(repo.endConnection).not.toHaveBeenCalled();
  });

  it("returns 429 with retryAfterSeconds over the limit, after the membership check", async () => {
    const { deps } = setup({ consume: vi.fn(async () => ({ allowed: false, retryAfterSeconds: 42 })) });
    expect(await authorizeMcpRequest(req("Bearer good"), deps)).toEqual({ ok: false, status: 429, code: "rate_limited", retryAfterSeconds: 42 });
    const gone = setup({ membershipForUser: vi.fn(async () => null), consume: vi.fn() });
    await authorizeMcpRequest(req("Bearer good"), gone.deps);
    expect(gone.deps.consume).not.toHaveBeenCalled();
  });

  it("fails closed with the policy window when the limiter is unavailable", async () => {
    const { deps } = setup({ consume: vi.fn(async () => { throw new Error("down"); }) });
    expect(await authorizeMcpRequest(req("Bearer good"), deps)).toEqual({ ok: false, status: 429, code: "rate_limited", retryAfterSeconds: 3600 });
  });
});

describe("recordToolRead", () => {
  it("writes the hourly record with the client name and touches the connection", async () => {
    const { repo } = setup();
    repo.getClient.mockResolvedValue({ clientName: "Claude" } as never);
    await recordToolRead(connection, "open_tasks", "loc-1", repo);
    expect(repo.upsertHourlyRead).toHaveBeenCalledWith({
      connectionId: "conn-1", workspaceId: "w1", userId: "u1", clientName: "Claude", tool: "open_tasks", locationId: "loc-1",
    });
    expect(repo.touchConnection).toHaveBeenCalledWith("conn-1");
  });

  it("still touches the connection when the audit write fails", async () => {
    const { repo } = setup();
    repo.upsertHourlyRead.mockRejectedValue(new Error("db down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await recordToolRead(connection, "shop_facts", null, repo);
    expect(repo.touchConnection).toHaveBeenCalledWith("conn-1");
    log.mockRestore();
  });

  it("swallows a recording failure", async () => {
    const { repo } = setup();
    repo.upsertHourlyRead.mockRejectedValue(new Error("db down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(recordToolRead(connection, "shop_facts", null, repo)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith("[mcp] read not recorded", { category: "mcp_read_record_failed" });
    log.mockRestore();
  });
});
