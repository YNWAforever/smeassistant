import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not_found");
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  studioView: vi.fn(() => null),
  briefing: vi.fn(),
  listConversations: vi.fn(),
  getConversation: vi.fn(),
  listMessages: vi.fn(),
  toConversation: vi.fn(),
  toMessage: vi.fn(),
  ensureStarter: vi.fn((chips: unknown) => chips),
}));

vi.mock("next/navigation", () => ({ notFound: mocks.notFound, redirect: mocks.redirect }));
vi.mock("@/lib/workspace/page-context", () => ({ loadOwnerPage: mocks.load, ownerPageMetadata: vi.fn() }));
vi.mock("@/components/studio/studio-view", () => ({ StudioView: mocks.studioView }));
vi.mock("@/lib/repositories/studio", () => ({
  studioRepository: () => ({
    listConversations: mocks.listConversations,
    getConversation: mocks.getConversation,
    listMessages: mocks.listMessages,
  }),
  toStudioConversation: mocks.toConversation,
  toStudioMessage: mocks.toMessage,
}));
vi.mock("@/lib/studio/context", () => ({ buildStudioBriefing: mocks.briefing }));
vi.mock("@/lib/studio/chips", () => ({ ensureStudioStarter: mocks.ensureStarter }));

import Page from "./page";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const LOCATION_ID = "22222222-2222-4222-8222-222222222222";

const props = (searchParams: Record<string, string> = {}) => ({
  params: Promise.resolve({ locale: "en", workspaceSlug: "shop" }),
  searchParams: Promise.resolve(searchParams),
});

const membership = {
  workspaceId: WORKSPACE_ID,
  workspaceSlug: "shop",
  userId: "user-1",
  email: "owner@example.test",
  role: "owner" as const,
  locationScope: null,
};

const pageFixture = (overrides: Record<string, unknown> = {}) => ({
  locale: "en",
  membership,
  workspaceSlug: "shop",
  locationSlug: "all",
  query: {},
  ctx: {
    workspace: { id: WORKSPACE_ID, name: "Kam Man House", market: "hk", timezone: "Asia/Hong_Kong" },
    locations: [{ id: LOCATION_ID, slug: "yik-yam", name: "Yik Yam", isPrimary: true }],
  },
  ...overrides,
});

const briefingFixture = () => ({
  briefing: {
    openActions: [],
    brand: {
      revisionId: "brand-rev-1",
      voice: "warm",
      approvedClaims: ["Family run since 1998"],
      prohibitedTerms: ["cheap"],
      languages: ["en"],
      facts: [{ key: "hours", value: "9\u20136" }, { key: "address", value: "12 Street" }],
    },
  },
  promptChips: [{ id: "starter_priorities", label: "Priorities", message: "What should I do first?" }],
  contextSummary: { locationName: null, latestScan: null, openActions: [], waitingVersions: 0, google: null, pendingInputs: 0, brandFactCount: 2 },
  chips: [],
});

const CHAT_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_LOCATION_ID = "99999999-9999-4999-8999-999999999999";
const OTHER_LOCATION = { id: OTHER_LOCATION_ID, slug: "tin-hau", name: "Tin Hau", isPrimary: false };
const primaryLocation = { id: LOCATION_ID, slug: "yik-yam", name: "Yik Yam", isPrimary: true };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("CONVERSATION_HOME_ENABLED", undefined);
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", undefined);
  mocks.listConversations.mockResolvedValue([]);
  mocks.listMessages.mockResolvedValue([]);
  mocks.toConversation.mockImplementation((row: unknown) => row);
  mocks.toMessage.mockImplementation((row: unknown) => row);
  mocks.briefing.mockResolvedValue(briefingFixture());
});

afterEach(() => vi.unstubAllEnvs());

it("returns not found before reading workspace data when either flag is off", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "false");
  await expect(Page(props())).rejects.toThrow("not_found");
  expect(mocks.notFound).toHaveBeenCalledOnce();
  expect(mocks.load).not.toHaveBeenCalled();
});

it("returns not found when Home is off even if Studio is on", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "false");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  await expect(Page(props())).rejects.toThrow("not_found");
  expect(mocks.load).not.toHaveBeenCalled();
});

it("loads the conversation page only when both flags are exactly true", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  mocks.load.mockRejectedValue(new Error("load_reached"));
  await expect(Page(props())).rejects.toThrow("load_reached");
  expect(mocks.notFound).not.toHaveBeenCalled();
  expect(mocks.load).toHaveBeenCalledWith(props());
});

it("marks the selected branch context unavailable when its briefing fails", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  mocks.load.mockResolvedValue(pageFixture({ locationSlug: "yik-yam" }));
  mocks.briefing.mockRejectedValue(new Error("fixture read failure"));
  const page = await Page(props());
  expect(page.props.contextSummary).toBeNull();
  expect(mocks.briefing).toHaveBeenCalledTimes(1);
});


it("resolves a manager's out-of-scope ?location to the first in-scope shop and passes only allowed locations", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const OTHER_LOCATION_ID = "99999999-9999-4999-8999-999999999999";
  const manager = { ...membership, role: "manager" as const, locationScope: [LOCATION_ID], workspaceSlug: "shop" };
  mocks.load.mockResolvedValue(pageFixture({
    membership: manager,
    locationSlug: "other",
    ctx: {
      workspace: { id: WORKSPACE_ID, name: "Kam Man House", market: "hk" },
      locations: [
        { id: LOCATION_ID, slug: "yik-yam", name: "Yik Yam", isPrimary: true },
        { id: OTHER_LOCATION_ID, slug: "tin-hau", name: "Tin Hau", isPrimary: false },
      ],
    },
  }));

  const element = await Page(props({ location: "other" })) as { props: Record<string, unknown> };
  expect(element.props.locationSlug).toBe("yik-yam");
  expect(element.props.locations).toEqual([{ id: LOCATION_ID, slug: "yik-yam", name: "Yik Yam" }]);

});

it("adopts the active workspace-wide chat's scope on an action-return ?chat= link", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  // The action-return banner links back to the conversation's URL scope; a
  // workspace-wide thread is allowed on every action, so the URL says the shop
  // while the thread itself is workspace-wide. SSR must describe the thread's
  // scope so its briefing describes the open thread.
  mocks.load.mockResolvedValue(pageFixture({
    locationSlug: "yik-yam",
    query: { from: "studio", chat: CHAT_ID },
  }));
  mocks.listConversations.mockResolvedValue([]);
  mocks.getConversation.mockResolvedValue({ id: CHAT_ID, status: "active", locationId: null, location_id: null });

  const element = await Page(props({ from: "studio", chat: CHAT_ID, location: "yik-yam" })) as { props: Record<string, unknown> };

  expect(mocks.briefing).toHaveBeenCalledWith(expect.objectContaining({ locationSlug: "all" }));
  expect(element.props.locationSlug).toBe("all");
  expect(element.props.activeConversationId).toBe(CHAT_ID);
});

it("adopts another visible location's chat scope from ?chat=", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  mocks.load.mockResolvedValue(pageFixture({
    locationSlug: "yik-yam",
    query: { chat: CHAT_ID },
    ctx: {
      workspace: { id: WORKSPACE_ID, name: "Kam Man House", market: "hk" },
      locations: [primaryLocation, OTHER_LOCATION],
    },
  }));
  mocks.getConversation.mockResolvedValue({ id: CHAT_ID, status: "active", locationId: OTHER_LOCATION_ID, location_id: OTHER_LOCATION_ID });

  const element = await Page(props({ chat: CHAT_ID, location: "yik-yam" })) as { props: Record<string, unknown> };

  expect(element.props.locationSlug).toBe("tin-hau");
});

it("adopts a workspace-wide most-recent chat's scope when auto-resuming", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  mocks.load.mockResolvedValue(pageFixture({ locationSlug: "yik-yam" }));
  mocks.listConversations.mockResolvedValue([
    { id: CHAT_ID, title: "Workspace update", status: "active", locationId: null },
  ]);

  const element = await Page(props({ location: "yik-yam" })) as { props: Record<string, unknown> };

  expect(element.props.activeConversationId).toBe(CHAT_ID);
});

it("refuses a ?chat= row outside this manager's location scope before reading its messages", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const manager = { ...membership, role: "manager" as const, locationScope: [LOCATION_ID], workspaceSlug: "shop" };
  mocks.load.mockResolvedValue(pageFixture({
    membership: manager,
    locationSlug: "yik-yam",
    query: { chat: CHAT_ID },
    ctx: {
      workspace: { id: WORKSPACE_ID, name: "Kam Man House", market: "hk" },
      locations: [primaryLocation, OTHER_LOCATION],
    },
  }));
  mocks.getConversation.mockResolvedValue({ id: CHAT_ID, status: "active", locationId: OTHER_LOCATION_ID, location_id: OTHER_LOCATION_ID });

  const element = await Page(props({ chat: CHAT_ID, location: "yik-yam" })) as { props: Record<string, unknown> };

  expect(mocks.listMessages).not.toHaveBeenCalled();
  expect(element.props.activeConversationId).toBeNull();
  expect(element.props.locationSlug).toBe("yik-yam");
});

it("re-reads the sidebar for the workspace-wide scope a bookmark adopts and keeps the older bookmark", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const URL_SCOPE_CHAT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const ALL_SCOPE_CHAT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  mocks.load.mockResolvedValue(pageFixture({ locationSlug: "yik-yam", query: { from: "studio", chat: CHAT_ID } }));
  // The URL scope's newest page first; the bookmarked thread is older than it.
  mocks.listConversations
    .mockResolvedValueOnce([{ id: URL_SCOPE_CHAT_ID, status: "active", locationId: LOCATION_ID }])
    // After adopting the workspace-wide scope the page reads that scope instead.
    .mockResolvedValueOnce([{ id: ALL_SCOPE_CHAT_ID, status: "active", locationId: null }]);
  mocks.getConversation.mockResolvedValue({ id: CHAT_ID, status: "active", locationId: null, location_id: null });

  const element = await Page(props({ from: "studio", chat: CHAT_ID, location: "yik-yam" })) as { props: Record<string, unknown> };

  expect(mocks.listConversations).toHaveBeenNthCalledWith(1, {
    workspaceId: WORKSPACE_ID,
    actorId: "user-1",
    locationId: LOCATION_ID,
    limit: 40,
  });
  expect(mocks.listConversations).toHaveBeenNthCalledWith(2, {
    workspaceId: WORKSPACE_ID,
    actorId: "user-1",
    limit: 40,
  });
  expect((element.props.conversations as Array<{ id: string }>).map((conversation) => conversation.id)).toEqual([CHAT_ID, ALL_SCOPE_CHAT_ID]);
  expect(element.props.locationSlug).toBe("all");
  expect(element.props.activeConversationId).toBe(CHAT_ID);
});

it("re-reads the sidebar for another visible location's bookmarked thread", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const URL_SCOPE_CHAT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const OTHER_SCOPE_CHAT_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  mocks.load.mockResolvedValue(pageFixture({
    locationSlug: "yik-yam",
    query: { chat: CHAT_ID },
    ctx: {
      workspace: { id: WORKSPACE_ID, name: "Kam Man House", market: "hk" },
      locations: [primaryLocation, OTHER_LOCATION],
    },
  }));
  mocks.listConversations
    .mockResolvedValueOnce([{ id: URL_SCOPE_CHAT_ID, status: "active", locationId: LOCATION_ID }])
    .mockResolvedValueOnce([{ id: OTHER_SCOPE_CHAT_ID, status: "active", locationId: OTHER_LOCATION_ID }]);
  mocks.getConversation.mockResolvedValue({ id: CHAT_ID, status: "active", locationId: OTHER_LOCATION_ID, location_id: OTHER_LOCATION_ID });

  const element = await Page(props({ chat: CHAT_ID, location: "yik-yam" })) as { props: Record<string, unknown> };

  expect(mocks.listConversations).toHaveBeenNthCalledWith(2, {
    workspaceId: WORKSPACE_ID,
    actorId: "user-1",
    locationId: OTHER_LOCATION_ID,
    limit: 40,
  });
  const ids = (element.props.conversations as Array<{ id: string }>).map((conversation) => conversation.id);
  expect(ids).toEqual([CHAT_ID, OTHER_SCOPE_CHAT_ID]);
  expect(ids).not.toContain(URL_SCOPE_CHAT_ID);
  expect(element.props.locationSlug).toBe("tin-hau");
});

it("suppresses default chat auto-resume when the client marks a fresh chat", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const RECENT_CHAT_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  mocks.load.mockResolvedValue(pageFixture({ locationSlug: "yik-yam", query: { new: "1" } }));
  // The scope's newest chat used to be auto-resumed, which showed an old thread
  // and its briefing while the client had just started a fresh one.
  mocks.listConversations.mockResolvedValue([{ id: RECENT_CHAT_ID, status: "active", locationId: LOCATION_ID }]);

  const element = await Page(props({ location: "yik-yam", new: "1" })) as { props: Record<string, unknown> };

  expect(mocks.listMessages).not.toHaveBeenCalled();
  expect(element.props.activeConversationId).toBeNull();
  expect(element.props.locationSlug).toBe("yik-yam");
  // The sidebar still lists the scope's conversations; only the selection is fresh.
  expect((element.props.conversations as Array<{ id: string }>).map((conversation) => conversation.id)).toEqual([RECENT_CHAT_ID]);
});

it("does not fall back to a stale ?action= resume when the chat is marked fresh", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const RECENT_CHAT_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const STALE_ACTION_ID = "aaaaaaaa-1111-4111-8111-111111111111";
  mocks.load.mockResolvedValue(pageFixture({ locationSlug: "yik-yam", query: { new: "1", action: STALE_ACTION_ID } }));
  mocks.listConversations.mockResolvedValue([{ id: RECENT_CHAT_ID, status: "active", locationId: LOCATION_ID }]);

  const element = await Page(props({ location: "yik-yam", new: "1", action: STALE_ACTION_ID })) as { props: Record<string, unknown> };

  expect(mocks.listMessages).not.toHaveBeenCalled();
  expect(element.props.activeConversationId).toBeNull();
});

it("falls back to the newest accessible conversation for a stale ?chat= and canonicalises the URL", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const STALE_CHAT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const RECENT_CHAT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  mocks.load.mockResolvedValue(pageFixture({ locationSlug: "yik-yam", query: { from: "studio", chat: STALE_CHAT_ID } }));
  mocks.listConversations.mockResolvedValue([{ id: RECENT_CHAT_ID, title: "Recent", status: "active", locationId: LOCATION_ID }]);
  mocks.getConversation.mockResolvedValue(null);

  await expect(Page(props({ from: "studio", chat: STALE_CHAT_ID, location: "yik-yam" }))).rejects.toThrow(/^redirect:/);

  // A stale bookmark resumes the visible thread instead of an empty chat, and
  // the URL now names that thread so a later reload cannot drift to another one.
  expect(mocks.redirect).toHaveBeenCalledWith(
    `/en/owner/shop/conversation?from=studio&chat=${RECENT_CHAT_ID}&location=yik-yam`,
  );
  expect(mocks.listMessages).not.toHaveBeenCalled();
});

it("canonicalises a stale bookmark to the fallback conversation's branch", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const STALE_CHAT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const RECENT_CHAT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  mocks.load.mockResolvedValue(pageFixture({
    locationSlug: "yik-yam",
    query: { chat: STALE_CHAT_ID },
    ctx: {
      workspace: { id: WORKSPACE_ID, name: "Kam Man House", market: "hk" },
      locations: [primaryLocation, OTHER_LOCATION],
    },
  }));
  mocks.listConversations.mockResolvedValue([{ id: RECENT_CHAT_ID, title: "Recent", status: "active", locationId: OTHER_LOCATION_ID }]);
  mocks.getConversation.mockResolvedValue(null);

  await expect(Page(props({ chat: STALE_CHAT_ID, location: "yik-yam" }))).rejects.toThrow(/^redirect:/);

  expect(mocks.redirect).toHaveBeenCalledWith(
    `/en/owner/shop/conversation?chat=${RECENT_CHAT_ID}&location=tin-hau`,
  );
});

it("keeps an explicit fresh chat when its ?chat= bookmark is stale", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const STALE_CHAT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const RECENT_CHAT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  mocks.load.mockResolvedValue(pageFixture({ locationSlug: "yik-yam", query: { new: "1", chat: STALE_CHAT_ID } }));
  mocks.listConversations.mockResolvedValue([{ id: RECENT_CHAT_ID, status: "active", locationId: LOCATION_ID }]);
  mocks.getConversation.mockResolvedValue(null);

  const element = await Page(props({ location: "yik-yam", new: "1", chat: STALE_CHAT_ID })) as { props: Record<string, unknown> };

  expect(mocks.getConversation).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(element.props.activeConversationId).toBeNull();
  expect(mocks.listMessages).not.toHaveBeenCalled();
});

it("keeps an explicit ?ask= start when its ?chat= bookmark is stale", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const STALE_CHAT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  mocks.load.mockResolvedValue(pageFixture({ locationSlug: "yik-yam", query: { ask: "write_ig", chat: STALE_CHAT_ID } }));
  mocks.listConversations.mockResolvedValue([{ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", status: "active", locationId: LOCATION_ID }]);
  mocks.getConversation.mockResolvedValue(null);

  const element = await Page(props({ location: "yik-yam", ask: "write_ig", chat: STALE_CHAT_ID })) as { props: Record<string, unknown> };

  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(element.props.activeConversationId).toBeNull();
});

it("keeps an explicit ?action= start when its ?chat= bookmark is stale", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const STALE_CHAT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const ACTION_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  mocks.load.mockResolvedValue(pageFixture({ locationSlug: "yik-yam", query: { action: ACTION_ID, chat: STALE_CHAT_ID } }));
  mocks.listConversations.mockResolvedValue([{ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", status: "active", locationId: LOCATION_ID }]);
  mocks.getConversation.mockResolvedValue(null);

  const element = await Page(props({ location: "yik-yam", action: ACTION_ID, chat: STALE_CHAT_ID })) as { props: Record<string, unknown> };

  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(element.props.activeConversationId).toBeNull();
  expect(mocks.listMessages).not.toHaveBeenCalled();
});

it("keeps a resolvable archived bookmark open read-only instead of falling back", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  mocks.load.mockResolvedValue(pageFixture({ locationSlug: "yik-yam", query: { chat: CHAT_ID } }));
  mocks.listConversations.mockResolvedValue([{ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", status: "active", locationId: LOCATION_ID }]);
  mocks.getConversation.mockResolvedValue({ id: CHAT_ID, title: "Archived plan", status: "archived", locationId: null, location_id: null });

  const element = await Page(props({ location: "yik-yam", chat: CHAT_ID })) as { props: Record<string, unknown> };

  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(element.props.activeConversationId).toBe(CHAT_ID);
  expect(mocks.listMessages).toHaveBeenCalledWith(expect.objectContaining({ conversationId: CHAT_ID }));
  // The archived thread's workspace-wide scope is adopted for the picker.
  expect(element.props.locationSlug).toBe("all");
});

it("falls back for a stale bookmark without leaving the manager's location scope", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const STALE_CHAT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const RECENT_CHAT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const manager = { ...membership, role: "manager" as const, locationScope: [LOCATION_ID], workspaceSlug: "shop" };
  mocks.load.mockResolvedValue(pageFixture({
    membership: manager,
    locationSlug: "yik-yam",
    query: { chat: STALE_CHAT_ID },
    ctx: {
      workspace: { id: WORKSPACE_ID, name: "Kam Man House", market: "hk" },
      locations: [primaryLocation, OTHER_LOCATION],
    },
  }));
  mocks.listConversations.mockResolvedValue([{ id: RECENT_CHAT_ID, status: "active", locationId: LOCATION_ID, location_id: LOCATION_ID }]);
  mocks.getConversation.mockResolvedValue(null);

  await expect(Page(props({ chat: STALE_CHAT_ID, location: "yik-yam" }))).rejects.toThrow(/^redirect:/);

  expect(mocks.listConversations).toHaveBeenCalledWith(expect.objectContaining({ locationIds: [LOCATION_ID] }));
  expect(mocks.redirect).toHaveBeenCalledWith(
    `/en/owner/shop/conversation?chat=${RECENT_CHAT_ID}&location=yik-yam`,
  );
});

it("shows an empty chat without redirecting when a stale bookmark has no accessible history", async () => {
  vi.stubEnv("CONVERSATION_HOME_ENABLED", "true");
  vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true");
  const STALE_CHAT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  mocks.load.mockResolvedValue(pageFixture({ locationSlug: "yik-yam", query: { chat: STALE_CHAT_ID } }));
  mocks.listConversations.mockResolvedValue([]);
  mocks.getConversation.mockResolvedValue(null);

  const element = await Page(props({ location: "yik-yam", chat: STALE_CHAT_ID })) as { props: Record<string, unknown> };

  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(element.props.activeConversationId).toBeNull();
});
