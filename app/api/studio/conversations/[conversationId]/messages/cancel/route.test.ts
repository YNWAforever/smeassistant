import { beforeEach, describe, expect, it, vi } from "vitest";
import { authorizeLike, LOCATION_ID, WORKSPACE_ID } from "@/app/api/actions/_shared/test-db";
import { studioTurnCancelChannel, studioTurnCancelPayload } from "@/lib/studio/turn-cancel";

/**
 * POST /api/studio/conversations/[id]/messages/cancel — Stop.
 *
 * Checked like the messages route (flag, body, membership, limiter,
 * conversation access, location scope) before one NOTIFY to the turn's own
 * channel; the answer says whether the turn has already let go of its lock.
 */

const CONVERSATION_ID = "55555555-5555-4555-8555-555555555555";
const OTHER_LOCATION_ID = "77777777-7777-4777-8777-777777777777";
const TURN_ID = "0b6f3d1e-7c2a-4f5b-9d8e-1a2b3c4d5e6f";

const mocks = vi.hoisted(() => ({
  authorizeWorkspaceRequest: vi.fn(),
  enforceRateLimit: vi.fn(),
  getConversation: vi.fn(),
  query: vi.fn(),
}));

vi.mock("@/lib/auth", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authorizeWorkspaceRequest: (...args: unknown[]) => mocks.authorizeWorkspaceRequest(...args),
}));
vi.mock("@/lib/security/rate-limit", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/security/rate-limit")>()),
  enforceRateLimit: (...args: unknown[]) => mocks.enforceRateLimit(...args),
}));
vi.mock("@/lib/repositories/studio", () => ({
  studioRepository: () => ({ getConversation: (...args: unknown[]) => mocks.getConversation(...args) }),
}));
vi.mock("@/lib/db/client", () => ({ getPool: () => ({ query: (...args: unknown[]) => mocks.query(...args) }) }));

const row = { id: CONVERSATION_ID, workspace_id: WORKSPACE_ID, location_id: LOCATION_ID, status: "active", access_role: "owner" };

async function cancel(payload: unknown, id = CONVERSATION_ID): Promise<Response> {
  const { POST } = await import("./route");
  return POST(
    new Request(`https://app.test/api/studio/conversations/${id}/messages/cancel`, { method: "POST", body: typeof payload === "string" ? payload : JSON.stringify(payload) }),
    { params: Promise.resolve({ conversationId: id }) },
  );
}

const body = (overrides: Record<string, unknown> = {}) => ({ workspaceId: WORKSPACE_ID, turnId: TURN_ID, ...overrides });

function notifies() {
  return mocks.query.mock.calls.filter(([sql]) => String(sql).includes("pg_notify"));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  mocks.authorizeWorkspaceRequest.mockImplementation(authorizeLike("owner"));
  mocks.enforceRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 1 });
  mocks.getConversation.mockResolvedValue(row);
  mocks.query.mockImplementation(async (sql: string) => ({ rows: String(sql).includes("pg_locks") ? [{ held: false }] : [{}] }));
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("Stop endpoint", () => {
  it("is a 404 with the flag off, before auth or SQL", async () => {
    vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "false");
    const res = await cancel(body());
    expect(res.status).toBe(404);
    expect(mocks.authorizeWorkspaceRequest).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it.each([
    ["a malformed conversation id", body(), "nope"],
    ["a missing turn id", { workspaceId: WORKSPACE_ID }, CONVERSATION_ID],
    ["a malformed turn id", body({ turnId: "x; LISTEN" }), CONVERSATION_ID],
    ["a missing workspace", { turnId: TURN_ID }, CONVERSATION_ID],
    ["a non-JSON body", "{", CONVERSATION_ID],
  ])("rejects %s with 400 and no signal", async (_label, payload, id) => {
    const res = await cancel(payload, id);
    expect(res.status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("signals the caller's own turn, then answers ended once the lock is free", async () => {
    const res = await cancel(body());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ended" });
    expect(mocks.getConversation).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: "user-1", conversationId: CONVERSATION_ID });
    expect(notifies()).toEqual([["SELECT pg_catalog.pg_notify($1, $2)", [
      studioTurnCancelChannel(TURN_ID),
      studioTurnCancelPayload({ conversationId: CONVERSATION_ID, actorId: "user-1" }),
    ]]]);
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith(expect.objectContaining({ scope: "studio_cancel", identifiers: ["user-1"], failClosed: true }));
  });

  it("answers 202 pending while the turn is still closing", async () => {
    vi.useFakeTimers();
    try {
      mocks.query.mockImplementation(async (sql: string) => ({ rows: String(sql).includes("pg_locks") ? [{ held: true }] : [{}] }));
      const pending = cancel(body());
      await vi.advanceTimersByTimeAsync(5_000);
      const res = await pending;
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual({ status: "pending" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes 401/403 through and sends no signal", async () => {
    mocks.authorizeWorkspaceRequest.mockResolvedValue({ ok: false, status: 401, code: "unauthenticated" });
    expect((await cancel(body())).status).toBe(401);
    mocks.authorizeWorkspaceRequest.mockResolvedValue({ ok: false, status: 403, code: "forbidden" });
    expect((await cancel(body())).status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("is a 404 for a missing, foreign or out-of-scope conversation", async () => {
    mocks.getConversation.mockResolvedValueOnce(null);
    expect((await cancel(body())).status).toBe(404);
    mocks.getConversation.mockResolvedValueOnce({ ...row, workspace_id: "99999999-9999-4999-8999-999999999999" });
    expect((await cancel(body())).status).toBe(404);
    mocks.authorizeWorkspaceRequest.mockImplementation(authorizeLike("manager", [OTHER_LOCATION_ID]));
    expect((await cancel(body())).status).toBe(404);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("refuses a read-only member, who cannot have a turn to stop", async () => {
    mocks.getConversation.mockResolvedValue({ ...row, access_role: "viewer" });
    expect((await cancel(body())).status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("is rate limited fail-closed", async () => {
    mocks.enforceRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 30 });
    expect((await cancel(body())).status).toBe(429);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("answers 503 when the signal cannot be sent", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.query.mockRejectedValue(new Error("db down"));
    expect((await cancel(body())).status).toBe(503);
    expect(errors).toHaveBeenCalledWith("[api/studio/messages/cancel] failed", { category: "cancel_failed" });
  });

  it("pins the studio_cancel rate-limit policy", async () => {
    const actual = await vi.importActual<typeof import("@/lib/security/rate-limit")>("@/lib/security/rate-limit");
    expect(actual.RATE_LIMITS.studio_cancel).toEqual({ limit: 120, windowSeconds: 3600 });
  });
});
