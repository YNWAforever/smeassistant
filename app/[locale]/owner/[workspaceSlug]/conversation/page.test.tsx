import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  messages: vi.fn(),
  offers: vi.fn(),
  states: vi.fn(),
  review: vi.fn(),
  briefing: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not_found");
  }),
}));

vi.mock("next/navigation", () => ({ notFound: mocks.notFound, redirect: () => { throw new Error("unexpected_redirect"); } }));
vi.mock("@/lib/workspace/page-context", () => ({ loadOwnerPage: mocks.load, ownerPageMetadata: vi.fn() }));
vi.mock("@/components/studio/studio-view", () => ({ StudioView: () => null }));
vi.mock("@/components/studio/campaign-review", () => ({ CampaignReview: () => null }));
vi.mock("@/lib/workspace/action-detail-props", () => ({ loadCampaignReview: mocks.review }));
vi.mock("@/lib/repositories/studio", async (original) => ({
  ...(await original<typeof import("@/lib/repositories/studio")>()),
  studioRepository: () => ({ listConversations: mocks.list, getConversation: mocks.get, listMessages: mocks.messages }),
}));
vi.mock("@/lib/studio/context", () => ({ buildStudioBriefing: mocks.briefing }));
vi.mock("@/lib/repositories/offers", () => ({ offerRepository: () => ({ list: mocks.offers }) }));
vi.mock("@/lib/repositories/studio-campaign-state", () => ({ readCampaignStates: mocks.states }));

import Page from "./page";
import { resolveStudioScope } from "@/lib/studio/active-scope";

const props = { params: Promise.resolve({ locale: "en", workspaceSlug: "shop" }), searchParams: Promise.resolve({}) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("CONVERSATION_HOME_ENABLED", undefined);
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", undefined);
});

afterEach(() => vi.unstubAllEnvs());

const a = { id: "a", slug: "shop-a", name: "Shop A" };
const b = { id: "b", slug: "shop-b", name: "Shop B" };
const workspaceId = "47880b7e-61ea-43b2-8f9e-19c40b688b6c";
const chat = {
  id: "bbbbbbbb-1111-4222-8333-444444444444", workspace_id: workspaceId, location_id: b.id,
  created_by: "actor", status: "active", access_role: "owner", title: "Saved in B",
};
const recent = { ...chat, id: "aaaaaaaa-1111-4222-8333-444444444444", location_id: a.id, title: "Recent in A" };

it.each([
  ["manager", "editor", "active", true],
  ["manager", "editor", "archived", false],
  ["owner", "viewer", "active", false],
  ["viewer", "editor", "active", false],
] as const)("separates reading from campaign writes for %s / %s / %s", (role, access_role, status, writable) => {
  const scope = resolveStudioScope({
    membership: { workspaceId, workspaceSlug: "shop", userId: "actor", email: "member@example.test", role, locationScope: [b.id] },
    locations: [b], requestedLocationSlug: a.slug, requestedChatId: chat.id,
    conversation: { ...chat, created_by: "teammate", access_role, status, created_at: "", updated_at: "", last_message_at: "" },
  });
  expect(scope).toEqual({ workspaceId, locationId: b.id, locationSlug: b.slug, conversationId: chat.id, writable });
});

function open(query: Record<string, string | undefined>, locationScope: string[] | null = null, locale = "en") {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  mocks.load.mockResolvedValue({
    locale, workspaceSlug: "shop", query, locationSlug: query.location ?? a.slug,
    ctx: { workspace: { id: workspaceId, name: "Shop", market: "tw" }, locations: [a, b] },
    membership: { workspaceId, userId: "actor", role: "manager", locationScope },
  });
  mocks.list.mockResolvedValue([recent, chat]);
  mocks.messages.mockResolvedValue([]);
  mocks.briefing.mockImplementation(async ({ locationSlug }) => ({
    contextSummary: { locationName: locationSlug },
    briefing: { openActions: [], brand: { voice: "direct" } },
    promptChips: [{ id: "context", label: locationSlug, message: locationSlug }],
  }));
  return Page({ ...props, searchParams: Promise.resolve(query) });
}

it("resumes the latest authorized branch chat when newer workspace-wide chats fill the first page", async () => {
  const global = Array.from({ length: 40 }, (_, i) => ({
    ...chat, id: "22222222-1111-4222-8333-" + String(i).padStart(12, "0"), location_id: null,
  }));
  mocks.list.mockResolvedValueOnce(global).mockResolvedValueOnce([recent]);
  const view = await open({ location: a.slug });
  expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ locationId: a.id, exactLocation: true, limit: 1 }));
  expect(view.props.activeConversationId).toBe(recent.id);
  expect(view.props.conversations).toContainEqual(expect.objectContaining({ id: recent.id }));
});

const marker = {
  kind: "campaign", actionId: "aaaaaaaa-1111-4111-8111-111111111111",
  runId: "bbbbbbbb-2222-4222-8222-222222222222", requestId: "cccccccc-3333-4333-8333-333333333333",
};
const turn = { conversation_id: chat.id, role: "user", parts: [marker], content: "Promotion" };
const reviewLink = { location: a.slug, chat: chat.id, review: marker.requestId, version: "dddddddd-4444-4444-8444-444444444444" };

it("opens exactly v2 beside the originating chat at its authorized shop", async () => {
  pilot();
  mocks.get.mockResolvedValue(chat);
  const review = { initialVersionId: reviewLink.version };
  mocks.review.mockResolvedValueOnce(review);
  const view = await open(reviewLink);
  expect(mocks.review).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ locationSlug: b.slug }), {
    conversationId: chat.id, requestId: marker.requestId, versionId: reviewLink.version,
  });
  const [studio, panel] = view.props.children;
  expect(studio.props).toMatchObject({ activeConversationId: chat.id, locationSlug: b.slug });
  expect(panel.props).toMatchObject({ conversationId: chat.id, requestId: marker.requestId, locationSlug: b.slug, review });
});

it("never resolves a review from a default chat, a missing version, an action override or a non-writable chat", async () => {
  pilot();
  mocks.get.mockResolvedValue(chat);
  await open({ chat: chat.id });
  for (const extra of [{ chat: undefined }, { new: "1" }, { version: undefined }, { version: "bad" },
    { action: marker.actionId }, { actionId: marker.actionId }, { review: "bad" }]) {
    await open({ ...reviewLink, ...extra });
  }
  for (const key of ["review", "version"]) {
    await Page({ ...props, searchParams: Promise.resolve({ ...reviewLink, [key]: [marker.requestId, chat.id] }) });
  }
  mocks.get.mockResolvedValueOnce({ ...chat, access_role: "viewer" });
  await open(reviewLink);
  vi.stubEnv("STUDIO_CAMPAIGN_ENABLED", "false");
  await open(reviewLink);
  expect(mocks.review).not.toHaveBeenCalled();
});

it("keeps the explicit chat with no fallback editor when the request is no longer reviewable", async () => {
  pilot();
  mocks.get.mockResolvedValue({ ...chat, location_id: null });
  mocks.review.mockResolvedValueOnce(null);
  const view = await open(reviewLink);
  expect(mocks.review).toHaveBeenCalledWith(expect.objectContaining({ locationSlug: "all" }), expect.anything());
  const [studio, panel] = view.props.children;
  expect(studio.props.activeConversationId).toBe(chat.id);
  expect(panel.props.review).toBeNull();
});
function pilot() {
  vi.stubEnv("OFFER_PROMOTIONS_ENABLED", "true");
  vi.stubEnv("STUDIO_CAMPAIGN_ENABLED", "true");
  vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", workspaceId);
  mocks.offers.mockResolvedValue([{
    workspaceId, id: "tea", title: "Tea", status: "confirmed", confirmedAt: "2026-12-01",
    locationId: b.id, priceAmount: 80, currency: "TWD", expired: false, revision: 2,
  }]);
}

it.each(["en", "zh-HK", "zh-TW"])("opens only the scoped promotion goal in %s without creating a chat", async locale => {
  pilot();
  const view = await open({ new: "1", ask: "promote_offer", location: b.slug }, [b.id], locale);
  expect(view.props).toMatchObject({
    activeConversationId: null, campaignInputs: {
      locationSlug: b.slug, voice: "direct", offers: [expect.objectContaining({ id: "tea", price: "NT$80" })],
    },
  });
  expect(view.props.initialGoalId).toBeUndefined();
  expect(view.props.chips.map((chip: { id: string }) => chip.id)).toContain("starter_ig");
  expect(mocks.offers).toHaveBeenCalledExactlyOnceWith(workspaceId);
  expect(mocks.messages).not.toHaveBeenCalled();
  expect(mocks.states).not.toHaveBeenCalled();
});

it("skips selectors on ordinary, disabled, forbidden and read-only visits", async () => {
  pilot();
  const entry = { new: "1", ask: "promote_offer" };
  await open({});
  await open({ new: "1", ask: "write_ig" });
  await open({ ...entry, location: b.slug }, [a.id]);
  mocks.get.mockResolvedValue(chat);
  await open({ chat: chat.id, ask: "promote_offer" });
  for (const row of [{ ...chat, access_role: "viewer" }, { ...chat, status: "archived" }]) {
    mocks.get.mockResolvedValueOnce(row);
    mocks.messages.mockResolvedValueOnce([turn]);
    await open({ chat: chat.id });
  }
  mocks.list.mockResolvedValueOnce([{ ...recent, access_role: "viewer" }]);
  mocks.messages.mockResolvedValueOnce([{ ...turn, conversation_id: recent.id }]);
  await open({});
  vi.stubEnv("STUDIO_CAMPAIGN_ENABLED", "false");
  await open(entry);
  mocks.messages.mockResolvedValueOnce([turn]);
  await open({ chat: chat.id });
  expect(mocks.states).not.toHaveBeenCalled();
  expect(mocks.offers).not.toHaveBeenCalled();
});

it("only resumes a campaign with a matching authorized command at the saved conversation's scope", async () => {
  pilot();
  const command = { requestId: marker.requestId, conversationId: chat.id, offerId: "tea", expectedOfferRevision: 2,
    channel: "google", brief: { goal: "Afternoons" }, baseVersionId: null };
  mocks.get.mockResolvedValue(chat);
  const resume = () => {
    mocks.messages.mockResolvedValueOnce([turn]);
    return open({ location: a.slug, chat: chat.id });
  };
  mocks.states.mockResolvedValueOnce([{ requestId: marker.requestId, status: "unavailable" }]);
  await resume();
  expect(mocks.offers).not.toHaveBeenCalled();
  mocks.states.mockResolvedValueOnce([{ ...marker, status: "needs_input", command }]);
  const view = await resume();
  expect(mocks.states).toHaveBeenCalledWith(expect.objectContaining({ conversationId: chat.id, locationId: b.id }), "actor", [marker.requestId]);
  expect(view.props).toMatchObject({ campaignInputs: { locationSlug: b.slug }, campaignResume: command });
  expect(mocks.offers).toHaveBeenCalledOnce();
});

it("logs only a sanitized diagnostic for a failed resume read and stays quiet on denial", async () => {
  pilot();
  mocks.get.mockResolvedValue(chat);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    mocks.messages.mockResolvedValueOnce([turn]).mockResolvedValueOnce([turn]);
    mocks.states.mockResolvedValueOnce([{ requestId: marker.requestId, status: "unavailable" }])
      .mockRejectedValueOnce(new Error(`Private brief text: ${marker.requestId}`));
    await open({ chat: chat.id });
    expect(log).not.toHaveBeenCalled();
    const view = await open({ chat: chat.id });
    expect(view.props).toMatchObject({ activeConversationId: chat.id, campaignInputs: null, campaignResume: undefined });
    expect(mocks.offers).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledExactlyOnceWith("[studio] campaign resume lookup failed", { category: "workspace_query_failed" });
  } finally {
    log.mockRestore();
  }
});

it("opens the saved chat at its actual branch", async () => {
  mocks.get.mockResolvedValue(chat);
  const view = await open({ location: a.slug, chat: chat.id });
  expect(view.props).toMatchObject({
    activeConversationId: chat.id, locationSlug: b.slug, contextSummary: { locationName: b.slug },
    chips: expect.arrayContaining([expect.objectContaining({ label: b.slug })]),
    conversations: [expect.objectContaining({ id: chat.id })],
  });
  expect(mocks.get).toHaveBeenCalledBefore(mocks.list);
  expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ locationId: b.id }));
  expect(mocks.messages).toHaveBeenCalledWith(expect.objectContaining({ conversationId: chat.id }));
});

it("revoked chat has no fallback thread", async () => {
  mocks.get.mockResolvedValue(null);
  const view = await open({ location: a.slug, chat: chat.id });
  expect(view.props).not.toHaveProperty("conversations");
  expect(mocks.list).not.toHaveBeenCalled();
  expect(mocks.messages).not.toHaveBeenCalled();
  expect(mocks.briefing).not.toHaveBeenCalled();
});

it.each([chat, { ...chat, location_id: null }, { ...chat, workspace_id: "other" }, recent])(
  "stops before a briefing for an inaccessible or mismatched row %o", async row => {
    mocks.get.mockResolvedValue(row);
    await open({ location: a.slug, chat: chat.id }, [a.id]);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.briefing).not.toHaveBeenCalled();
    expect(mocks.messages).not.toHaveBeenCalled();
  },
);

it("does not turn a malformed chat or forbidden location into a recent chat", async () => {
  await open({ chat: "bad" });
  await open({ location: b.slug }, [a.id]);
  expect(mocks.messages).not.toHaveBeenCalled();
  expect(mocks.briefing).not.toHaveBeenCalled();
});

it("keeps explicit workspace-wide history separate from the branch in an old link", async () => {
  mocks.get.mockResolvedValue({ ...chat, status: "archived", location_id: null });
  const view = await open({ location: a.slug, chat: chat.id });
  expect(view.props).toMatchObject({
    activeConversationId: chat.id, locationSlug: "all", contextSummary: { locationName: "all" },
    conversations: expect.arrayContaining([expect.objectContaining({ id: chat.id, status: "archived" })]),
  });
});

it.each([
  [{ new: "1", chat: chat.id, ask: "write_ig" }, "starter_ig"],
  [{ ask: "reply_reviews" }, "starter_draft"],
  [{ ask: "plan_week" }, "starter_week"],
] as const)(
  "keeps a fresh goal and filters forbidden rail entries for %o", async (query, id) => {
    const view = await open(query, [a.id]);
    expect(view.props).toMatchObject({
      activeConversationId: null, locationSlug: a.slug, locations: [a],
      conversations: [expect.objectContaining({ id: recent.id })],
      initialGoalId: id,
    });
    expect(view.props.chips[0].id).toBe(id);
    expect(view.props.chips.filter((chip: { id: string }) => chip.id === id)).toHaveLength(1);
    expect(view.props.chips.length).toBeLessThanOrEqual(3);
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.messages).not.toHaveBeenCalled();
  },
);

it("never prepares a goal for an explicit saved chat or an unknown Ask key", async () => {
  mocks.get.mockResolvedValue(chat);
  const saved = await open({ chat: chat.id, ask: "write_ig" });
  expect(saved.props.activeConversationId).toBe(chat.id);
  expect(saved.props.initialGoalId).toBeUndefined();
  const unknown = await open({ new: "1", ask: "arbitrary text" });
  expect(unknown.props.initialGoalId).toBeUndefined();
  expect(JSON.stringify(unknown.props.chips)).not.toContain("arbitrary text");
});

it("ranks only an authorized action and its revision question before Instagram", async () => {
  const action = { id: recent.id, title: "Update the menu" };
  const query = { ask: "revise_action", action: action.id };
  const missing = await open(query);
  expect(missing.props.chips.map((chip: { id: string }) => chip.id)).toEqual(["starter_ig", "context"]);
  mocks.briefing.mockResolvedValueOnce({ briefing: { openActions: [action] }, promptChips: [] });
  const view = await open(query);
  expect(view.props.chips.map((chip: { id: string }) => chip.id))
    .toEqual(["ask:revise_action", `action:${action.id}`, "starter_ig"]);
  expect(view.props.chips[0].message).toContain(action.title);
  expect(view.props.initialGoalId).toBeUndefined();
});

it("returns not found before reading workspace data when either flag is off", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "false");
  await expect(Page(props)).rejects.toThrow("not_found");
  expect(mocks.notFound).toHaveBeenCalledOnce();
  expect(mocks.load).not.toHaveBeenCalled();
});

it("returns not found when Home is off even if Studio is on", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "false");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  await expect(Page(props)).rejects.toThrow("not_found");
  expect(mocks.load).not.toHaveBeenCalled();
});

it("loads the conversation page only when both flags are exactly true", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  mocks.load.mockRejectedValue(new Error("load_reached"));
  await expect(Page(props)).rejects.toThrow("load_reached");
  expect(mocks.notFound).not.toHaveBeenCalled();
  expect(mocks.load).toHaveBeenCalledWith(props);
});

it("marks the selected branch context unavailable when its briefing fails", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const fixture = {
    locale: "en",
    workspaceSlug: "shop",
    locationSlug: a.slug,
    query: {},
    ctx: { workspace: { id: workspaceId, name: "Shop", market: "hk" }, locations: [a, b] },
    membership: { workspaceId, userId: "actor", role: "manager", locationScope: null },
  };
  mocks.load.mockResolvedValueOnce(fixture).mockResolvedValueOnce(fixture);
  mocks.list.mockResolvedValue([]);
  mocks.briefing.mockRejectedValue(new Error("fixture read failure"));
  const page = await Page({ ...props, searchParams: Promise.resolve({ location: a.slug }) });
  expect(page.props.contextSummary).toBeNull();
  expect(mocks.briefing).toHaveBeenCalledTimes(1);
});
