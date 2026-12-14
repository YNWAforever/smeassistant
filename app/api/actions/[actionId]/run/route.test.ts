import { POST } from "./route";
import { CampaignError } from "@/lib/studio/campaign-command";
import { CampaignReplay } from "@/lib/repositories/studio-campaign-run";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTION_ID,
  LOCATION_ID,
  WORKSPACE_ID,
  authorizeLike,
  makeDb,
  type Query,
} from "@/app/api/actions/_shared/test-db";

const mocks = vi.hoisted(() => ({
  campaignEnabled: vi.fn(),
  sendDraftFailedNotice: vi.fn(),
  authorizeWorkspaceRequest: vi.fn(),
  llmComplete: vi.fn(),
  enforceRateLimit: vi.fn(),
  db: null as ReturnType<
    typeof import("@/app/api/actions/_shared/test-db").makeDb
  > | null,
}));

vi.mock("@/lib/studio/flag", () => ({ studioCampaignEnabled: mocks.campaignEnabled }));
vi.mock("@/lib/workspace/offers-flag", () => ({ offerPromotionsEnabled: () => true }));

vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  authorizeWorkspaceRequest: (...args: unknown[]) =>
    mocks.authorizeWorkspaceRequest(...args),
}));
vi.mock("@/lib/repositories/artifacts", async (original) => ({
  ...(await original<typeof import("@/lib/repositories/artifacts")>()),
  artifactRepository: () => mocks.db,
  actionRunRepository: () => mocks.db,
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
vi.mock("@/lib/workspace/run-notices", () => ({ sendDraftFailedNotice: mocks.sendDraftFailedNotice }));
vi.mock("@/lib/repositories/claims", () => ({
  recordClaimAuditEvent: (row: Record<string, unknown>) => mocks.db?.audit(row),
}));
vi.mock("@/lib/llm", () => ({
  llmConfigured: () => true,
  llmTransportIdentity: () => ({ model: "fixture-action-model" }),
  llmCompleteDetailed: async (...args: unknown[]) => { const result = await mocks.llmComplete(...args); return result ? { ok: true, result } : { ok: false, code: "no_model_output", retryable: false }; },
  llmComplete: (...args: unknown[]) => mocks.llmComplete(...args),
}));
vi.mock("@/lib/security/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/security/rate-limit")>()),
  enforceRateLimit: (...args: unknown[]) => mocks.enforceRateLimit(...args),
}));

const action = {
  id: ACTION_ID,
  workspace_id: WORKSPACE_ID,
  location_id: LOCATION_ID,
  template_key: "review-request",
  source: "finding",
  source_finding_keys: [],
  source_snapshot_id: null,
  title: { en: "Ask", "zh-HK": "邀請", "zh-TW": "邀請" },
  summary: { en: "", "zh-HK": "", "zh-TW": "" },
  evidence: {},
  priority: "high",
  priority_score: 60,
  priority_factors: [],
  effort_minutes: 8,
  required_inputs: [],
  provided_inputs: { brand_voice: "warm", channel: "WhatsApp" },
  assignee_user_id: null,
  due_at: null,
  action_state: "recommended",
  measurement_state: "not_eligible",
  capability: "Live",
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
};

let actionRow: Record<string, unknown> | null = action;

function respond(q: Query): unknown {
  switch (q.table) {
    case "actions":
      return q.op === "select" ? actionRow : null;
    case "workspaces":
      return {
        business_name: "Shop",
        market: "hk",
        timezone: "Asia/Hong_Kong",
      };
    case "brand_profiles":
      return null;
    case "locations":
      return {
        id: LOCATION_ID,
        slug: "main",
        name: "Main",
        address: null,
        district: null,
      };
    case "scan_snapshots":
      return [];
    case "action_runs":
      return q.op === "insert" ? { id: "run-1" } : null;
    default:
      return null;
  }
}

const PARAMS = { params: Promise.resolve({ actionId: ACTION_ID }) };
const post = (body: unknown = {}, expected: string | null = "user-1") =>
  POST(
    new Request(`https://app.test/api/actions/${ACTION_ID}/run`, {
      method: "POST",
      headers: expected ? { "x-sme-expected-actor": expected } : {},
      body: JSON.stringify(body),
    }),
    PARAMS,
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.campaignEnabled.mockReturnValue(true);
  actionRow = action;
  mocks.db = makeDb(respond);
  mocks.db.rpc.mockResolvedValue({
    data: { kind: "created", version_id: "v-1", version_no: 1 },
    error: null,
  });
  mocks.enforceRateLimit.mockResolvedValue({
    allowed: true,
    retryAfterSeconds: 1,
  });
  mocks.authorizeWorkspaceRequest.mockImplementation(authorizeLike("owner"));
  mocks.llmComplete.mockResolvedValue({
    text: JSON.stringify({
      title: "Ask",
      body: "Thanks for visiting — would you leave us a Google review?",
      acceptance_criteria: [],
      warnings: [],
      facts_used: [],
      facts_needed: [],
    }),
    usage: { inputTokens: 50, outputTokens: 20 },
  });
});

describe("guided campaign run", () => {
  const campaign = {
    requestId: "34a2a51d-0097-410a-b978-86762f56345f", conversationId: "11b8ef01-8963-482f-b532-711be49b29b9",
    offerId: "9d743336-c7e0-4517-aedd-be4e59ec37b2", channel: "google", expectedOfferRevision: 2,
    baseVersionId: null, brief: { goal: "  Lunch  " }, voice: "direct",
  };
  const prepareCampaign = vi.fn();
  beforeEach(() => {
    actionRow = { ...action, template_key: "offer-google-post", offer_id: campaign.offerId };
    Object.assign(mocks.db!, { prepareCampaign });
    prepareCampaign.mockResolvedValue({
      offer: {
        workspaceId: WORKSPACE_ID, locationId: LOCATION_ID, id: campaign.offerId, revision: 2, status: "confirmed",
        confirmedAt: "2026-10-01", title: "Soup", details: "Soup", terms: "", claims: [], prohibitedTerms: [],
        priceAmount: null, currency: null, validFrom: "2026-10-01", validUntil: "2026-10-10", expired: false,
      },
      baseBody: null,
    });
  });

  it.each([null, "other-user"])("rejects a campaign without the authenticated mounted actor (%s)", async expected => {
    const response = await post({ campaign }, expected);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "actor_changed" });
    expect(prepareCampaign).not.toHaveBeenCalled();
    expect(mocks.llmComplete).not.toHaveBeenCalled();
  });

  it("selects the promotion agent from the authorized action and returns its only version", async () => {
    mocks.llmComplete.mockResolvedValueOnce({
      text: JSON.stringify({ title: "Soup", body: "Soup, 2026-10-01 to 2026-10-10." }), usage: { inputTokens: 12, outputTokens: 8 },
    });
    const response = await post({ campaign });
    expect(await response.json()).toEqual({ state: "succeeded", runId: "run-1", versionId: "v-1", versionNo: 1 });
    expect(mocks.campaignEnabled).toHaveBeenCalledWith(WORKSPACE_ID);
    expect(prepareCampaign).toHaveBeenCalledWith({ actionId: ACTION_ID, actorId: "user-1", command: { ...campaign, brief: { goal: "Lunch" } } });
    expect(mocks.llmComplete.mock.calls[0][0]).toContain("Google Business post");
    expect(mocks.db!.calls).toContainEqual(expect.objectContaining({
      table: "action_runs", op: "insert", payload: expect.objectContaining({ model: "fixture-action-model" }),
    }));
    expect(mocks.db!.rpc).toHaveBeenCalledOnce();
  });

  it.each([{ campaign: null }, { campaign: {} }, { campaign, inputs: {} }, { campaign, agentKey: null }, { campaign, model: "other" },
    { campaign: { ...campaign, brief: { goal: "Lunch", terms: "free" } } },
  ])("never falls through to the ordinary run for %j", async body => {
    actionRow = action;
    const response = await post(body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_campaign" });
    expect(mocks.llmComplete).not.toHaveBeenCalled();
  });

  it("keeps the campaign behind the workspace switch", async () => {
    actionRow = action;
    mocks.campaignEnabled.mockReturnValueOnce(false);
    expect((await post({ campaign })).status).toBe(404);
    expect(prepareCampaign).not.toHaveBeenCalled();
    expect(mocks.llmComplete).not.toHaveBeenCalled();
  });

  it.each([["conversation_busy", 409], ["offer_changed", 409], ["request_conflict", 409],
    ["version_conflict", 409], ["conversation_unavailable", 404], ["forbidden", 403]] as const)(
    "maps %s without dispatch", async (code, status) => {
      prepareCampaign.mockRejectedValueOnce(new CampaignError(code));
      const response = await post({ campaign });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error: code });
      expect(mocks.llmComplete).not.toHaveBeenCalled();
    },
  );

  it("does not send another failure notice or retry a paid run on replay", async () => {
    prepareCampaign.mockRejectedValueOnce(new CampaignReplay("prior", "failed"));
    const response = await post({ campaign });
    expect(await response.json()).toMatchObject({ state: "failed", runId: "prior", replayed: true });
    expect(mocks.llmComplete).not.toHaveBeenCalled();
    expect(mocks.sendDraftFailedNotice).not.toHaveBeenCalled();
  });
});

describe("POST /api/actions/[actionId]/run", () => {
  it("runs the agent and creates v1 for an owner", async () => {
    const res = await post({ inputs: { channel: "LINE" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      runId: "run-1",
      state: "succeeded",
      versionId: "v-1",
      versionNo: 1,
    });
    expect(mocks.authorizeWorkspaceRequest).toHaveBeenCalledWith(
      { id: WORKSPACE_ID },
      { minRole: "manager", locationId: LOCATION_ID },
    );
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "action_run",
        identifiers: ["user-1"],
        failClosed: true,
      }),
    );
    expect(mocks.llmComplete).toHaveBeenCalledWith(
      expect.stringContaining("LINE"),
      // sessionId: the run id, sent to OpenCode as x-opencode-session.
      { jsonMode: true, temperature: 0.4, maxTokens: 6000, timeoutMs: 90_000, sessionId: expect.any(String),
        usageSettlementTimeoutMs: 95_000, deferUsageSettlement: expect.any(Function) },
    );
    expect(mocks.db!.rpc).toHaveBeenCalledWith(
      "create_output_version",
      expect.objectContaining({
        p_author_type: "agent",
        p_action_run_id: "run-1",
      }),
    );
    expect(
      mocks
        .db!.calls.filter((c) => c.table === "audit_events")
        .map((c) => (c.payload as { event: string }).event),
    ).toEqual(["run.started", "run.succeeded"]);
  });

  it("sends no failed-draft notice when the draft succeeds", async () => {
    await post();
    expect(mocks.sendDraftFailedNotice).not.toHaveBeenCalled();
  });

  it("creates a local SEO v1 instead of returning an empty needs_input response", async () => {
    actionRow = {
      ...action,
      template_key: "local-seo-brief",
      required_inputs: [],
      provided_inputs: {},
    };
    mocks.llmComplete.mockResolvedValue({
      text: JSON.stringify({
        title: "Local search brief",
        body: [
          "Where we appear",
          "Observed: one Maps result is recorded.",
          "Where competitors appear above us",
          "No competitor names are available in the evidence.",
          "What to do first",
          "Observed: review the recorded Maps gap.",
          "Limitations",
          "The Google Maps module source failed.",
        ].join("\n"),
        acceptance_criteria: [],
        warnings: [],
        facts_used: [],
        facts_needed: [
          "Google 地圖模組失敗原因（SERPAPI_GBP_INVALID_RESPONSE）",
          "3 個競爭對手嘅名稱",
        ],
      }),
      usage: { inputTokens: 50, outputTokens: 20 },
    });

    const res = await post();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      runId: "run-1",
      state: "succeeded",
      versionId: "v-1",
      versionNo: 1,
    });
    expect(mocks.db!.rpc).toHaveBeenCalledWith(
      "create_output_version",
      expect.objectContaining({
        p_author_type: "agent",
        p_action_run_id: "run-1",
      }),
    );
  });

  it("records no_model_output once without a schema retry or version", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    mocks.llmComplete.mockResolvedValue(null);
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ runId: "run-1", state: "failed" });
    expect(mocks.llmComplete).toHaveBeenCalledTimes(1);
    expect(mocks.db!.rpc).not.toHaveBeenCalled();
    // QA F-14: the owner hears about a draft that did not finish, even after leaving the page.
    expect(mocks.sendDraftFailedNotice).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID, actionId: ACTION_ID }));
    expect(mocks.sendDraftFailedNotice.mock.calls[0][0].userId).toEqual(expect.any(String));
    consoleError.mockRestore();
  });

  it("403s a viewer and a manager outside the action's location scope", async () => {
    mocks.authorizeWorkspaceRequest.mockImplementation(authorizeLike("viewer"));
    expect((await post()).status).toBe(403);
    mocks.authorizeWorkspaceRequest.mockImplementation(
      authorizeLike("manager", ["some-other-location"]),
    );
    expect((await post()).status).toBe(403);
    expect(mocks.llmComplete).not.toHaveBeenCalled();
    mocks.authorizeWorkspaceRequest.mockImplementation(
      authorizeLike("manager", [LOCATION_ID]),
    );
    expect((await post()).status).toBe(200);
  });

  it("404s an unknown action, 409s a template without an agent, 429s over the limit", async () => {
    actionRow = null;
    expect((await post()).status).toBe(404);
    actionRow = { ...action, template_key: "gbp-profile-fix" };
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "agent_unavailable" });
    actionRow = action;
    mocks.enforceRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 120,
    });
    expect((await post()).status).toBe(429);
  });
});

describe("POST /api/actions/[actionId]/run AI budget", () => {
  it("answers 429 ai_budget_reached before any run row or model call", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.db!.aiSpend24h = async () => ({ globalUsd: 20, workspaceUsd: 0 });
    const res = await post();
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "ai_budget_reached" });
    expect(mocks.llmComplete).not.toHaveBeenCalled();
    expect(mocks.db!.calls.filter((c) => c.table === "action_runs")).toEqual([]);
    warn.mockRestore();
  });

  it("answers 503 ai_paused before any run row or model call, while AI drafts are paused", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("AI_DRAFTS_PAUSED", "true");
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "ai_paused" });
    expect(mocks.llmComplete).not.toHaveBeenCalled();
    expect(mocks.db!.calls.filter((c) => c.table === "action_runs")).toEqual([]);
    vi.unstubAllEnvs();
    warn.mockRestore();
  });

  it("answers 503 ai_paused before the limiter, so a paused request never burns the action_run rate limit (P3.5d)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("AI_DRAFTS_PAUSED", "true");
    try {
      const res = await post();
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "ai_paused" });
      expect(mocks.authorizeWorkspaceRequest).not.toHaveBeenCalled();
      expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
      expect(mocks.llmComplete).not.toHaveBeenCalled();
      expect(mocks.db!.calls).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      warn.mockRestore();
    }
  });
});

describe("POST /api/actions/[actionId]/run while another run is live (F-14)", () => {
  it("answers 409 run_in_progress and never calls the model", async () => {
    const { ActionRunInFlightError } = await import("@/lib/repositories/artifacts");
    mocks.db!.queue = async () => { throw new ActionRunInFlightError(); };
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "run_in_progress" });
    expect(mocks.llmComplete).not.toHaveBeenCalled();
  });
});
