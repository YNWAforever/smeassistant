import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCATION_ID,
  WORKSPACE_ID,
  authorizeLike,
  makeDb,
  type Query,
} from "@/app/api/actions/_shared/test-db";
import { objectiveDedupeKey } from "@/app/api/actions/_shared/mutation";
import { RunError } from "@/lib/workspace/runs";

const mocks = vi.hoisted(() => ({
  authorizeWorkspaceRequest: vi.fn(),
  runAgentForAction: vi.fn(),
  sendDraftFailedNotice: vi.fn(),
  db: null as ReturnType<
    typeof import("@/app/api/actions/_shared/test-db").makeDb
  > | null,
}));

vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  authorizeWorkspaceRequest: (...args: unknown[]) =>
    mocks.authorizeWorkspaceRequest(...args),
}));
vi.mock("@/lib/repositories/artifacts", async (original) => ({
  ...(await original<typeof import("@/lib/repositories/artifacts")>()),
  artifactRepository: () => mocks.db,
}));
vi.mock("@/lib/repositories/action-mutations", () => ({
  actionMutationRepository: () => mocks.db,
}));
vi.mock("@/lib/repositories/workspace-read", () => ({
  workspaceReadRepository: () => mocks.db,
}));
vi.mock("@/lib/repositories/notifications", () => ({
  notificationRepository: () => mocks.db,
}));
vi.mock("@/lib/repositories/claims", () => ({
  recordClaimAuditEvent: (row: Record<string, unknown>) => mocks.db?.audit(row),
}));
vi.mock("@/lib/security/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/security/rate-limit")>()),
  enforceRateLimit: async () => ({ allowed: true, retryAfterSeconds: 1 }),
}));
vi.mock("@/lib/workspace/run-notices", () => ({ sendDraftFailedNotice: mocks.sendDraftFailedNotice }));
vi.mock("@/lib/workspace/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspace/runs")>()),
  runAgentForAction: (...args: unknown[]) => mocks.runAgentForAction(...args),
}));

let insertResult: unknown = { id: "act-new" };

function respond(q: Query): unknown {
  if (q.table === "locations") return { id: LOCATION_ID };
  if (q.table === "actions" && q.op === "insert") return insertResult;
  if (q.table === "actions") return { id: "act-existing" };
  return null;
}

const post = (body: unknown) =>
  import("./route").then(({ POST }) =>
    POST(
      new Request("https://app.test/api/actions", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    ),
  );
const base = {
  workspace_id: WORKSPACE_ID,
  template_key: "menu-translation",
  location_id: LOCATION_ID,
  objective: "Translate the dinner menu",
  locale: "zh-HK",
};

beforeEach(() => {
  vi.clearAllMocks();
  insertResult = { id: "act-new" };
  mocks.db = makeDb(respond);
  mocks.authorizeWorkspaceRequest.mockImplementation(authorizeLike("owner"));
});

describe("POST /api/actions review evidence", () => {
  const reviewObjective = { ...base, template_key: "review-response", objective: "Reply to reviews" };
  const withSnapshot = (reviews: unknown[]) => {
    mocks.db!.assistantLatestSnapshot = async () => ({ id: "snap-1", jobId: "job-1", workspaceId: WORKSPACE_ID, locationId: LOCATION_ID }) as never;
    mocks.db!.assistantReviewData = async () => ({ gbp: { reviews } }) as never;
  };
  const insertedPayload = () =>
    mocks.db!.calls.find((c) => c.table === "actions" && c.op === "insert")?.payload as Record<string, unknown> | undefined;

  it("does not ask for reviews the scan already collected", async () => {
    withSnapshot([{ rating: 2, text: "Slow service", time: "2026-08-30T00:00:00Z" }]);
    expect((await post(reviewObjective)).status).toBe(201);
    const insert = insertedPayload()!;
    expect(insert.required_inputs).not.toContain("reviews_without_response");
    // brand_voice and language stay owner knowledge by design, so this action
    // is still needs_input -- just no longer for a reason the scan can answer.
    expect(insert.required_inputs).toContain("brand_voice");
    expect(insert.action_state).toBe("needs_input");
  });

  it("becomes directly generatable once the owner has supplied the rest", async () => {
    withSnapshot([{ rating: 2, text: "Slow service", time: "2026-08-30T00:00:00Z" }]);
    const res = await post({ ...reviewObjective, inputs: { brand_voice: "warm", language: "zh-HK" } });
    expect(res.status).toBe(201);
    expect(insertedPayload()!.action_state).toBe("recommended");
  });

  it("keeps asking when every retained review already has an owner reply", async () => {
    withSnapshot([{ rating: 5, text: "Great", time: "2026-08-30T00:00:00Z", owner_response: "Thanks" }]);
    expect((await post(reviewObjective)).status).toBe(201);
    const insert = insertedPayload()!;
    expect(insert.required_inputs).toContain("reviews_without_response");
    expect(insert.action_state).toBe("needs_input");
  });

  it("still refuses a caller out of scope for the evidence location", async () => {
    mocks.db!.assistantLatestSnapshot = async () => ({ id: "snap-1", jobId: "job-1", workspaceId: WORKSPACE_ID, locationId: "99999999-9999-4999-8999-999999999999" }) as never;
    mocks.authorizeWorkspaceRequest.mockImplementation(authorizeLike("manager", [LOCATION_ID]));
    expect((await post(reviewObjective)).status).toBe(403);
    expect(insertedPayload()).toBeUndefined();
  });
});

describe("POST /api/actions", () => {
  it("creates an owner-objective action with Recommended evidence and the objective dedupe key", async () => {
    const res = await post({ ...base, inputs: { menu_items: "叉燒飯" } });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ actionId: "act-new" });
    expect(mocks.authorizeWorkspaceRequest).toHaveBeenCalledWith(
      { id: WORKSPACE_ID },
      { minRole: "manager", locationId: LOCATION_ID },
    );
    const insert = mocks.db!.calls.find(
      (c) => c.table === "actions" && c.op === "insert",
    )?.payload as Record<string, unknown>;
    expect(insert).toMatchObject({
      workspace_id: WORKSPACE_ID,
      location_id: LOCATION_ID,
      template_key: "menu-translation",
      source: "owner_objective",
      action_state: "recommended",
      capability: "Beta",
      provided_inputs: { menu_items: "叉燒飯" },
      dedupe_key: objectiveDedupeKey(
        WORKSPACE_ID,
        LOCATION_ID,
        "menu-translation",
        "Translate the dinner menu",
      ),
    });
    expect(insert.evidence).toMatchObject({
      factType: "Recommended",
      detail: { en: "Translate the dinner menu" },
    });
    expect(insert.dedupe_key).toMatch(
      new RegExp(
        `^${WORKSPACE_ID}:${LOCATION_ID}:menu-translation:objective:[0-9a-f]{8}$`,
      ),
    );
    expect(
      (
        mocks.db!.calls.find((c) => c.table === "audit_events")?.payload as {
          event: string;
        }
      ).event,
    ).toBe("action.updated");
  });

  it("marks the action needs_input when template inputs are missing and runs it when asked", async () => {
    mocks.runAgentForAction.mockResolvedValue({
      runId: "run-1",
      state: "succeeded",
      versionId: "v-1",
      versionNo: 1,
    });
    const res = await post({ ...base, run: true });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      actionId: "act-new",
      runId: "run-1",
      versionId: "v-1",
    });
    expect(
      (
        mocks.db!.calls.find((c) => c.table === "actions" && c.op === "insert")
          ?.payload as { action_state: string }
      ).action_state,
    ).toBe("needs_input");
    expect(mocks.runAgentForAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actionId: "act-new",
        actorId: "user-1",
        locale: "zh-HK",
      }),
    );
  });

  it("sends the failed-draft notice when the first draft fails, and not when it succeeds (QA F-14)", async () => {
    mocks.runAgentForAction.mockResolvedValueOnce({ runId: "run-1", state: "succeeded", versionId: "v-1", versionNo: 1 });
    await post({ ...base, run: true });
    expect(mocks.sendDraftFailedNotice).not.toHaveBeenCalled();
    mocks.runAgentForAction.mockResolvedValueOnce({ runId: "run-2", state: "failed" });
    const res = await post({ ...base, run: true });
    expect(await res.json()).toMatchObject({ actionId: "act-new", state: "failed" });
    expect(mocks.sendDraftFailedNotice).toHaveBeenCalledWith({ workspaceId: expect.any(String), actionId: "act-new", userId: "user-1" });
  });

  it("keeps the created action and reports an AI budget refusal as its run error", async () => {
    mocks.runAgentForAction.mockRejectedValue(new RunError("ai_budget_reached"));
    const res = await post({ ...base, run: true });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ actionId: "act-new", runError: "ai_budget_reached" });
  });

  it("keeps the created action and reports an AI pause as its run error", async () => {
    mocks.runAgentForAction.mockRejectedValue(new RunError("ai_paused"));
    const res = await post({ ...base, run: true });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ actionId: "act-new", runError: "ai_paused" });
  });

  it("returns the existing open action on a duplicate objective", async () => {
    insertResult = { data: null, error: { code: "23505" } };
    const res = await post(base);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ actionId: "act-existing" });
  });

  it("403s a viewer and an out-of-scope manager; 400s a bad template or objective", async () => {
    mocks.authorizeWorkspaceRequest.mockImplementation(authorizeLike("viewer"));
    expect((await post(base)).status).toBe(403);
    mocks.authorizeWorkspaceRequest.mockImplementation(
      authorizeLike("manager", ["elsewhere"]),
    );
    expect((await post(base)).status).toBe(403);
    expect(mocks.db!.calls.filter((c) => c.op === "insert")).toEqual([]);
    mocks.authorizeWorkspaceRequest.mockImplementation(authorizeLike("owner"));
    expect(
      (await post({ ...base, template_key: "not-a-template" })).status,
    ).toBe(400);
    expect((await post({ ...base, objective: "" })).status).toBe(400);
  });
});

describe("POST /api/actions offer templates (R11)", () => {
  it.each(["offer-instagram-post", "offer-google-post"])(
    "rejects %s: offer actions are created only from an offer",
    async (templateKey) => {
      const res = await post({ ...base, template_key: templateKey });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "template_key is invalid" });
      expect(mocks.authorizeWorkspaceRequest).not.toHaveBeenCalled();
      expect(mocks.db!.calls.find((c) => c.table === "actions" && c.op === "insert")).toBeUndefined();
    },
  );
});
