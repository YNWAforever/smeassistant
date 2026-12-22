// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StudioDraftProvider } from "@/components/studio/draft-session";
import { localized } from "@/lib/domain";
import { studioText } from "@/lib/studio/copy";
import type { OwnerPageProps } from "@/lib/workspace/page-context";
import Page from "./page";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => router,
}));
vi.mock("@/lib/workspace/page-context", () => ({ loadOwnerPage: async ({ searchParams }: OwnerPageProps) => ({
  locale: "en", workspaceSlug: "shop", query: await searchParams, locationSlug: "all",
  ctx: { workspace: { id: workspaceId, name: "Shop", market: "hk" }, locations: [] },
  membership: { workspaceId, userId: "actor", role: "owner", locationScope: null },
}) }));
vi.mock("@/lib/repositories/studio", async original => ({
  ...await original<typeof import("@/lib/repositories/studio")>(),
  studioRepository: () => ({
    getConversation: async () => chat,
    listConversations: async () => [chat],
    listMessages: async () => [
      { id: "msg1", seq: 1, conversation_id: chat.id, author_id: "actor", role: "user", content: "Private chat text",
        parts: [{ kind: "text", text: "Private chat text" }], created_at: now },
      { id: "msg2", seq: 2, conversation_id: chat.id, author_id: "actor", role: "user", content: "Promotion",
        parts: [{ kind: "campaign", requestId: query.review, actionId, runId }], created_at: now },
    ],
  }),
}));
vi.mock("@/lib/studio/context", () => ({ buildStudioBriefing: async () => null }));
vi.mock("@/lib/studio/campaign-inputs", () => ({ loadStudioCampaignInputs: async () => null }));
vi.mock("@/lib/repositories/studio-campaign-state", () => ({ readCampaignStates: async () => [] }));
vi.mock("@/lib/workspace/action-detail-props", () => ({ loadCampaignReview: async () => ({
  locale: "en", workspaceSlug: "shop", workspaceId, timezone: "Asia/Hong_Kong", location: "all", locations: [],
  inScope: true, role: "owner", initialVersionId: query.version, auditRows: [], approvedAssets: [],
  offer: { title: "Private offer", status: "confirmed", revision: 1, validFrom: "2026-12-01", validUntil: "2026-12-31" },
  detail: {
    action: { id: actionId, templateKey: "offer-google-post", delivery: "export", measurementState: "not_eligible",
      location: { id: null, slug: "all", name: localized("All shops", "所有分店") },
      evidence: { source: "Google Business Profile", observedAt: now, detail: localized("Tea", "茶") } },
    offerId: "offer", runs: [], measurements: [], scanInputs: [], businessContext: [], faqQuestions: [],
    versions: [{ id: query.version, action_id: actionId, version_no: 2, body: "Private review text", created_at: now,
      approval_state: "draft", offerRevision: 1, agentNotes: [], guardrails: [] }],
  },
}) }));

const now = "2026-12-10T09:00:00Z";
const workspaceId = "10000000-1111-4111-8111-111111111111";
const actionId = "20000000-2222-4222-8222-222222222222";
const runId = "30000000-3333-4333-8333-333333333333";
const chat = {
  id: "40000000-4444-4444-8444-444444444444", workspace_id: workspaceId, created_by: "actor",
  location_id: null, status: "active", title: "Saved chat", access_role: "owner", created_at: now, updated_at: now, last_message_at: now,
};
const query = { location: "all", chat: chat.id, review: "50000000-5555-4555-8555-555555555555", version: "60000000-6666-4666-8666-666666666666" };
const t = studioText("en");
const forbidden = () => Response.json({ error: "forbidden" }, { status: 403 });

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  for (const flag of ["CONVERSATION_HOME_ENABLED", "CONVERSATION_STUDIO_ENABLED", "STUDIO_CAMPAIGN_ENABLED", "OFFER_PROMOTIONS_ENABLED"]) vi.stubEnv(flag, "true");
  vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", workspaceId);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

async function workspace(review: boolean) {
  const params = review ? query : { location: "all", chat: chat.id };
  window.history.replaceState(null, "", `/en/owner/shop/conversation?${new URLSearchParams(params)}`);
  const page = await Page({ params: Promise.resolve({ locale: "en", workspaceSlug: "shop" }), searchParams: Promise.resolve(params) });
  return <StudioDraftProvider locale="en" workspaceSlug="shop">{page}</StudioDraftProvider>;
}

async function openReview() {
  const status = Promise.withResolvers<Response>();
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "HEAD" && url.startsWith("/api/studio/conversations?workspaceId=")) {
      return new Response(null, { status: 204 });
    }
    if (url.includes("/campaigns?")) return status.promise;
    if (url === `/api/versions/${query.version}/approve`) return forbidden();
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetch);
  const view = render(await workspace(false));
  fireEvent.change(screen.getByLabelText(t.composer.label), { target: { value: "Unsent chat draft" } });
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  fetch.mockClear();
  view.rerender(await workspace(true));
  await screen.findByDisplayValue("Private review text", {}, { timeout: 4_000 });
  expect(screen.getByText("Private chat text")).toBeInTheDocument();
  expect(fetch.mock.calls.some(([url]) => url.includes("/campaigns?"))).toBe(true);
  expect(screen.getByDisplayValue("Unsent chat draft")).toBeInTheDocument();
  return { view, status };
}

it.each(["chat", "review"])("clears both surfaces and their drafts when the %s loses access", async source => {
  const { view, status } = await openReview();
  if (source === "chat") {
    fireEvent.click(screen.getByRole("button", { name: "Edit text" }));
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "Unsaved review edit" } });
    await act(async () => { status.resolve(forbidden()); });
  } else {
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve version 2" })); });
  }
  expect(screen.queryByText("Private chat text")).toBeNull();
  expect(screen.queryByText("Private offer")).toBeNull();
  expect(document.querySelector("textarea")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("link", { name: "Open task" })).toBeNull();
  expect(screen.getByText(t.errors.not_found)).toBeVisible();
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  // A stale server response for the same member and chat cannot restore either surface.
  view.rerender(await workspace(true));
  expect(document.querySelector("textarea")).toBeNull();
  expect(screen.queryByText("Private chat text")).toBeNull();
  expect(screen.queryByRole("link", { name: "Open task" })).toBeNull();
});

it("keeps the unsent chat draft on ordinary review dismissal", async () => {
  const { view } = await openReview();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(router.replace).toHaveBeenCalledWith(expect.stringContaining("#studio-campaign-"), { scroll: false });
  view.rerender(await workspace(false));
  expect(screen.getByLabelText(t.composer.label)).toHaveValue("Unsent chat draft");
});
