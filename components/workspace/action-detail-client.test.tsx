// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Two render harnesses live in this file, deliberately:
//   render()     -- renderToStaticMarkup, for asserting server-rendered markup.
//                   Cannot fire events.
//   mount()      -- @testing-library/react, for interaction tests that click.
// Extend the one that matches what you are asserting; reaching for render()
// and then wanting fireEvent is the mistake this note exists to prevent.
import { StudioDraftProvider } from "@/components/studio/draft-session";
import { renderToStaticMarkup } from "react-dom/server";
import { act, cleanup, fireEvent, render as renderLive, screen, within } from "@testing-library/react";

// The page and sticky bar deliberately repeat the current step's primary.
// The Kinnso handoff is a link after one-chat convergence; it renders as a
// disabled button only while unsaved edits block the handoff.
function pageButton(name: string | RegExp) {
  return screen.queryAllByRole("button", { name })[0] ?? screen.getAllByRole("link", { name })[0];
}
function editSavedDraft() {
  const change = screen.queryAllByRole("button", { name: /^(Change the draft|唔啱，改返|不合適，修改草稿)$/ })[0];
  if (change) fireEvent.click(change);
}
function openWhy() {
  const why = document.querySelector<HTMLDetailsElement>("details.owner-workflow-disclosure");
  if (why && !why.open) fireEvent.click(why.querySelector("summary")!);
}
async function confirmSavedVersion(name: string) {
  fireEvent.click(pageButton(name));
  const dialog = screen.getByRole("dialog");
  await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name })); });
}

const clientMocks = vi.hoisted(() => ({
  markApplied: vi.fn(), retractApplied: vi.fn(), runAction: vi.fn(), approveVersion: vi.fn(), exportVersion: vi.fn(),
  checkExportReceipt: vi.fn(async (_versionId: string, _mode: string) => ({
    ok: true as const,
    data: null as null | {
      deliveryId: string; counted: boolean; receiptCounted?: boolean;
      usage: { period: string; approved_deliveries: number; allowance: number | null } | null;
    },
  })),
  recordCopyFollowUp: vi.fn(), saveBrandFacts: vi.fn(), saveAssistantVersion: vi.fn(),
}));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
const toastMocks = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), message: vi.fn() }));

vi.mock("@/lib/workspace/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  markApplied: clientMocks.markApplied,
  retractApplied: clientMocks.retractApplied,
  runAction: clientMocks.runAction,
  approveVersion: clientMocks.approveVersion,
  exportVersion: clientMocks.exportVersion,
  checkExportReceipt: clientMocks.checkExportReceipt,
  recordCopyFollowUp: clientMocks.recordCopyFollowUp,
  saveBrandFacts: clientMocks.saveBrandFacts,
  saveAssistantVersion: clientMocks.saveAssistantVersion,
}));
vi.mock("sonner", () => ({ toast: toastMocks }));
const downloadMocks = vi.hoisted(() => ({ beginClipboardWrite: vi.fn(), copyToClipboard: vi.fn(async (_text: string): Promise<boolean> => true), downloadText: vi.fn() }));
vi.mock("@/lib/download", () => downloadMocks);

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/en/owner/kam-man-house/actions/act-1",
  useSearchParams: () => new URLSearchParams(),
}));

import { ActionDetailClient, ownerInputPatch, type OfferCardData } from "@/components/workspace/action-detail-client";
import { CampaignReview } from "@/components/studio/campaign-review";
import type { OwnerCheckContext } from "@/lib/workspace/owner-review-check";
import { copy } from "@/lib/copy";
import { getMessages } from "@/lib/i18n";
import { localized } from "@/lib/domain";
import type { ActionOverview } from "@/lib/workspace/overview";
import type { ActionDetail, AuditEventRow } from "@/lib/workspace/queries-pages";
import { TEMPLATES, templateByKey, type TemplateKey } from "@/lib/workspace/templates";

const CHECKLIST_TEMPLATES = TEMPLATES.filter((t) => t.delivery === "checklist");
const AGENT_TEMPLATES = TEMPLATES.filter((t) => t.agentKey !== null);

function overview(templateKey: TemplateKey): ActionOverview {
  const template = templateByKey(templateKey);
  return {
    id: "act-1",
    templateKey,
    capability: template.capability,
    delivery: template.delivery,
    location: { id: "loc-1", slug: "yik-yam", name: localized("Yik Yam", "益欣") },
    title: localized("Action title", "行動標題"),
    summary: localized("Action summary", "行動摘要"),
    evidence: {
      factType: "Observed",
      source: "Google Business Profile",
      value: "18%",
      detail: localized("Response rate fell to 18%", "回覆率降至 18%"),
      observedAt: "2026-09-01T10:00:00Z",
      freshness: localized("Updated 2 days ago", "2 日前更新"),
    },
    priority: "high",
    priorityFactors: [],
    effortMinutes: template.effortMinutes,
    requiredInputs: template.requiredInputs,
    missingInputs: [],
    blockingInputs: [],
    actionState: "recommended",
    runState: "queued",
    approvalState: "draft",
    deliveryState: "not_requested",
    measurementState: "not_eligible",
    applied: false,
    appliedOn: null,
    verified: false,
    verifiedOn: null,
    displayPhase: localized("Recommended", "建議"),
    displayPhaseKey: "recommended",
    createdAt: "2026-09-01T10:00:00Z",
    updatedAt: "2026-09-02T10:00:00Z",
  };
}

function detail(templateKey: TemplateKey, measurements: ActionDetail["measurements"] = []): ActionDetail {
  return { action: overview(templateKey), offerId: null, versions: [], runs: [], measurements, scanInputs: [], businessContext: [], faqQuestions: [] };
}

function versionRow(overrides: Partial<ActionDetail["versions"][number]> & { id: string; version_no: number; approval_state: ActionDetail["versions"][number]["approval_state"] }): ActionDetail["versions"][number] {
  return {
    action_id: "act-1",
    body: "draft body",
    alt_text: null,
    author_type: "agent",
    author_user_id: null,
    delivery_state: "not_requested",
    approved_at: null,
    reviewer_comment: null,
    created_at: "2026-09-01T10:00:00Z",
    first_exported_at: null,
    origin: "agent_run",
    agentKey: null,
    checked: false,
    guardrails: [],
    agentNotes: [],
    acceptanceCriteria: [],
    offerRevision: null,
    ...overrides,
  };
}

function render(templateKey: TemplateKey, measurements: ActionDetail["measurements"] = [], embedded = false, studioHandoff = false, studioHref: string | null = null) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(
    <ActionDetailClient
      locale="en"
      workspaceSlug="kam-man-house"
      workspaceId="ws-1"
      timezone="Asia/Hong_Kong"
      role="owner"
      inScope
      location="yik-yam"
      detail={detail(templateKey, measurements)}
      auditRows={[]}
      locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
      approvedAssets={[]}
      embedded={embedded}
      studioHandoff={studioHandoff}
      studioHref={studioHref}
    />,
  );
  return root;
}

it("shows the Studio edit/approve handoff banner only when arriving from a saved Studio draft", () => {
  const withBanner = render("review-response", [], false, true);
  expect(withBanner.querySelector('[data-testid="studio-handoff-banner"]')).not.toBeNull();
  expect(withBanner.textContent).toContain("Kinnso draft saved");
  expect(withBanner.textContent).toContain("Back to Kinnso");
  expect(render("review-response").querySelector('[data-testid="studio-handoff-banner"]')).toBeNull();
});

it("links editors to the Studio focused on this action, but not from the side panel", () => {
  const studioHref = "/en/owner/kam-man-house/conversation?location=yik-yam&action=act-1";
  const linked = render("review-response", [], false, false, studioHref);
  const link = linked.querySelector<HTMLAnchorElement>('a[href*="/conversation"]:not([href*="ask="])');
  expect(link?.getAttribute("href")).toBe(studioHref);
  expect(link?.textContent?.trim()).toBe("Ask Kinnso");
  expect(render("review-response").querySelector('a[href*="/conversation"]:not([href*="ask="])')).toBeNull();
  expect(render("review-response", [], true, false, studioHref).querySelector('a[href*="/conversation"]:not([href*="ask="])')).toBeNull();
});

it("drops the Back to actions link in the side panel, where Close keeps the queue's filters", () => {
  expect(render("review-response").textContent).toContain("Back to Tasks");
  const panel = render("review-response", [], true);
  expect(panel.textContent).not.toContain("Back to Tasks");
  expect(panel.querySelector("h1")).toBeNull();
});

function verificationMarkup(value: ActionDetail, auditRows: AuditEventRow[] = [], locale: "en" | "zh-HK" | "zh-TW" = "en", ownerCheck?: OwnerCheckContext) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(
    <ActionDetailClient locale={locale} workspaceSlug="kam-man-house" workspaceId="ws-1"
      timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value}
      auditRows={auditRows} locations={[]} approvedAssets={[]} ownerCheck={ownerCheck} />,
  );
  return root;
}

const checklistCopy = copy.en.workspace.checklist;
const appliedCopy = getMessages("en").applied;

describe("focused draft review", () => {
  it("keeps missing facts on Edit even when a saved draft exists, without a trip to Shop", () => {
    const value = detail("ig-bio");
    value.action.actionState = "needs_input";
    value.action.missingInputs = ["brand_voice", "approved_claim", "opening_hours", "asset_or_text_only"];
    value.versions = [versionRow({ id: "v1", version_no: 1, approval_state: "draft" })];
    const root = verificationMarkup(value, [], "zh-HK");
    for (const key of ["brand_voice", "approved_claim", "opening_hours", "asset_or_text_only"]) {
      expect(root.querySelector(`#input-${key}`)).not.toBeNull();
    }
    expect(root.querySelector('[aria-current="step"]')?.textContent).toContain("改稿");
    expect(root.querySelector(".approval-panel")).toBeNull();
    expect(root.querySelector('form a[href$="/business/assets"]')).toBeNull();
  });

  it("keeps viewer on the same draft with a one-line note and an Ask owner primary", () => {
    const value = detail("review-response");
    value.versions = [versionRow({ id: "v1", version_no: 1, approval_state: "draft" })];
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(<ActionDetailClient locale="zh-HK" workspaceSlug="kam-man-house" workspaceId="ws-1" timezone="Asia/Hong_Kong" role="viewer" inScope location="yik-yam" detail={value} auditRows={[]} locations={[]} approvedAssets={[]} />);
    expect(root.querySelector("h1")).not.toBeNull();
    expect(root.querySelector(".role-notice")?.textContent).toBe("你睇到，改要問店主。");
    expect(root.querySelector(".approval-panel button")?.textContent).toBe("問店主改");
    expect(root.querySelector(".approval-panel button")?.hasAttribute("disabled")).toBe(true);
    expect(root.querySelector(".action-detail-header [role=combobox]")).toBeNull();
  });
  it("offers version-bound owner checks after a review reply was applied, without claiming independent verification", () => {
    const value = detail("review-response");
    value.action.applied = true;
    value.action.actionState = "completed";
    value.versions = [versionRow({ id: "version-2", version_no: 2, approval_state: "approved" })];
    const root = verificationMarkup(value);
    expect(root.querySelector(".owner-review-check")).not.toBeNull();
    expect(root.querySelector(".action-verification-result")?.textContent).toContain("Current sources cannot verify");
    expect(root.querySelector(".owner-review-check")?.textContent).toContain("Owner check");
  });
  it("advances the next step after an owner check while retaining unknown independent verification", () => {
    const value = detail("review-response");
    value.action.applied = true;
    value.versions = [versionRow({ id: "v2", version_no: 2, approval_state: "approved" })];
    const context: OwnerCheckContext = { appliedVersionIds: ["v2"], records: [{ id: "6", versionId: "v2", decision: "checked",
      reviewReference: "Synthetic review", note: "", evidenceAssetId: null, evidenceLabel: null, previousId: null,
      recordedAt: "2026-10-19T00:00:00Z", independent: false }] };
    const root = verificationMarkup(value, [], "en", context);
    expect(root.querySelector(".action-verification-result")?.textContent).toContain("Nothing more to do here.");
    expect(root.querySelector(".action-verification-result")?.textContent).toContain("Current sources cannot verify");
  });
  it("retains owner check history after the applied mark is withdrawn", () => {
    const value = detail("review-response");
    value.versions = [versionRow({ id: "v2", version_no: 2, approval_state: "approved" })];
    const context: OwnerCheckContext = { appliedVersionIds: [], records: [{ id: "6", versionId: "v2", decision: "checked",
      reviewReference: "Synthetic review", note: "Historical statement", evidenceAssetId: null, evidenceLabel: null,
      previousId: null, recordedAt: "2026-10-19T00:00:00Z", independent: false }] };
    const root = verificationMarkup(value, [], "en", context);
    expect(root.querySelector(".owner-review-check")?.textContent).toContain("Historical statement");
    expect(root.querySelector(".owner-review-check")?.textContent).toContain("no active applied statement");
  });
  it("keeps the lifecycle available on demand without putting it ahead of the editor", () => {
    const root = render("review-response");
    const disclosure = root.querySelector(".provenance-chain")?.closest("details");
    expect(disclosure).not.toBeNull();
    expect(disclosure?.hasAttribute("open")).toBe(false);
    expect(disclosure?.querySelector(".workflow-state-layout")).not.toBeNull();
    expect(root.querySelector(".draft-editor-card")?.closest("details")).toBeNull();
    expect(root.querySelector("[data-testid=owner-steps]")?.closest("details")).toBeNull();
  });

  it("shows only saved text and confirmation controls at the confirm step", () => {
    const draft = detail("review-response");
    draft.versions = [versionRow({ id: "v1", version_no: 1, approval_state: "draft" })];
    const root = verificationMarkup(draft, [], "zh-HK");
    expect(root.querySelector("#draft-content")?.hasAttribute("readonly")).toBe(true);
    expect(root.querySelector(".draft-editor-card > .draft-editor-actions")).toBeNull();
    expect(root.querySelector(".delivery-card")).toBeNull();
    expect(root.querySelector(".approval-panel")?.textContent).toContain("確認呢一版");
    expect(root.querySelector(".approval-panel")?.textContent).toContain("唔啱，改返");
    expect(root.querySelector('[role="tab"][data-state]')?.textContent).not.toContain("來源證據");
  });

  it("reads 改稿 → 確認 → 複製文字 for a saved zh-HK draft and does not use that path for a checklist", () => {
    const draft = detail("review-response");
    draft.versions = [versionRow({ id: "v1", version_no: 1, approval_state: "draft" })];
    const root = verificationMarkup(draft, [], "zh-HK");
    const steps = root.querySelector("[data-testid=owner-steps]");
    expect(steps?.textContent).toContain("改稿");
    expect(steps?.textContent).toContain("→");
    expect(steps?.textContent).toContain("確認");
    expect(steps?.textContent).toContain("複製文字");
    expect(steps?.querySelector('[aria-current="step"]')?.textContent).toContain("確認");
    expect(root.querySelector("#draft-content")?.hasAttribute("readonly")).toBe(true);
    expect(root.querySelector(".approval-panel")?.textContent).toContain("確認");
    expect(root.querySelector(".delivery-card")).toBeNull();
    expect([...root.querySelectorAll("[role=tab]")].map((tab) => tab.textContent).join(" ")).not.toContain("流程狀態");
    expect(verificationMarkup(detail(CHECKLIST_TEMPLATES[0].key), [], "zh-HK").querySelector("[data-testid=owner-steps]")).toBeNull();
  });

  it("does not promise that a routine scan can verify a specific Google review reply", () => {
    const value = detail("review-response");
    value.action.applied = true;
    value.action.actionState = "completed";
    value.action.displayPhase = localized("Applied (reported)", "已套用（店主回報）");
    value.action.displayPhaseKey = "applied";
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(
      <ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1"
        timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value}
        auditRows={[]} locations={[]} approvedAssets={[]} />,
    );
    expect(root.textContent).toContain("Current sources cannot verify this specific Google review reply.");
    expect(root.querySelector(".action-verification-result")?.textContent).toContain("Check the reply in Google");
    expect(root.querySelector(".action-detail-badges")?.closest("details")).not.toBeNull();
    expect(root.querySelector(".action-detail-badges")?.textContent).toContain("Applied (reported)");
  });

  it.each([
    ["verified", "Matching external change observed"],
    ["not_yet", "No matching change observed yet"],
    ["source_unavailable", "Unable to verify with current evidence"],
  ] as const)("shows the recorded %s outcome without inferring business results", (outcome, expected) => {
    const value = detail("visibility-content");
    value.action.applied = true;
    value.action.actionState = "completed";
    value.action.verified = outcome === "verified";
    value.action.verifiedOn = outcome === "verified" ? "2026-10-18T02:00:00Z" : null;
    const root = verificationMarkup(value, [{
      id: 1, workspace_id: "ws-1", location_id: "loc-1", actor_type: "scanner",
      actor_id: null, event: "action.verification_checked", entity_type: "action",
      entity_id: "act-1", created_at: "2026-10-18T02:00:00Z",
      payload: { verification: {
        outcome, checkedAt: "2026-10-18T02:00:00Z", sourceUrl: "https://source.example.test/faq",
        checks: ["faq_schema"],
      } },
    }]);
    const panel = root.querySelector(".action-verification-result");
    expect(panel?.textContent).toContain(expected);
    expect(panel?.textContent).toContain("18 Oct 2026");
    expect(panel?.querySelector('a[href="https://source.example.test/faq"]')).not.toBeNull();
    expect(panel?.textContent).toContain("It does not prove business results.");
    expect(value.action.actionState).toBe("completed");
  });

  it.each(["zh-HK", "zh-TW"] as const)("%s explains the exact-review verification limit", (locale) => {
    const value = detail("review-response");
    value.action.applied = true;
    const root = verificationMarkup(value, [], locale);
    expect(root.textContent).toContain("目前來源無法核實這則 Google 評論的指定回覆。");
    expect(root.querySelector(".action-verification-result")?.textContent).toContain("到 Google 核對回覆");
  });

  it("keeps another workspace's verification receipt and source out of the action", () => {
    const value = detail("visibility-content");
    value.action.applied = true;
    const root = verificationMarkup(value, [{
      id: 2, workspace_id: "foreign-workspace", location_id: "loc-1", actor_type: "scanner",
      actor_id: null, event: "action.verification_checked", entity_type: "action",
      entity_id: "act-1", created_at: "2026-10-18T03:00:00Z",
      payload: { verification: {
        outcome: "verified", checkedAt: "2026-10-18T03:00:00Z", sourceUrl: "https://private.example.test/",
      } },
    }]);
    expect(root.textContent).not.toContain("private.example.test");
    expect(root.textContent).not.toContain("Matching external change observed");
  });

  it("keeps an externally verified lifecycle ahead of its historical approval", () => {
    const value = detail("visibility-content");
    value.action.verified = true;
    value.action.actionState = "completed";
    value.action.displayPhase = localized("Verified external change", "外部變更已驗證");
    value.action.displayPhaseKey = "verified";
    value.versions = [versionRow({ id: "ver-2", version_no: 2, approval_state: "approved" })];
    const root = verificationMarkup(value);
    expect(root.querySelector(".action-verification-result")?.textContent).toContain("Matching external change observed");
    expect(root.querySelector(".action-verification-result")?.textContent).toContain("Review business results separately");
    expect(root.querySelector(".version-approval-record")?.textContent).toContain("Version 2 approved");
  });

  it("links a proven recurrence back to the completed work in the same workspace", () => {
    const value = detail("review-response");
    value.action.evidence.followUpOfActionId = "11111111-2222-4333-8444-555555555555";
    const root = verificationMarkup(value);
    const link = root.querySelector('a[href="/en/owner/kam-man-house/actions/11111111-2222-4333-8444-555555555555?location=yik-yam"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toContain("Follow-up to completed work");
  });
});

describe("Studio campaign review", () => {
  const write = vi.fn<typeof fetch>();
  const original = versionRow({ id: "v2", version_no: 2, body: "Afternoon tea", approval_state: "draft",
    offerRevision: 2, agentNotes: ["Check opening days"] });
  const edit = versionRow({ id: "v3", version_no: 3, body: "Tea for two", approval_state: "draft",
    offerRevision: 2, author_type: "user", origin: "manual" });
  const old = versionRow({ id: "v1", version_no: 1, approval_state: "approved", body: "Older approved tea" });
  function campaign(version = original) {
    return {
      campaignReview: true, embedded: true, locale: "en" as const, workspaceSlug: "shop", workspaceId: "ws",
      timezone: "Asia/Hong_Kong", role: "owner" as const, inScope: true, location: "central",
      detail: { ...detail("offer-instagram-post"), offerId: "offer", versions: [version] },
      campaignHistory: version.id === edit.id ? [edit, original, old] : [original, old],
      initialVersionId: version.id, auditRows: [], locations: [], approvedAssets: [], offersEnabled: true,
      offer: { title: "Tea", terms: "Dine in only", status: "confirmed" as const, priceText: "HK$80",
        validFrom: "2026-12-01", validUntil: "2026-12-31", revision: 2, expired: false },
    };
  }
  beforeEach(() => {
    vi.clearAllMocks();
    write.mockReset();
    write.mockImplementation(async (input, init) => {
      if (init?.method === "HEAD" && String(input).startsWith("/api/studio/conversations?workspaceId=")) {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch ${String(input)} ${init?.method ?? "GET"}`);
    });
    vi.stubGlobal("fetch", write);
    clientMocks.approveVersion.mockReset();
    clientMocks.exportVersion.mockReset();
    clientMocks.recordCopyFollowUp.mockResolvedValue({ ok: true, data: { id: "record" } });
    clientMocks.checkExportReceipt.mockReset().mockResolvedValue({ ok: true, data: null });
    downloadMocks.copyToClipboard.mockResolvedValue(true);
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  function overlay() {
    return <><article id="studio-campaign-request" tabIndex={-1} />
      <CampaignReview locale="en" workspaceSlug="shop" workspaceId="ws" userId="owner" locationSlug="central" conversationId="chat"
        requestId="request" review={campaign()} /></>;
  }

  it("counts the UAT lunch caption by Unicode code point in review and after editing", async () => {
    const body = "今日晏晝食咩好？😋平日限定午市套餐：自選主菜一款、餐湯及飲品各一份，HK$88。2026年12月14日至2027年1月12日。只限星期一至五午市堂食，每人限享一份，不可與其他優惠同時使用。歡迎親臨門市向店員查詢。🍽️#午市套餐#中西區#午餐";
    const data = campaign({ ...original, body });
    renderLive(<CampaignReview locale="en" workspaceSlug="shop" workspaceId="ws" userId="owner" locationSlug="central" conversationId="chat"
      requestId="request" review={data} />);
    expect(await screen.findByText("120 characters")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Edit text" }));
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: body + "😋" } });
    expect(screen.getByText("121 characters")).toBeVisible();
  });

  it("translates saved technical notes in review", async () => {
    const data = campaign({ ...original, agentNotes: ["No photo_alt_text was supplied, so no alt_text is included.", "Check opening days"] });
    renderLive(<CampaignReview locale="en" workspaceSlug="shop" workspaceId="ws" userId="owner" locationSlug="central" conversationId="chat"
      requestId="request" review={data} />);
    await screen.findByText("Check opening days");
    expect(screen.queryByText(/alt_text/)).toBeNull();
    expect(screen.getByText(/photo/i)).toBeVisible();
  });

  it("traps focus, guards unsaved edits and returns to the originating chat and card", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const view = renderLive(overlay());
    const card = document.getElementById("studio-campaign-request")!;
    expect(card).toHaveAttribute("inert");
    const close = screen.getByRole("button", { name: "Close" });
    expect(close).toHaveFocus();
    expect(await screen.findByRole("link", { name: "Open task" })).toHaveAttribute("href",
      "/en/owner/shop/actions/act-1?location=central&chat=chat&from=studio&version=v2");
    fireEvent.click(await screen.findByRole("button", { name: "Edit text" }));
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "Keep this text" } });
    const current = window.location.href;
    window.history.replaceState({}, "", "/en/owner/shop/conversation?chat=chat");
    fireEvent(window, new PopStateEvent("popstate"));
    expect(window.location.href).toBe(current);
    expect(JSON.stringify(window.history.state)).not.toContain("Keep this text");
    expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(false);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(close);
    fireEvent.click(screen.getByRole("link", { name: "Open task" }));
    expect(confirm).toHaveBeenCalledTimes(4);
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Draft")).toHaveValue("Keep this text");
    confirm.mockReturnValue(true);
    fireEvent.click(close);
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(
      "/en/owner/shop/conversation?location=central&chat=chat#studio-campaign-request", { scroll: false });
    view.rerender(<article id="studio-campaign-request" tabIndex={-1} />);
    expect(card).not.toHaveAttribute("inert");
    expect(card).toHaveFocus();
  });

  it("refreshes the review target only after the server accepts the new version", async () => {
    renderLive(overlay());
    fireEvent.click(await screen.findByRole("button", { name: "Edit text" }));
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: edit.body } });
    write.mockResolvedValueOnce(Response.json({ versionId: "v3", versionNo: 3 }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save my edits" })); });
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(
      "/en/owner/shop/conversation?location=central&chat=chat&review=request&version=v3", { scroll: false });
    expect(screen.getByLabelText("Draft")).toBeDisabled();
    expect(screen.queryByRole("button", { name: /approve|copy|download/i })).toBeNull();
  });

  it("clears the panel after a revoked approval response and refreshes permissions", async () => {
    clientMocks.approveVersion.mockResolvedValueOnce({ ok: false, status: 403, error: "forbidden" });
    renderLive(overlay());
    const approve = await screen.findByRole("button", { name: "Approve version 2" });
    await act(async () => { fireEvent.click(approve); });
    expect(screen.queryByLabelText("Draft")).toBeNull();
    expect(screen.queryByText("Dine in only")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open task" })).toBeNull();
    expect(router.refresh).toHaveBeenCalled();
  });

  it("shows warnings and terms, approves only v2 and never substitutes an older approval from history", async () => {
    clientMocks.approveVersion.mockResolvedValueOnce({ ok: true, data: { idempotent: false } });
    renderLive(<ActionDetailClient {...campaign()} />);
    expect(screen.getByLabelText("Draft")).toHaveValue("Afternoon tea");
    expect(screen.getByRole("heading", { name: "Version 2" })).toBeVisible();
    expect(screen.queryByText("Generated by agent")).toBeNull();
    expect(screen.queryByText("Revision")).toBeNull();
    expect(screen.getAllByText("Draft")).toHaveLength(1);
    expect(screen.getByText("Dine in only")).toBeVisible();
    expect(screen.getByText("Check opening days")).toBeVisible();
    expect(screen.queryByRole("button", { name: /copy|download|publish/i })).toBeNull();
    fireEvent.click(screen.getByText(copy.en.action.tabs.history));
    expect(screen.getByText(/Version 1/)).toBeVisible();
    expect(screen.getByText(/Version 2.*Generated by agent.*Draft/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Version 1/ })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve version 2" })); });
    expect(clientMocks.approveVersion).toHaveBeenCalledExactlyOnceWith("v2", undefined);
    expect(clientMocks.exportVersion).not.toHaveBeenCalled();
    expect(clientMocks.saveAssistantVersion).not.toHaveBeenCalled();
  });

  it("a dirty edit cannot be approved and manual v3 is attributed to the member", async () => {
    const onSaved = vi.fn();
    const view = renderLive(<ActionDetailClient {...campaign()} reviewActions={{ onSaved }} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit text" }));
    expect(screen.queryByRole("button", { name: /write a new draft|profile|post|generate/i })).toBeNull();
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: edit.body } });
    expect(screen.queryByRole("button", { name: /approve|download|copy/i })).toBeNull();
    write.mockResolvedValueOnce(Response.json({ versionId: "v3", versionNo: 3 }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save my edits" })); });
    expect(write).toHaveBeenCalledExactlyOnceWith("/api/actions/act-1/versions", expect.objectContaining({ method: "POST" }));
    expect(JSON.parse(String(write.mock.calls[0][1]?.body))).toEqual({ body: edit.body, base_version_id: "v2" });
    expect(onSaved).toHaveBeenCalledExactlyOnceWith("v3");
    expect(clientMocks.saveAssistantVersion).not.toHaveBeenCalled();
    expect(clientMocks.approveVersion).not.toHaveBeenCalled();
    view.rerender(<ActionDetailClient {...campaign(edit)} />);
    expect(screen.getByLabelText("Draft")).toHaveValue("Tea for two");
    expect(screen.getByRole("button", { name: "Approve version 3" })).toBeEnabled();
    fireEvent.click(screen.getByText(copy.en.action.tabs.history));
    expect(screen.getByText(/Version 3.*Edited by a member/)).toBeVisible();
  });

  it("shows any attached alt text under review without including it in the text download", async () => {
    const version = { ...original, alt_text: "Two cups", approval_state: "approved" as const };
    renderLive(<ActionDetailClient {...campaign(version)} />);
    expect(screen.getByText("Two cups")).toBeVisible();
    clientMocks.exportVersion.mockResolvedValueOnce({ ok: true, data: { counted: false, usage: { approved_deliveries: 3, allowance: null } } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Download text" })); });
    expect(downloadMocks.downloadText).toHaveBeenCalledExactlyOnceWith("offer-instagram-post-v2.txt", original.body);
  });

  it("shows corrections for a conflicting offer and keeps the exact member edit available", async () => {
    clientMocks.approveVersion.mockResolvedValueOnce({ ok: false, status: 409, error: "offer_conflict" });
    renderLive(<ActionDetailClient {...campaign(edit)} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve version 3" })); });
    expect(screen.getByRole("alert")).toHaveTextContent(/price.*dates.*prohibited/i);
    expect(screen.getByRole("link", { name: /open offers/i })).toHaveAttribute("href", "/en/owner/shop/actions/new?mode=offer&location=central");
    expect(screen.getByRole("button", { name: "Approve version 3" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Edit text" }));
    expect(screen.getByLabelText("Draft")).toHaveValue(edit.body);
  });

  it("stale or revoked scope prevents a decision, with no retained editor or fallback version", () => {
    const props = campaign();
    const view = renderLive(<ActionDetailClient {...props} offer={{ ...props.offer, revision: 3 }} />);
    expect(screen.queryByRole("button", { name: /approve/i })?.matches(":enabled")).not.toBe(true);
    for (const change of [{ inScope: false }, { role: "viewer" as const }, { initialVersionId: null }, { initialVersionId: "missing" }]) {
      view.rerender(<ActionDetailClient {...props} {...change} />);
      expect(document.querySelector("textarea")).toBeNull();
      expect(screen.queryByRole("button", { name: /approve|copy|download/i })).toBeNull();
    }
  });

  it("keeps the linked original readable when there is a newer edit and never rebinds it", () => {
    renderLive(<ActionDetailClient {...campaign()} campaignHistory={[edit, original]} />);
    expect(screen.getByLabelText("Draft")).toHaveValue(original.body);
    expect(screen.getByLabelText("Draft")).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: /approve|edit text|download|copy/i })).toBeNull();
  });

  it("preserves local wording on a competing save and never rebases onto an unreviewed version", async () => {
    renderLive(overlay());
    fireEvent.click(await screen.findByRole("button", { name: "Edit text" }));
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "My unsaved changes" } });
    write.mockResolvedValueOnce(Response.json({ error: "version_conflict" }, { status: 409 }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save my edits" })); });
    expect(screen.getByRole("alert")).toHaveTextContent(/newer version/i);
    expect(screen.getByLabelText("Draft")).toHaveValue("My unsaved changes");
    expect(screen.queryByRole("button", { name: /approve|copy|download|save/i })).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("releases both delivery controls after a receipt read throws and permits reconciliation", async () => {
    renderLive(<ActionDetailClient {...campaign({ ...edit, approval_state: "approved" })} />);
    clientMocks.exportVersion.mockRejectedValueOnce(new Error("interrupted"))
      .mockResolvedValueOnce({ ok: true, data: { deliveryId: "d1", counted: false,
        usage: { period: "2026-12", approved_deliveries: 4, allowance: 12 } } });
    const copyButton = screen.getByRole("button", { name: "Copy" });
    await act(async () => { fireEvent.click(copyButton); });
    expect(copyButton).toBeEnabled();
    expect(screen.getByRole("button", { name: "Download text" })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent("Checking whether the export was recorded…");
    expect(downloadMocks.copyToClipboard).not.toHaveBeenCalled();
    expect(clientMocks.recordCopyFollowUp).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(copyButton); });
    expect(downloadMocks.copyToClipboard).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent(/4.*12/);
  });

  it("binds a review delivery to the member who opened the workspace", async () => {
    renderLive(<StudioDraftProvider locale="en" workspaceSlug="shop" userId="owner">
      <ActionDetailClient {...campaign({ ...edit, approval_state: "approved" })} />
    </StudioDraftProvider>);
    clientMocks.exportVersion.mockResolvedValueOnce({ ok: false, status: 403, error: "actor_changed" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy" })); });
    expect(clientMocks.exportVersion).toHaveBeenCalledWith(edit.id, "copy", expect.objectContaining({ userId: "owner" }));
    expect(downloadMocks.copyToClipboard).not.toHaveBeenCalled();
  });

  it("starts Copy synchronously and releases the exact version only on a valid receipt", async () => {
    renderLive(<ActionDetailClient {...campaign({ ...edit, approval_state: "approved" })} />);
    let settle!: (result: unknown) => void;
    clientMocks.exportVersion.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
    let text: string | null | undefined;
    downloadMocks.beginClipboardWrite.mockImplementationOnce((payload: Promise<string | null>) =>
      payload.then(value => { text = value; return true; }));
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(downloadMocks.beginClipboardWrite).toHaveBeenCalledOnce();
    expect(text).toBeUndefined();
    expect(clientMocks.recordCopyFollowUp).not.toHaveBeenCalled();
    await act(async () => { settle({ ok: true, data: { counted: true, usage: { approved_deliveries: 1, allowance: 3 } } }); });
    expect(text).toBe(edit.body);
    expect(downloadMocks.copyToClipboard).not.toHaveBeenCalled();
    expect(clientMocks.recordCopyFollowUp).toHaveBeenCalledOnce();
  });

  it("restores a counted Studio receipt for one explicit local retry without another export", async () => {
    clientMocks.checkExportReceipt.mockImplementation(async (_id: string, mode: string) => mode === "copy"
      ? { ok: true, data: { deliveryId: "d-restored", counted: false, receiptCounted: true, usage: { period: "2026-12", approved_deliveries: 3, allowance: 3 } } }
      : { ok: true, data: null });
    const approved = versionRow({ ...original, approval_state: "approved", delivery_state: "exported",
      first_exported_at: "2026-12-20T00:00:00Z" });
    renderLive(<StudioDraftProvider locale="en" workspaceSlug="shop" workspaceId="ws" userId="owner">
      <CampaignReview locale="en" workspaceSlug="shop" workspaceId="ws" userId="owner" locationSlug="central" conversationId="chat"
        requestId="request" review={campaign(approved)} />
    </StudioDraftProvider>);
    expect(await screen.findByRole("button", { name: /^Copy again$/ })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent("Export counted. Copy again at no extra cost. Monthly usage 3 / 3");
    expect(screen.getByRole("textbox", { name: "Text to copy" })).toHaveValue(approved.body);
    expect(screen.queryByRole("button", { name: /^Copy$/ })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Copy again$/ })); });
    expect(clientMocks.exportVersion).not.toHaveBeenCalled();
    expect(downloadMocks.copyToClipboard).toHaveBeenCalledWith(approved.body);
    expect(clientMocks.recordCopyFollowUp).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent("Text copied. One delivery counted. Monthly usage 3 / 3");
  });

  it("cancels the deferred clipboard payload if the review closes during authorization", async () => {
    const view = renderLive(<ActionDetailClient {...campaign({ ...edit, approval_state: "approved" })} />);
    let settle!: (result: unknown) => void;
    clientMocks.exportVersion.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    const payload = downloadMocks.beginClipboardWrite.mock.calls[0][0];
    view.unmount();
    await act(async () => { settle({ ok: true, data: { counted: true, usage: { approved_deliveries: 1, allowance: 3 } } }); });
    expect(await payload).toBeNull();
    expect(downloadMocks.copyToClipboard).not.toHaveBeenCalled();
    expect(clientMocks.recordCopyFollowUp).not.toHaveBeenCalled();
  });

  it("stops a stale delivery on server refusal before accessing the device", async () => {
    renderLive(<ActionDetailClient {...campaign({ ...edit, approval_state: "approved" })} />);
    clientMocks.exportVersion.mockResolvedValueOnce({ ok: false, status: 409, error: "not_approved" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy" })); });
    expect(downloadMocks.copyToClipboard).not.toHaveBeenCalled();
    expect(clientMocks.recordCopyFollowUp).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /copy|download/i })).toBeNull();
    expect(router.refresh).toHaveBeenCalled();
  });

  it("does not complete an old delivery after access to the review disappears", async () => {
    let finish!: (result: unknown) => void;
    clientMocks.exportVersion.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const props = campaign({ ...edit, approval_state: "approved" });
    const view = renderLive(<ActionDetailClient {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Download text" }));
    view.rerender(<ActionDetailClient {...props} inScope={false} />);
    await act(async () => { finish({ ok: true, data: { counted: true, usage: { approved_deliveries: 4, allowance: 12 } } }); });
    expect(downloadMocks.downloadText).not.toHaveBeenCalled();
    expect(clientMocks.recordCopyFollowUp).not.toHaveBeenCalled();
  });

  it.each([["zh-HK", "批准第 2 版"], ["zh-TW", "核准第 2 版"]] as const)("localizes review controls without changing the currency in %s", (locale, label) => {
    renderLive(<ActionDetailClient {...campaign()} locale={locale} />);
    expect(screen.getByRole("button", { name: label })).toBeEnabled();
    expect(screen.getByText("HK$80")).toBeVisible();
  });

  it.each([
    ["en", "Copy text", "Download text file"],
    ["zh-HK", "複製", "下載文字檔"],
    ["zh-TW", "複製", "下載文字檔"],
  ] as const)("QA24 keeps the approved delivery branch localized in %s", (locale, copyText, download) => {
    const value = detail("visibility-content");
    value.versions = [versionRow({ id: "ver-1", version_no: 1, approval_state: "approved", delivery_state: "export_ready" })];
    renderLive(<ActionDetailClient locale={locale} workspaceSlug="shop" workspaceId="ws-1" timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam"
      detail={value} auditRows={[]} locations={[{ slug: "yik-yam", name: "Yik Yam" }]} approvedAssets={[]} />);
    expect(screen.getAllByRole("button", { name: copyText })[0]).toBeEnabled();
    expect(screen.getAllByRole("button", { name: download })[0]).toBeEnabled();
  });

  it.each([
    ["en", "Record requested changes"],
    ["zh-HK", "記低呢版要改"],
    ["zh-TW", "記錄修改要求"],
  ] as const)("QA24 localizes the changes-requested branch in %s", (locale, label) => {
    const value = detail("visibility-content");
    value.versions = [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft" })];
    renderLive(<ActionDetailClient locale={locale} workspaceSlug="shop" workspaceId="ws-1" timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam"
      detail={value} auditRows={[]} locations={[{ slug: "yik-yam", name: "Yik Yam" }]} approvedAssets={[]} />);
    expect(screen.getByText(label, { selector: "button" })).toBeInTheDocument();
  });

  it.each(["Copy", "Download text"])("keeps the receipt and skips the reminder after a failed %s", async name => {
    renderLive(<ActionDetailClient {...campaign({ ...edit, approval_state: "approved" })} />);
    clientMocks.exportVersion.mockResolvedValueOnce({ ok: true, data: { counted: true, usage: { approved_deliveries: 4, allowance: 12 } } });
    if (name === "Copy") downloadMocks.copyToClipboard.mockResolvedValueOnce(false);
    else downloadMocks.downloadText.mockImplementationOnce(() => { throw new Error("unavailable"); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
    expect(screen.getByRole("status")).toHaveTextContent(/4.*12/);
    expect(screen.getByRole("status")).toHaveTextContent(
      name === "Copy" ? "Export counted. Copy again at no extra cost." : "The download could not start. Try again or copy the text. One delivery counted.",
    );
    const retry = screen.getByRole("button", { name: name === "Copy" ? "Copy again" : "Start download again" });
    expect(retry).toBeEnabled();
    expect(screen.queryByText("Did you post this version?")).toBeNull();
    expect(clientMocks.recordCopyFollowUp).not.toHaveBeenCalled();
    expect(clientMocks.markApplied).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(retry); });
    expect(clientMocks.exportVersion).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent(name === "Copy" ? "Text copied." : "Download started.");
    if (name === "Copy") expect(downloadMocks.copyToClipboard).toHaveBeenLastCalledWith(edit.body);
    else expect(downloadMocks.downloadText).toHaveBeenLastCalledWith("offer-instagram-post-v3.txt", edit.body);
    expect(clientMocks.recordCopyFollowUp).toHaveBeenCalledOnce();
  });

  it.each([["Copy", "Text copied."], ["Download text", "Download started."]] as const)(
    "keeps the %s receipt without a warning when a prior report retired the reminder", async (label, outcome) => {
      renderLive(<CampaignReview locale="en" workspaceSlug="shop" workspaceId="ws" userId="owner" locationSlug="central" conversationId="chat"
        requestId="request" review={campaign({ ...edit, approval_state: "approved" })} />);
      clientMocks.exportVersion.mockResolvedValueOnce({ ok: true, data: { counted: false, usage: { approved_deliveries: 2, allowance: 3 } } });
      clientMocks.recordCopyFollowUp.mockResolvedValueOnce({ ok: false, status: 409, error: "follow_up_changed" });
      const button = await screen.findByRole("button", { name: label });
      await act(async () => { fireEvent.click(button); });
      expect(screen.getByRole("status").textContent).toBe(`${outcome} No additional delivery counted. Monthly usage 2 / 3`);
      expect(clientMocks.exportVersion).toHaveBeenCalledOnce();
      expect(clientMocks.recordCopyFollowUp).toHaveBeenCalledOnce();
      expect(clientMocks.markApplied).not.toHaveBeenCalled();
    });

  it.each([[503, "unavailable"], [409, "version_not_applicable"]] as const)(
    "keeps the exact task fallback after a failed reminder (%i %s) without repeating delivery", async (status, error) => {
      renderLive(<CampaignReview locale="en" workspaceSlug="shop" workspaceId="ws" userId="owner" locationSlug="central" conversationId="chat"
        requestId="request" review={campaign({ ...edit, approval_state: "approved" })} />);
      clientMocks.exportVersion.mockResolvedValueOnce({ ok: true, data: { counted: true, usage: { approved_deliveries: 4, allowance: 12 } } });
      clientMocks.recordCopyFollowUp.mockResolvedValueOnce({ ok: false, status, error });
      const button = await screen.findByRole("button", { name: "Download text" });
      await act(async () => { fireEvent.click(button); });
      expect(screen.getByRole("status")).toHaveTextContent("Download started. One delivery counted. Monthly usage 4 / 12");
      expect(screen.getByRole("status")).toHaveTextContent("We couldn’t save the reminder.");
      expect(screen.getByRole("link", { name: "Open task" })).toHaveAttribute("href",
        "/en/owner/shop/actions/act-1?location=central&chat=chat&from=studio&version=v3");
      expect(clientMocks.recordCopyFollowUp).toHaveBeenCalledExactlyOnceWith("act-1",
        { versionId: "v3", decision: "pending", mode: "export", locale: "en" });
      expect(clientMocks.exportVersion).toHaveBeenCalledOnce();
      expect(clientMocks.markApplied).not.toHaveBeenCalled();
    });

  it.each([["copy", "export"], ["export", "copy"]] as const)("delivers %s then %s only for the selected approved body", async (first, second) => {
    renderLive(<ActionDetailClient {...campaign({ ...edit, approval_state: "approved" })} />);
    for (const mode of [first, second]) {
      clientMocks.exportVersion.mockResolvedValueOnce({ ok: true, data: { counted: mode === first, usage: { approved_deliveries: 4, allowance: 12 } } });
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: mode === "copy" ? "Copy" : "Download text" })); });
      expect(clientMocks.exportVersion).toHaveBeenLastCalledWith("v3", mode);
      expect(clientMocks.recordCopyFollowUp).toHaveBeenLastCalledWith("act-1", { versionId: "v3", decision: "pending", mode, locale: "en" });
    }
    expect(downloadMocks.copyToClipboard).toHaveBeenCalledExactlyOnceWith(edit.body);
    expect(downloadMocks.downloadText).toHaveBeenCalledExactlyOnceWith("offer-instagram-post-v3.txt", edit.body);
    expect(screen.getByRole("status")).toHaveTextContent(/4.*12/);
    expect(clientMocks.markApplied).not.toHaveBeenCalled();
  });
});

describe("owner step controls", () => {
  beforeEach(() => {
    clientMocks.approveVersion.mockReset();
    clientMocks.exportVersion.mockReset();
  });
  afterEach(cleanup);

  function mountVersion(approval: "draft" | "approved" = "draft") {
    const value = detail("review-response");
    value.versions = [versionRow({ id: "saved-version-2", version_no: 2, approval_state: approval, body: "The exact saved reply" })];
    return renderLive(<ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1"
      timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value}
      auditRows={[]} locations={[]} approvedAssets={[]} />);
  }

  it("offers one Generate control in the editor before the first draft", () => {
    renderLive(<ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1"
      timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={detail("review-response")}
      auditRows={[]} locations={[]} approvedAssets={[]} />);
    const generate = screen.getByRole("button", { name: /^Write a draft$/ });
    expect(generate.closest(".draft-editor-card")).not.toBeNull();
    expect(document.querySelector(".sticky-approval-bar")).toBeNull();
  });

  it("keeps Regenerate unique on re-edit and repeats Save only while text is dirty", () => {
    mountVersion();
    fireEvent.click(pageButton("Change the draft"));
    expect(screen.getByRole("button", { name: /^Write a new draft/ }).closest(".draft-editor-card")).not.toBeNull();
    expect(document.querySelector(".sticky-approval-bar")).toBeNull();
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "Unsaved owner revision" } });
    expect(screen.queryByRole("button", { name: /^Write a new draft/ })).toBeNull();
    const sticky = document.querySelector(".sticky-approval-bar")! as HTMLElement;
    expect(within(sticky).getByRole("button", { name: "Save my edits" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "The exact saved reply" } });
    expect(screen.getByRole("button", { name: /^Write a new draft/ })).toBeEnabled();
    expect(document.querySelector(".sticky-approval-bar")).toBeNull();
  });

  it.each([".approval-panel", ".sticky-approval-bar"])("uses the same exact-version dialog from %s", async (selector) => {
    mountVersion();
    const primary = within(document.querySelector(selector)! as HTMLElement).getByRole("button", { name: "Confirm this version" });
    fireEvent.click(primary);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(clientMocks.approveVersion).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: copy.en.action.approval.keepReviewing }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(clientMocks.approveVersion).not.toHaveBeenCalled();
    fireEvent.click(primary);
    clientMocks.approveVersion.mockReturnValue(new Promise<never>(() => {}));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm this version" }));
    });
    expect(clientMocks.approveVersion).toHaveBeenCalledTimes(1);
    expect(clientMocks.approveVersion).toHaveBeenCalledWith("saved-version-2", undefined);
    expect(clientMocks.exportVersion).not.toHaveBeenCalled();
  });

  it("returns from saved read-only text to one editable draft without approval or delivery peers", () => {
    mountVersion();
    expect(screen.getByLabelText("Draft")).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: /^(Write a draft|Write a new draft)$/ })).toBeNull();
    fireEvent.click(pageButton("Change the draft"));
    const draft = screen.getByLabelText("Draft");
    expect(draft).not.toHaveAttribute("readonly");
    expect(draft).toHaveValue("The exact saved reply");
    fireEvent.change(draft, { target: { value: "Owner's edited reply" } });
    expect(pageButton("Save my edits")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Confirm this version" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Copy text/ })).toBeNull();
    expect(document.querySelector(".approval-panel")).toBeNull();
    expect(clientMocks.approveVersion).not.toHaveBeenCalled();
    expect(clientMocks.exportVersion).not.toHaveBeenCalled();
  });

  it("can return to the saved confirmation after opening the editor, but never drops dirty text", () => {
    mountVersion();
    fireEvent.click(pageButton("Change the draft"));
    const draft = screen.getByLabelText("Draft");
    const back = pageButton("Review saved text");
    expect(draft).not.toHaveAttribute("readonly");
    expect(back).toBeEnabled();
    fireEvent.change(draft, { target: { value: "Still editing this reply" } });
    expect(back).toBeDisabled();
    fireEvent.click(back);
    expect(draft).toHaveValue("Still editing this reply");
    expect(draft).not.toHaveAttribute("readonly");
    fireEvent.change(draft, { target: { value: "The exact saved reply" } });
    expect(back).toBeEnabled();
    fireEvent.click(back);
    expect(screen.getByLabelText("Draft")).toHaveAttribute("readonly");
    expect(pageButton("Confirm this version")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Review saved text" })).toBeNull();
    expect(clientMocks.approveVersion).not.toHaveBeenCalled();
    expect(clientMocks.exportVersion).not.toHaveBeenCalled();
  });

  it("retains the published receipt under Why when a historical superseded version is selected", async () => {
    const value = detail("review-response");
    value.versions = [
      versionRow({ id: "current-draft", version_no: 3, approval_state: "draft", body: "New draft" }),
      versionRow({ id: "published-old-version", version_no: 2, approval_state: "superseded", delivery_state: "published", body: "Previously published reply" }),
    ];
    renderLive(<ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1"
      timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value}
      initialVersionId="published-old-version" auditRows={[]} locations={[]} approvedAssets={[]}
      publishPanel={{ enabled: false, connectionActive: false, eligibility: { ok: false, reason: "flag_off" },
        mayAct: false, canPublish: false, canDelete: false,
        deliveries: [{ id: "published-receipt", versionId: "published-old-version", state: "published", reason: null,
          verifiedAt: "2026-10-18T10:00:00Z", createdAt: "2026-10-18T09:59:00Z" }] }} />);
    const receipt = await screen.findByText(copy.en.workspace.publish.state.published);
    const why = receipt.closest("details.owner-workflow-disclosure");
    expect(why).not.toBeNull();
    expect(why?.hasAttribute("open")).toBe(false);
    expect(screen.getByLabelText("Draft")).toHaveValue("Previously published reply");
    expect(screen.queryByRole("button", { name: /Publish directly|Post to Google/ })).toBeNull();
    expect(clientMocks.exportVersion).not.toHaveBeenCalled();
  });

  it("keeps version selection available while author, state and audit details stay folded", () => {
    mountVersion();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "History" }), { button: 0 });
    const version = pageButton(/^Version 2/);
    expect(version.closest("details")).toBeNull();
    const technical = document.querySelector(".version-technical-records");
    expect(technical?.textContent).toContain("Kinnso");
    const why = technical?.closest("details");
    expect(why).not.toBeNull();
    expect(why?.hasAttribute("open")).toBe(false);
    expect(document.querySelector(".audit-mini")?.closest("details")).toBe(why);
  });

  it("offers copy after confirmation and keeps file export in the closed explanation", () => {
    mountVersion("approved");
    expect(screen.getByLabelText("Draft")).toHaveAttribute("readonly");
    const copyButtons = screen.getAllByRole("button", { name: /^Copy text/ });
    expect(copyButtons).toHaveLength(2);
    expect(copyButtons.every(button => button.closest("details") === null)).toBe(true);
    const why = document.querySelector("details.owner-workflow-disclosure");
    const exportButton = within(why! as HTMLElement).getByRole("button", { name: "Download text file", hidden: true });
    expect(exportButton.closest("details")).toBe(why);
    expect(why?.hasAttribute("open")).toBe(false);
    expect(why?.textContent).toContain("Download text file");
    expect(screen.queryByRole("button", { name: /Publish directly|Post to Google/ })).toBeNull();
    expect(document.querySelector(".delivery-card")?.textContent).toContain(copy.en.action.delivery.noConnector);
  });

  it("keeps the header to a title and sentence with diagnostic chrome in the explanation", () => {
    mountVersion();
    const header = document.querySelector(".action-detail-header");
    expect(header?.querySelector("h1")?.textContent).toBe("Action title");
    expect(header?.querySelector("p")?.textContent).toBe("Action summary");
    expect(header?.querySelector(".action-detail-badges, .header-meta, .action-detail-next")).toBeNull();
    expect(document.querySelector(".action-detail-badges")?.closest("details.owner-workflow-disclosure")).not.toBeNull();
  });
});

describe("delivery submission identity", () => {
  afterEach(() => { cleanup(); clientMocks.exportVersion.mockReset(); });

  it("starts one export when the same saved version is clicked twice in one tick", async () => {
    clientMocks.exportVersion.mockReset();
    clientMocks.exportVersion.mockReturnValue(new Promise<never>(() => {}));
    const value = detail("review-response");
    value.versions = [versionRow({ id: "ver-2", version_no: 2, approval_state: "approved", body: "Synthetic approved reply." })];
    renderLive(<ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1"
      timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value}
      auditRows={[]} locations={[]} approvedAssets={[]} />);
    openWhy();
    const button = pageButton("Download text file");
    await act(async () => { button.click(); button.click(); });
    expect(clientMocks.exportVersion).toHaveBeenCalledTimes(1);
  });
});

describe("scanned review choices", () => {
  afterEach(cleanup);

  it("labels rating-only review choices with their star ratings", () => {
    const value = detail("review-response");
    value.scanInputs = [{
      key: "reviews_without_response", source: "gbp_reviews", factType: "Observed",
      snapshotId: "snapshot-1", jobId: "job-1", observedAt: "2026-10-15T00:00:00Z",
      reviews: [
        { key: "five", rating: 5, excerpt: "", time: null },
        { key: "one", rating: 1, excerpt: "", time: null },
      ],
      selected: ["five"], available: 2, inspected: 2, populationCount: 2,
    }];
    renderLive(
      <ActionDetailClient
        locale="en"
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={value}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        approvedAssets={[]}
      />,
    );
    expect(screen.getByRole("checkbox", { name: `${copy.en.workspace.scanInputs.include}: ★ 5` })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: `${copy.en.workspace.scanInputs.include}: ★ 1` })).not.toBeChecked();
  });
});

describe("assistant revisions preserve unsaved edits", () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    fetchSpy.mockReset().mockRejectedValue(new Error("Unexpected request in a UI-only test"));
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([
    { locale: "en" as const, field: "body" as const },
    { locale: "zh-HK" as const, field: "body" as const },
    { locale: "zh-TW" as const, field: "body" as const },
    { locale: "en" as const, field: "alt_text" as const },
  ])("requires saving or undoing $field edits before assistant revision in $locale", ({ locale, field }) => {
    const value = detail("review-response");
    value.versions = [versionRow({
      id: "saved-version", version_no: 3, approval_state: "draft",
      body: "Saved example reply", alt_text: "Saved example description",
    })];
    const chinese = locale !== "en";
    const message = locale === "zh-TW" ? "請先將手動修改儲存為新版本，再產生內容。"
      : chinese ? "請先將手動修改儲存為新版本，再生成內容。"
      : "Save manual edits as a new version before generating more content.";
    renderLive(
      <ActionDetailClient
        locale={locale}
        workspaceSlug="example-business"
        workspaceId="example-workspace"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={value}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Example location" }]}
        approvedAssets={[]}
      />,
    );
    editSavedDraft();
    // QA F-16: one main button at a time. Unsaved edits swap "write" and "ask Kinnso"
    // for "save my edits"; undoing the edit brings them back.
    const names = {
      en: { revise: "Ask Kinnso to revise", regenerate: "Write a new draft", save: "Save my edits" },
      "zh-HK": { revise: "叫 Kinnso 改", regenerate: "寫過一份新草稿", save: "儲存我嘅修改" },
      "zh-TW": { revise: "請 Kinnso 修改", regenerate: "重新撰寫一份草稿", save: "儲存我的修改" },
    }[locale];
    const editor = screen.getByLabelText(field === "body" ? (chinese ? "草稿" : "Draft") : "Image alt text");
    const savedValue = field === "body" ? "Saved example reply" : "Saved example description";
    const present = (name: string) => screen.queryAllByRole("button", { name }).length + screen.queryAllByRole("link", { name }).length;
    expect(pageButton(names.revise)).toBeEnabled();
    expect(pageButton(names.regenerate)).toBeEnabled();

    fireEvent.change(editor, { target: { value: "Unsaved local edit" } });
    expect(present(names.revise)).toBe(0);
    expect(present(names.regenerate)).toBe(0);
    expect(editor).toHaveValue("Unsaved local edit");
    expect(pageButton(names.save)).toBeEnabled();
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.change(editor, { target: { value: savedValue } });
    expect(pageButton(names.revise)).toBeEnabled();
    expect(pageButton(names.regenerate)).toBeEnabled();
    expect(screen.queryByText(message)).not.toBeInTheDocument();
  });
});

describe("all generation paths preserve unsaved edits", () => {
  const fetchSpy = vi.fn();
  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    clientMocks.runAction.mockReset();
    toastMocks.error.mockReset();
    fetchSpy.mockReset().mockRejectedValue(new Error("Unexpected request"));
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  function draft() {
    const value = detail("review-response");
    value.versions = [versionRow({ id: "saved-version", version_no: 3, approval_state: "draft", body: "Saved reply", alt_text: "Saved description" })];
    return value;
  }
  function element(value: ActionDetail) {
    return <ActionDetailClient locale="en" workspaceSlug="example-business" workspaceId="example-workspace"
      timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value} auditRows={[]}
      locations={[{ slug: "yik-yam", name: "Example location" }]} approvedAssets={[]} />;
  }
  function withReviews(value: ActionDetail) {
    value.scanInputs = [{
      key: "reviews_without_response", source: "gbp_reviews", factType: "Observed",
      snapshotId: "snapshot-1", jobId: "job-1", observedAt: "2026-10-15T00:00:00Z",
      reviews: [{ key: "review-1", rating: 5, excerpt: "Fixture review", time: null }],
      selected: ["review-1"], available: 1, inspected: 1, populationCount: 1,
    }];
    return value;
  }

  it("refuses dirty required-input submission before saving facts or generating", async () => {
    const value = draft();
    value.action.actionState = "needs_input";
    value.action.missingInputs = ["language"];
    renderLive(element(value));
    editSavedDraft();
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "Unsaved reply" } });
    fireEvent.change(screen.getByLabelText(copy.en.workspace.inputs.language), { target: { value: "en" } });
    const submit = pageButton("Save answers and write the draft");
    expect(submit).toBeDisabled();
    // Enter submits the form without relying on the disabled button.
    await act(async () => { fireEvent.submit(screen.getByRole("form", { name: "Required inputs" })); });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(clientMocks.runAction).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Draft")).toHaveValue("Unsaved reply");
  });

  it("refuses dirty owner-review-note generation before saving the note", async () => {
    renderLive(element(withReviews(draft())));
    editSavedDraft();
    fireEvent.click(screen.getByText(copy.en.workspace.scanInputs.addOwn));
    const note = document.querySelector<HTMLTextAreaElement>("#input-owner-review")!;
    fireEvent.change(note, { target: { value: "Additional owner-supplied review" } });
    fireEvent.change(screen.getByLabelText("Image alt text"), { target: { value: "Unsaved description" } });
    const generate = pageButton(copy.en.workspace.scanInputs.addOwnSubmit);
    expect(generate).toBeDisabled();
    fireEvent.click(generate);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(clientMocks.runAction).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Image alt text")).toHaveValue("Unsaved description");
  });

  it.each(["regenerate", "manual save"] as const)("keeps the editor locked after %s succeeds until its saved version arrives", async (kind) => {
    const value = draft();
    const view = renderLive(element(value));
    editSavedDraft();
    clientMocks.runAction.mockResolvedValue({ ok: true, data: { state: "succeeded", versionId: "new-version", versionNo: 4 } });
    fetchSpy.mockResolvedValue(Response.json({ versionId: "new-version", versionNo: 4 }));
    if (kind === "manual save") fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "Manually saved reply" } });
    await act(async () => {
      fireEvent.click(pageButton(kind === "manual save" ? "Save my edits" : "Write a new draft"));
    });
    expect(screen.getByLabelText("Draft")).toBeDisabled();
    expect(screen.getByLabelText("Image alt text")).toBeDisabled();
    expect(pageButton("Reload saved version")).toBeEnabled();
    const refreshed = { ...value, versions: [
      versionRow({ id: "new-version", version_no: 4, approval_state: "draft", body: kind === "manual save" ? "Manually saved reply" : "Generated reply" }),
      ...value.versions,
    ] };
    view.rerender(element(refreshed));
    expect(screen.getByLabelText("Draft")).toBeEnabled();
    expect(screen.getByLabelText("Draft")).toHaveValue(kind === "manual save" ? "Manually saved reply" : "Generated reply");
    expect(screen.queryByRole("button", { name: "Reload saved version" })).not.toBeInTheDocument();
  });

  it("unlocks when refreshed versions arrive before the save response", async () => {
    let finish!: (response: Response) => void;
    fetchSpy.mockImplementation(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const value = draft();
    const view = renderLive(element(value));
    editSavedDraft();
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "Manually saved reply" } });
    await act(async () => { fireEvent.click(pageButton("Save my edits")); });
    view.rerender(element({ ...value, versions: [
      versionRow({ id: "new-version", version_no: 4, approval_state: "draft", body: "Manually saved reply" }),
      ...value.versions,
    ] }));
    await act(async () => { finish(Response.json({ versionId: "new-version", versionNo: 4 })); });
    expect(screen.getByLabelText("Draft")).toBeEnabled();
    expect(screen.getByLabelText("Draft")).toHaveValue("Manually saved reply");
    expect(screen.queryByRole("button", { name: "Reload saved version" })).not.toBeInTheDocument();
  });

  it("shows the latest saved text for comparison and rebases only after an explicit choice", async () => {
    const value = draft();
    const view = renderLive(element(value));
    editSavedDraft();
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "My local changes" } });
    fetchSpy.mockResolvedValue(Response.json({ error: "version_conflict" }, { status: 409 }));
    await act(async () => { fireEvent.click(pageButton("Save my edits")); });
    fireEvent.click(pageButton("Load latest safely"));
    view.rerender(element({ ...value, versions: [
      versionRow({ id: "newer-version", version_no: 4, approval_state: "draft", body: "Another reviewer's saved changes" }),
      ...value.versions,
    ] }));
    expect(screen.getByLabelText("Draft")).toHaveValue("My local changes");
    expect(screen.getByLabelText("Latest saved draft for comparison")).toHaveValue("Another reviewer's saved changes");
    expect(screen.queryByRole("button", { name: "Confirm this version" })).toBeNull();
    fireEvent.click(pageButton("Keep my edits over Version 4"));
    expect(screen.getByLabelText("Draft")).toHaveValue("My local changes");
    fetchSpy.mockResolvedValue(Response.json({ versionId: "merged-version", versionNo: 5 }));
    await act(async () => { fireEvent.click(pageButton("Save my edits")); });
    const writes = fetchSpy.mock.calls.filter(([url]) => String(url).endsWith("/versions"));
    expect(JSON.parse(String(writes.at(-1)?.[1]?.body))).toMatchObject({ body: "My local changes", base_version_id: "newer-version" });
  });

  it("drops a previous workspace's unsaved editor when soft navigation reuses the page", () => {
    const view = renderLive(element(draft()));
    editSavedDraft();
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "Private unsaved workspace A text" } });
    const other = draft();
    other.action = { ...other.action, id: "action-b" };
    other.versions = [];
    view.rerender(<ActionDetailClient locale="en" workspaceSlug="other-business" workspaceId="workspace-b"
      timezone="Asia/Hong_Kong" role="owner" inScope location="other" detail={other} auditRows={[]}
      locations={[{ slug: "other", name: "Other location" }]} approvedAssets={[]} />);
    expect(screen.getByLabelText("Draft")).toHaveValue("");
    expect(screen.queryByDisplayValue("Private unsaved workspace A text")).toBeNull();
  });

  it("requires reading current run status after a lost generation response before another model request", async () => {
    renderLive(element(draft()));
    editSavedDraft();
    clientMocks.runAction.mockResolvedValue({ ok: false, status: 0, error: "network" });
    const generate = pageButton("Write a new draft");
    await act(async () => { fireEvent.click(generate); });
    expect(screen.queryByRole("button", { name: "Write a new draft" })).toBeNull();
    expect(pageButton("Check for a saved draft")).toBeEnabled();
    fireEvent.click(generate);
    expect(clientMocks.runAction).toHaveBeenCalledTimes(1);
  });
  it("blocks another inference when the failed response still has usage settlement pending", async () => {
    renderLive(element(draft()));
    editSavedDraft();
    clientMocks.runAction.mockResolvedValue({ ok: true, data: { runId: "pending-usage", state: "failed", error: "timeout", usagePending: true } });
    const generate = pageButton("Write a new draft");
    await act(async () => { fireEvent.click(generate); });
    expect(screen.queryByRole("button", { name: "Write a new draft" })).toBeNull();
    expect(pageButton("Check for a saved draft")).toBeEnabled();
    expect(String(toastMocks.error.mock.calls.at(-1)?.[0])).not.toContain("nothing was counted");
  });
  it("keeps a refused draft's reason on the page, not only in a toast (QA re-test, 2026-12-12)", async () => {
    renderLive(element(draft()));
    editSavedDraft();
    clientMocks.runAction.mockResolvedValue({ ok: false, status: 409, error: "agent_unavailable" });
    await act(async () => { fireEvent.click(pageButton("Write a new draft")); });
    const alert = screen.getAllByRole("alert").find((node) => node.textContent?.includes("The last draft didn't finish."));
    expect(alert?.textContent).toContain(String(toastMocks.error.mock.calls.at(-1)?.[0]));
    expect(pageButton("Write a new draft")).toBeEnabled();
  });
  it("offers one way forward while a draft is unconfirmed: the check, without a second failure line", async () => {
    renderLive(element(draft()));
    editSavedDraft();
    clientMocks.runAction.mockResolvedValue({ ok: true, data: { runId: "pending-usage", state: "failed", error: "timeout", usagePending: true } });
    await act(async () => { fireEvent.click(pageButton("Write a new draft")); });
    expect(screen.getByText("We couldn't confirm the last draft")).toBeInTheDocument();
    expect(screen.queryByText(/The last draft didn't finish/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Write a new draft" })).toBeNull();
  });
  it("keeps an unsettled provider run blocked after a server reload", () => {
    const value = draft();
    value.runs = [{ id: "pending-usage", action_id: "act-1", agent_key: "review_reply", state: "failed", error: "timeout",
      created_at: "2026-10-17T08:00:00Z", finished_at: "2026-10-17T08:00:45Z", usage_pending: true }];
    renderLive(element(value));
    editSavedDraft();
    expect(screen.queryByRole("button", { name: "Write a new draft" })).toBeNull();
    expect(pageButton("Check for a saved draft")).toBeEnabled();
  });

  it("clears a fulfilled facts request after a definitive generation failure so retry does not ask again", async () => {
    const value = draft();
    value.versions = [];
    const view = renderLive(element(value));
    editSavedDraft();
    clientMocks.runAction
      .mockResolvedValueOnce({ ok: true, data: { runId: "missing-run", state: "succeeded", factsNeeded: ["reviews_without_response"] } })
      .mockResolvedValueOnce({ ok: true, data: { runId: "failed-run", state: "failed", error: "unconfirmed_business_fact" } });
    await act(async () => { fireEvent.click(pageButton(/^Write a draft$/)); });
    const input = document.querySelector<HTMLTextAreaElement>("#input-reviews_without_response")!;
    expect(input).not.toBeNull();
    fireEvent.change(input, { target: { value: "A review supplied by the owner" } });
    fetchSpy.mockResolvedValue(Response.json({ action: value.action }));
    await act(async () => { fireEvent.click(pageButton("Save answers and write the draft")); });
    // The server has stored the input even though the provider could not
    // supply a safe draft. The old local request must not outlive that read.
    view.rerender(element({ ...value, action: { ...value.action, actionState: "needs_input", missingInputs: [] } }));
    expect(document.querySelector("#input-reviews_without_response")).toBeNull();
    expect(pageButton(/^Write a draft$/)).toBeEnabled();
    expect(clientMocks.runAction).toHaveBeenCalledTimes(2);
  });

  it("clears an old conflict after the server confirms an explicitly regenerated version", async () => {
    const value = draft();
    const view = renderLive(element(value));
    editSavedDraft();
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "An abandoned local edit" } });
    fetchSpy.mockResolvedValue(Response.json({ error: "version_conflict" }, { status: 409 }));
    await act(async () => { fireEvent.click(pageButton("Save my edits")); });
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "Saved reply" } });
    clientMocks.runAction.mockResolvedValue({ ok: true, data: { state: "succeeded", versionId: "regenerated-version", versionNo: 5 } });
    await act(async () => { fireEvent.click(pageButton("Write a new draft")); });
    view.rerender(element({ ...value, versions: [
      versionRow({ id: "regenerated-version", version_no: 5, approval_state: "draft", body: "A fresh server-confirmed reply" }),
      ...value.versions,
    ] }));
    expect(screen.getByLabelText("Draft")).toHaveValue("A fresh server-confirmed reply");
    expect(screen.queryByText("Another reviewer changed this output")).toBeNull();
    expect(pageButton("Confirm this version")).toBeEnabled();
  });

  it.each(["required inputs", "owner review note"] as const)("still generates from clean %s", async (kind) => {
    const value = draft();
    if (kind === "required inputs") {
      value.action.actionState = "needs_input";
      value.action.missingInputs = ["language"];
    } else withReviews(value);
    renderLive(element(value));
    editSavedDraft();
    fetchSpy.mockResolvedValue(Response.json({ ok: true }));
    clientMocks.runAction.mockResolvedValue({ ok: true, data: { state: "succeeded", versionId: "new-version", versionNo: 4 } });
    if (kind === "required inputs") {
      fireEvent.change(screen.getByLabelText(copy.en.workspace.inputs.language), { target: { value: "en" } });
      await act(async () => { fireEvent.click(pageButton("Save answers and write the draft")); });
    } else {
      fireEvent.click(screen.getByText(copy.en.workspace.scanInputs.addOwn));
      fireEvent.change(document.querySelector<HTMLTextAreaElement>("#input-owner-review")!, { target: { value: "Additional review" } });
      await act(async () => { fireEvent.click(pageButton(copy.en.workspace.scanInputs.addOwnSubmit)); });
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(clientMocks.runAction).toHaveBeenCalledWith("act-1", { inputs: kind === "required inputs" ? { language: "en" } : { reviews_without_response: "Additional review" } });
    expect(screen.getByLabelText("Draft")).toBeDisabled();
  });

  it.each([false, true])("hands assistant revision to Kinnso and blocks it while edits are dirty (%s)", (makeDirty) => {
    renderLive(element(draft()));
    editSavedDraft();
    const editor = screen.getByLabelText("Draft");
    const handoff = pageButton("Ask Kinnso to revise");
    expect(handoff).toHaveAttribute("href", expect.stringContaining("/example-business/conversation?"));
    expect(handoff.getAttribute("href")).toContain("action=act-1");
    expect(handoff.getAttribute("href")).toContain("ask=revise_action");
    expect(handoff.getAttribute("href")).toContain("location=yik-yam");
    if (makeDirty) {
      fireEvent.change(editor, { target: { value: "Unsaved reply" } });
      // QA F-16: unsaved edits leave one button, "Save my edits"; the hand-off returns once saved or undone.
      expect(screen.queryByRole("button", { name: "Ask Kinnso to revise" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Ask Kinnso to revise" })).not.toBeInTheDocument();
      expect(editor).toHaveValue("Unsaved reply");
    } else {
      expect(handoff.tagName).toBe("A");
    }
  });
});

describe("version history preserves unsaved edits", () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    toastMocks.error.mockReset();
    fetchSpy.mockReset().mockRejectedValue(new Error("Unexpected request in a UI-only test"));
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function mountHistory(locale: "en" | "zh-HK" | "zh-TW" = "en") {
    const value = detail("review-response");
    value.versions = [
      versionRow({ id: "current-version", version_no: 3, approval_state: "draft", body: "Current reply", alt_text: "Current description" }),
      versionRow({ id: "earlier-version", version_no: 2, approval_state: "superseded", body: "Earlier reply", alt_text: "Earlier description" }),
    ];
    renderLive(
      <ActionDetailClient
        locale={locale}
        workspaceSlug="example-business"
        workspaceId="example-workspace"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={value}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Example location" }]}
        approvedAssets={[]}
      />,
    );
  }

  it.each([
    { locale: "en" as const, field: "body" as const },
    { locale: "zh-HK" as const, field: "body" as const },
    { locale: "zh-TW" as const, field: "body" as const },
    { locale: "en" as const, field: "alt_text" as const },
  ])("keeps $field edits when another version is selected in $locale, then allows a clean switch", ({ locale, field }) => {
    mountHistory(locale);
    const chinese = locale !== "en";
    const editorLabel = field === "body" ? (chinese ? "草稿" : "Draft") : "Image alt text";
    editSavedDraft();
    const historyTab = () => screen.getByRole("tab", { name: chinese ? /^紀錄$/ : /^History$/ });
    const draftTab = () => screen.getByRole("tab", { name: chinese ? /寫稿/ : /Write & confirm/ });
    fireEvent.change(screen.getByLabelText(editorLabel), { target: { value: "Unsaved local edit" } });
    fireEvent.mouseDown(historyTab(), { button: 0 });
    fireEvent.click(pageButton(chinese ? /^第 2 版/ : /^Version 2/));
    fireEvent.mouseDown(draftTab(), { button: 0 });

    expect(screen.getByLabelText(editorLabel)).toHaveValue("Unsaved local edit");
    expect(toastMocks.error).toHaveBeenCalledWith(chinese
      ? "請先將手動修改儲存為新版本，再切換版本。"
      : "Save manual edits as a new version before switching versions.");
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(editorLabel), {
      target: { value: field === "body" ? "Current reply" : "Current description" },
    });
    fireEvent.mouseDown(historyTab(), { button: 0 });
    fireEvent.click(pageButton(chinese ? /^第 2 版/ : /^Version 2/));
    fireEvent.mouseDown(draftTab(), { button: 0 });
    expect(screen.getByLabelText(chinese ? "草稿" : "Draft")).toHaveValue("Earlier reply");
    expect(screen.getByLabelText(chinese ? "圖片替代文字" : "Image alt text")).toHaveValue("Earlier description");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not reset local edits when the already selected version is clicked", () => {
    mountHistory();
    editSavedDraft();
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "Unsaved local edit" } });
    fireEvent.mouseDown(screen.getByRole("tab", { name: /^History$/ }), { button: 0 });
    fireEvent.click(pageButton(/^Version 3/));
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Write & confirm/ }), { button: 0 });
    expect(screen.getByLabelText("Draft")).toHaveValue("Unsaved local edit");
    expect(toastMocks.error).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("checklist templates have a completion path", () => {
  // The defect: an agent-less template rendered exactly like an agent one, so
  // the only primary control was "Write a draft" -> 409 agent_unavailable.
  // Guards the condition over the registry, not the two instances.
  it.each(CHECKLIST_TEMPLATES.map((t) => [t.key] as const))("%s offers steps instead of Generate", (key) => {
    const text = render(key).textContent ?? "";
    const steps = copy.en.workspace.checklistSteps[key];
    expect(steps, `no checklist copy for ${key}`).toBeTruthy();
    for (const step of steps!.steps) expect(text).toContain(step);
    expect(text).toContain(appliedCopy.markButton);
    expect(text).not.toContain("Write a draft");
    expect(text).not.toContain("Write a new draft");
    expect(text).not.toContain("Save my edits");
  });

  it.each(CHECKLIST_TEMPLATES.map((t) => [t.key] as const))("%s promises no approval or export", (key) => {
    const text = render(key).textContent ?? "";
    expect(text).toContain(checklistCopy.note);
    expect(render(key).querySelector(".approval-panel")).toBeNull();
    expect(text).not.toContain("Approve version");
  });

  it("says completion is the owner's own confirmation, not an observation", () => {
    const text = render(CHECKLIST_TEMPLATES[0].key).textContent ?? "";
    expect(text).toContain(checklistCopy.note);
    expect(checklistCopy.note).toContain("the next scan checks the result");
  });

  it("keeps the shared note platform-neutral, since Google and Instagram checklists both show it", () => {
    for (const locale of ["en", "zh-HK", "zh-TW"] as const) {
      const note = copy[locale].workspace.checklist.note;
      expect(note, locale).not.toMatch(/Google|Instagram/);
      // It must not quote a button label either: the labels differ by locale.
      expect(note, locale).not.toMatch(/「|Tapping|Done\b/);
    }
  });
});

describe("the owner's applied assertion", () => {
  const CHECKLIST_KEY = CHECKLIST_TEMPLATES[0].key;
  const DRAFTED_KEY = AGENT_TEMPLATES[0].key;

  beforeEach(() => {
    // jsdom has no matchMedia; the assistant sheet's useIsMobile calls it on mount.
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    clientMocks.markApplied.mockReset().mockResolvedValue({ ok: true, data: { applicationId: "app-1" } });
    clientMocks.retractApplied.mockReset().mockResolvedValue({ ok: true, data: { retracted: 1 } });
  });
  afterEach(cleanup);

  function mount(
    templateKey: TemplateKey,
    mutate: (value: ActionDetail) => void = () => {},
    role: "owner" | "viewer" = "owner",
    locale: "en" | "zh-HK" = "en",
  ) {
    const value = detail(templateKey);
    mutate(value);
    renderLive(
      <ActionDetailClient
        locale={locale}
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        timezone="Asia/Hong_Kong"
        role={role}
        inScope
        location="yik-yam"
        detail={value}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        approvedAssets={[]}
      />,
    );
  }

  const markButton = () => pageButton(new RegExp(appliedCopy.markButton, "i"));

  it("calls the applied endpoint instead of patching action_state", () => {
    mount(CHECKLIST_KEY);
    fireEvent.click(markButton());
    // A checklist action has no version to name, so the body is empty.
    expect(clientMocks.markApplied).toHaveBeenCalledWith("act-1", {});
  });

  it("names the approved version a drafted action published", () => {
    mount(DRAFTED_KEY, (value) => {
      value.action.latestVersion = { id: "ver-1", versionNo: 2, approvalState: "approved", deliveryState: "exported" };
      value.versions = [versionRow({ id: "ver-1", version_no: 2, approval_state: "approved", delivery_state: "exported" })];
    });
    fireEvent.click(markButton());
    expect(clientMocks.markApplied).toHaveBeenCalledWith("act-1", { output_version_id: "ver-1" });
  });

  it("never names an unapproved version", () => {
    // The route answers 409 version_not_applicable for one, so sending it
    // would fail a legitimate assertion: the owner applied something, we just
    // cannot say which approved draft it was.
    mount(DRAFTED_KEY, (value) => {
      value.action.latestVersion = { id: "ver-1", versionNo: 1, approvalState: "draft", deliveryState: "not_requested" };
      value.versions = [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft" })];
    });
    fireEvent.click(markButton());
    expect(clientMocks.markApplied).toHaveBeenCalledWith("act-1", {});
  });

  it("names the latest approved version, not the latest version, when a newer draft exists", () => {
    // Owner approved v1 and published it, then generated a v2 draft that is
    // still unapproved. action.latestVersion (newest overall) would be the
    // draft; the assertion must still name v1, the version actually eligible
    // to be asserted about.
    mount(DRAFTED_KEY, (value) => {
      value.action.latestVersion = { id: "ver-2", versionNo: 2, approvalState: "draft", deliveryState: "not_requested" };
      value.versions = [
        versionRow({ id: "ver-2", version_no: 2, approval_state: "draft" }),
        versionRow({ id: "ver-1", version_no: 1, approval_state: "approved", delivery_state: "exported" }),
      ];
    });
    fireEvent.click(markButton());
    expect(clientMocks.markApplied).toHaveBeenCalledWith("act-1", { output_version_id: "ver-1" });
  });

  it("warns before Tasks withdraws all reports for an offer and lets the owner cancel", async () => {
    mount("offer-instagram-post", value => {
      value.action.applied = true;
      value.action.appliedOn = "2026-09-13T00:00:00.000Z";
      value.versions = [versionRow({ id: "v2", version_no: 2, approval_state: "approved", campaign: "pilot" })];
    });
    const undo = () => fireEvent.click(pageButton(new RegExp(appliedCopy.retract, "i")));
    undo();
    expect(clientMocks.retractApplied).not.toHaveBeenCalled();
    expect(screen.getByText("Withdraw all posting reports for this task, including earlier versions?")).toBeInTheDocument();
    fireEvent.click(pageButton(/^Cancel$/));
    expect(clientMocks.retractApplied).not.toHaveBeenCalled();
    undo();
    await act(async () => { fireEvent.click(pageButton(/^Withdraw reports$/)); });
    expect(clientMocks.retractApplied).toHaveBeenCalledExactlyOnceWith("act-1");
  });

  it("shows the date and says nothing verified it, with a way back", () => {
    mount(CHECKLIST_KEY, (value) => {
      value.action.applied = true;
      value.action.appliedOn = "2026-09-13T00:00:00.000Z";
    });
    // appliedOn is a pinned UTC ISO string from the repository; the component
    // formats it with the same helper every other date on this page uses.
    expect(screen.getByText(/You marked this done on 13 Sept 2026 · the next scan checks it/)).toBeInTheDocument();
    expect(screen.getByText(appliedCopy.retractHint)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: new RegExp(appliedCopy.markButton, "i") })).toBeNull();
    fireEvent.click(pageButton(new RegExp(appliedCopy.retract, "i")));
    expect(clientMocks.retractApplied).toHaveBeenCalledWith("act-1");
  });

  it("shows applied review work and its source limitation without hiding approval", () => {
    mount(DRAFTED_KEY, (value) => {
      value.action.actionState = "completed";
      value.action.approvalState = "approved";
      value.action.deliveryState = "exported";
      value.action.applied = true;
      value.action.appliedOn = "2026-10-18T00:50:00.000Z";
      value.action.displayPhase = localized("Applied (reported)", "已套用（店主回報）");
      value.action.displayPhaseKey = "applied";
      value.action.latestVersion = {
        id: "ver-1",
        versionNo: 1,
        approvalState: "approved",
        deliveryState: "exported",
      };
      value.versions = [
        versionRow({
          id: "ver-1",
          version_no: 1,
          approval_state: "approved",
          delivery_state: "exported",
          approved_at: "2026-10-18T00:48:00.000Z",
          first_exported_at: "2026-10-18T00:50:00.000Z",
        }),
      ];
    }, "owner", "zh-HK");

    expect(document.querySelector(".action-detail-badges")?.closest("details")).not.toBeNull();
    expect(document.querySelector(".action-detail-badges")?.textContent).toContain("已套用（店主回報）");
    expect(document.querySelector(".action-verification-result")?.textContent).toContain("到 Google 核對回覆");
    // The immutable version approval remains visible in its own record.
    expect(document.querySelector(".version-approval-record")?.textContent).toContain("第 1 版已確認");
  });

  it("hides the control from viewers", () => {
    mount(CHECKLIST_KEY, () => {}, "viewer");
    expect(screen.queryByRole("button", { name: new RegExp(appliedCopy.markButton, "i") })).toBeNull();
  });
});

describe("the independent verification line", () => {
  const CHECKLIST_KEY = CHECKLIST_TEMPLATES[0].key;

  function mount(templateKey: TemplateKey, mutate: (value: ActionDetail) => void = () => {}) {
    const value = detail(templateKey);
    mutate(value);
    renderLive(
      <ActionDetailClient
        locale="en"
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={value}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        approvedAssets={[]}
      />,
    );
  }
  afterEach(cleanup);

  it("renders the date, and the caveat that we checked the page not who changed it", () => {
    mount(CHECKLIST_KEY, (value) => {
      value.action.verified = true;
      value.action.verifiedOn = "2026-09-13T00:00:00.000Z";
    });
    expect(screen.getByText(/Verified on your site on 13 Sept 2026 · we checked the page, not who changed it/)).toBeInTheDocument();
    // Text only -- no control to retract a system-written check.
    expect(screen.queryByRole("button", { name: /verifi/i })).toBeNull();
  });

  it("does not render when verified is false", () => {
    mount(CHECKLIST_KEY, (value) => {
      value.action.verified = false;
      value.action.verifiedOn = null;
    });
    expect(screen.queryByText(/we checked the page, not who changed it/)).toBeNull();
  });
});

describe("agent-backed templates keep the draft workflow", () => {
  it.each(AGENT_TEMPLATES.map((t) => [t.key] as const))("%s still offers Generate", (key) => {
    const text = render(key).textContent ?? "";
    expect(text).toContain("Write a draft");
    // The assertion control is now offered here too: a drafted action is
    // applied by publishing its approved version, which the product has no
    // way to observe until the next comparable scan.
    expect(text).toContain(appliedCopy.markButton);
  });
});

describe("the Before and after measurement card", () => {
  // The shared fixture hard-codes measurements: [], so this Attributed
  // branch never rendered in any test before this. It is the honesty-critical
  // path: a NULL basis must read as "basis not recorded", never a guessed one.
  // Radix only mounts the active tab's content, so this needs the live
  // (@testing-library/react) harness with a click into the Evidence tab, not
  // the static-markup render() helper the other describe blocks use.
  const TEMPLATE_KEY = AGENT_TEMPLATES[0].key;
  const baseMeasurement = {
    id: "meas-1",
    action_id: "act-1",
    metric_key: "gbp.response_rate_pct",
    before_value: 18,
    after_value: 42,
    delta: 24,
    window_days: 30,
    created_at: "2026-09-10T00:00:00Z",
    location_id: "loc-1",
  };

  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => cleanup());

  function mountOnEvidenceTab(measurements: ActionDetail["measurements"]) {
    const value = detail(TEMPLATE_KEY, measurements);
    renderLive(
      <ActionDetailClient
        locale="en"
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={value}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        approvedAssets={[]}
      />,
    );
    openWhy();
  }

  it("renders 'basis not recorded' for a null attribution_basis and no other basis string", () => {
    mountOnEvidenceTab([{ ...baseMeasurement, fact_type: "Attributed", attribution_basis: null }]);
    expect(screen.getByText(/basis not recorded/)).toBeInTheDocument();
    expect(screen.queryByText(/verified on site/)).toBeNull();
    expect(screen.queryByText(/you reported applying this/)).toBeNull();
    expect(document.body.textContent ?? "").not.toMatch(/·\s*exported\b/);
  });

  it("preserves the historical on-site basis for a legacy measurement", () => {
    mountOnEvidenceTab([{ ...baseMeasurement, fact_type: "Attributed", attribution_basis: "legacy_verified" }]);
    expect(screen.getByText(/verified on site/)).toBeInTheDocument();
    expect(screen.queryByText(/basis not recorded/)).toBeNull();
  });

  it("renders verified application without claiming an on-site check", () => {
    mountOnEvidenceTab([{ ...baseMeasurement, fact_type: "Attributed", attribution_basis: "verified" }]);
    expect(screen.getByText(/application verified/)).toBeInTheDocument();
    expect(screen.queryByText(/verified on site/)).toBeNull();
  });
});

describe("the AI drafting limit", () => {
  const DRAFTED_KEY = AGENT_TEMPLATES[0].key;

  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    clientMocks.runAction.mockReset().mockResolvedValue({ ok: false, status: 429, error: "ai_budget_reached" });
    toastMocks.error.mockReset();
  });
  afterEach(cleanup);

  it.each([
    ["en", "Write a draft"],
    ["zh-HK", "寫草稿"],
    ["zh-TW", "撰寫草稿"],
  ] as const)("says in %s that today's drafting limit was reached", async (locale, label) => {
    renderLive(
      <ActionDetailClient
        locale={locale}
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={detail(DRAFTED_KEY)}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        approvedAssets={[]}
      />,
    );
    await act(async () => {
      fireEvent.click(pageButton(new RegExp(label)));
    });
    expect(clientMocks.runAction).toHaveBeenCalledWith("act-1", {});
    expect(toastMocks.error).toHaveBeenCalledWith(getMessages(locale).budget.aiLimit);
  });
});

describe("AI drafting paused for maintenance (P3.5d)", () => {
  const DRAFTED_KEY = AGENT_TEMPLATES[0].key;

  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    clientMocks.runAction.mockReset().mockResolvedValue({ ok: false, status: 503, error: "ai_paused" });
    toastMocks.error.mockReset();
  });
  afterEach(cleanup);

  it.each([
    ["en", "Write a draft"],
    ["zh-HK", "寫草稿"],
    ["zh-TW", "撰寫草稿"],
  ] as const)("says in %s that AI drafting is paused", async (locale, label) => {
    renderLive(
      <ActionDetailClient
        locale={locale}
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={detail(DRAFTED_KEY)}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        approvedAssets={[]}
      />,
    );
    await act(async () => {
      fireEvent.click(pageButton(new RegExp(label)));
    });
    expect(clientMocks.runAction).toHaveBeenCalledWith("act-1", {});
    expect(toastMocks.error).toHaveBeenCalledWith(getMessages(locale).pause.ai);
  });
});

describe("the fallback failure toast", () => {
  // P3.5b Task 12: an owner must never see a raw provider/internal error code
  // in front of them. A failure that isn't offline/network, a budget refusal,
  // 403, 429 or agent_unavailable falls through to the generic branch, which
  // used to interpolate the raw code straight into the toast.
  const DRAFTED_KEY = AGENT_TEMPLATES[0].key;

  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    clientMocks.runAction.mockReset().mockResolvedValue({ ok: false, status: 500, error: "weird_internal_code" });
    toastMocks.error.mockReset();
  });
  afterEach(cleanup);

  it.each([
    ["en", "Write a draft", "The request failed. Try again, or contact Fimmick if it keeps happening."],
    ["zh-HK", "寫草稿", "操作失敗，請再試一次；如持續出現，請聯絡 Fimmick。"],
  ] as const)("in %s shows a friendly message with no raw error code", async (locale, label, expected) => {
    renderLive(
      <ActionDetailClient
        locale={locale}
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={detail(DRAFTED_KEY)}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        approvedAssets={[]}
      />,
    );
    await act(async () => {
      fireEvent.click(pageButton(new RegExp(label)));
    });
    expect(clientMocks.runAction).toHaveBeenCalledWith("act-1", {});
    expect(toastMocks.error).toHaveBeenCalledWith(expected);
    expect(JSON.stringify(vi.mocked(toastMocks.error).mock.calls)).not.toContain("weird_internal_code");
  });
});

describe("provider limits while generating a draft", () => {
  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    clientMocks.runAction.mockReset().mockResolvedValue({ ok: true, data: { state: "failed", error: "provider_rate_limited" } });
    clientMocks.approveVersion.mockReset();
    clientMocks.exportVersion.mockReset();
    toastMocks.error.mockReset();
  });
  afterEach(cleanup);

  it.each([
    ["en", "Write a new draft", /limit/i, /manually/i],
    ["zh-HK", "寫過一份新草稿", /用量|請求/, /手動/],
    ["zh-TW", "重新撰寫一份草稿", /用量|請求/, /手動/],
  ] as const)("in %s explains the provider limit and preserves the draft without delivering it", async (locale, generateLabel, limitLabel, manualLabel) => {
    const value = detail("review-request");
    value.versions = [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", author_type: "user", body: "[TEST DRAFT - DO NOT SEND] Existing owner draft" })];
    renderLive(
      <ActionDetailClient
        locale={locale}
        workspaceSlug="eldage"
        workspaceId="ws-1"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={value}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        approvedAssets={[]}
      />,
    );
    editSavedDraft();
    await act(async () => {
      fireEvent.click(pageButton(generateLabel));
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(limitLabel);
    expect(alert.textContent).toMatch(manualLabel);
    expect(document.body.textContent).not.toContain("provider_rate_limited");
    expect((screen.getByDisplayValue("[TEST DRAFT - DO NOT SEND] Existing owner draft") as HTMLTextAreaElement).value).toBe("[TEST DRAFT - DO NOT SEND] Existing owner draft");
    expect(clientMocks.runAction).toHaveBeenCalledTimes(1);
    expect(clientMocks.approveVersion).not.toHaveBeenCalled();
    expect(clientMocks.exportVersion).not.toHaveBeenCalled();
  });
});

describe("failed assistant drafts in the run history", () => {
  // recordAssistantDraftFailure stores a reason code in action_runs.error;
  // the workflow tab must show owners a label, never the code.
  const DRAFTED_KEY = AGENT_TEMPLATES[0].key;
  const LABELS = {
    en: { facts_needed: "Needed more facts", invalid_output: "Draft could not be read", no_model_output: "The AI returned no text. No new draft was saved.", tab: "Workflow states" },
    "zh-HK": { facts_needed: "需要更多資料", invalid_output: "未能讀取草稿", no_model_output: "AI 今次冇產生文案，未有儲存新草稿。", tab: "流程狀態" },
    "zh-TW": { facts_needed: "需要更多資訊", invalid_output: "無法讀取草稿", no_model_output: "AI 這次沒有產生文案，未儲存新草稿。", tab: "流程狀態" },
  } as const;
  const CODES = ["facts_needed", "invalid_output", "no_model_output"] as const;

  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  });
  afterEach(cleanup);

  it.each(Object.keys(LABELS) as Array<keyof typeof LABELS>)("labels every reason code in %s and leaves other errors as they are", (locale) => {
    const value = detail(DRAFTED_KEY);
    value.runs = [
      ...CODES.map((code, i) => ({ id: `run-${code}`, action_id: "act-1", agent_key: "faq_jsonld", state: "failed" as const, error: code, created_at: `2026-09-0${3 - i}T10:00:00Z`, finished_at: null })),
      { id: "run-task", action_id: "act-1", agent_key: "faq_jsonld", state: "failed", error: "The model timed out.", created_at: "2026-08-30T10:00:00Z", finished_at: null },
    ];
    renderLive(
      <ActionDetailClient
        locale={locale}
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={value}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        approvedAssets={[]}
      />,
    );
    expect(screen.queryByRole("tab", { name: LABELS[locale].tab })).toBeNull();
    const disclosure = document.querySelector("details.owner-workflow-disclosure");
    expect(disclosure).not.toBeNull();
    expect(disclosure?.hasAttribute("open")).toBe(false);
    const text = disclosure?.textContent ?? "";
    for (const code of CODES) {
      expect(text).toContain(LABELS[locale][code]);
      expect(text).not.toContain(code);
    }
    expect(text).toContain("The model timed out.");
  });
});

describe("the brand guardrail panel names the P4.4 shared checks", () => {
  // Before: unexpected_link / unconfirmed_claim were agentNotes, so the panel
  // said "checked, nothing was flagged" and then printed the raw English code,
  // in every locale.
  const EXPECTED = {
    en: ["Contains a link you did not supply — check it before approving.", "Mentions a price or superlative that is not in your confirmed facts — check it before approving.", "2 flagged"],
    "zh-HK": ["含有你沒有提供的連結，確認前請先檢查。", "提及你未確認的價錢或誇大字眼，確認前請先檢查。", "2 項違規"],
    "zh-TW": ["包含你沒有提供的連結，確認前請先確認。", "提到你未確認的價格或誇大用語，確認前請先確認。", "2 項違規"],
  } as const;

  it.each(Object.keys(EXPECTED) as Array<keyof typeof EXPECTED>)("renders both codes as guardrail findings in %s", (locale) => {
    const value = detail(AGENT_TEMPLATES[0].key);
    value.versions = [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", checked: true, guardrails: [{ code: "unexpected_link" }, { code: "unconfirmed_claim" }] })];
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(
      <ActionDetailClient
        locale={locale}
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={value}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        approvedAssets={[]}
      />,
    );
    const text = root.textContent ?? "";
    for (const expected of EXPECTED[locale]) expect(text).toContain(expected);
    expect(text).not.toContain("unexpected_link");
    expect(text).not.toContain("unconfirmed_claim");
    expect(text).not.toContain("nothing was flagged");
    expect(text).not.toContain("未發現違規");
  });
});

describe("ownerInputPatch", () => {
  it("persists text_only: true next to the text-only marker so later runs and assistant drafts are not blocked", () => {
    expect(ownerInputPatch(["asset_or_text_only"], { asset_or_text_only: "text_only" })).toEqual({
      provided: { asset_or_text_only: "text_only", text_only: true },
      runInputs: {},
    });
  });

  it("keeps an asset choice as the asset id, never as text_only", () => {
    expect(ownerInputPatch(["asset_or_text_only", "alt_text"], { asset_or_text_only: "asset-9", alt_text: " A plate " })).toEqual({
      provided: { asset_or_text_only: "asset", asset_id: "asset-9", alt_text: "A plate" },
      runInputs: { asset_id: "asset-9" },
    });
  });
});

describe("offer promotion actions (P4.1)", () => {
  const OFFER_KEY = "offer-instagram-post" as TemplateKey;
  const offerCopy = copy.en.workspace.offers;
  const offer: OfferCardData = { title: "Autumn set menu", priceText: "HK$1,280", validFrom: "2026-10-01", validUntil: "2026-10-31", revision: 2, status: "confirmed", expired: false };

  function mountOffer(props: { offer?: typeof offer | null; latestVersionOfferRevision?: number | null; versions?: ActionDetail["versions"]; locale?: "en" | "zh-HK" | "zh-TW"; initialVersionId?: string }) {
    const value = detail(OFFER_KEY);
    value.offerId = "offer-1";
    value.versions = props.versions ?? [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", offerRevision: 1 })];
    renderLive(
      <ActionDetailClient
        locale={props.locale ?? "en"}
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        timezone="Asia/Hong_Kong"
        role="owner"
        inScope
        location="yik-yam"
        detail={value}
        auditRows={[]}
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        approvedAssets={[]}
        offer={props.offer === undefined ? offer : props.offer}
        latestVersionOfferRevision={props.latestVersionOfferRevision === undefined ? 1 : props.latestVersionOfferRevision}
        offersEnabled
        initialVersionId={props.initialVersionId ?? null}
      />,
    );
  }
  beforeEach(() => { clientMocks.approveVersion.mockReset(); toastMocks.error.mockReset(); });
  afterEach(cleanup);

  describe("campaign task fallback", () => {
    const selected = versionRow({ id: "v2", version_no: 2, approval_state: "approved", offerRevision: 2,
      campaign: "pilot", author_type: "user", body: "Member edit" });
    const latest = versionRow({ id: "v3", version_no: 3, approval_state: "draft", offerRevision: 2, campaign: "pilot" });
    const mark = () => screen.getByRole("button", { name: appliedCopy.markButton });
    beforeEach(() => {
      vi.clearAllMocks();
      clientMocks.markApplied.mockResolvedValue({ ok: true, data: { applicationId: "a" } });
      clientMocks.exportVersion.mockResolvedValue({ ok: true, data: { counted: true, usage: { approved_deliveries: 2, allowance: 10 } } });
      clientMocks.recordCopyFollowUp.mockResolvedValue({ ok: true, data: { id: "1" } });
      downloadMocks.copyToClipboard.mockResolvedValue(true);
    });

    it("records only the displayed approved edit after its reminder failed", async () => {
      mountOffer({ initialVersionId: "v2", versions: [latest, { ...selected, delivery_state: "exported" }] });
      await act(async () => { fireEvent.click(mark()); });
      expect(clientMocks.markApplied).toHaveBeenCalledExactlyOnceWith("act-1", { output_version_id: "v2" });
    });

    it.each(["pilot", "inactive"] as const)("refuses a superseded campaign target instead of applying V3 (%s)", campaign => {
      mountOffer({ initialVersionId: "v2", versions: [
        { ...latest, campaign, approval_state: "approved" }, { ...selected, campaign, approval_state: "superseded" },
      ] });
      expect(mark()).toBeDisabled();
      fireEvent.click(mark());
      expect(clientMocks.markApplied).not.toHaveBeenCalled();
    });

    it("never sends a versionless report for an unapproved campaign selection", () => {
      mountOffer({ initialVersionId: "v3", versions: [latest] });
      expect(mark()).toBeDisabled();
      fireEvent.click(mark());
      expect(clientMocks.markApplied).not.toHaveBeenCalled();
    });

    it("does not substitute another approval for a missing campaign version", () => {
      mountOffer({ initialVersionId: "missing", versions: [selected] });
      expect(screen.getByTestId("invalid-action-version")).toBeVisible();
      expect(screen.queryByRole("button", { name: appliedCopy.markButton })).toBeNull();
    });

    it("does not offer writes for a campaign version without current chat access", () => {
      mountOffer({ versions: [{ ...selected, campaign: "restricted" }] });
      openWhy();
      expect(screen.getByRole("button", { name: "Download text file" })).toBeDisabled();
      expect(mark()).toBeDisabled();
    });

    it.each([["Download text file", "export"], ["Copy text", "copy"]] as const)(
      "enrolls a selected pilot edit only after %s succeeds on the full task", async (label, mode) => {
        mountOffer({ initialVersionId: "v2", versions: [{ ...latest, campaign: undefined }, selected] });
        openWhy();
        await act(async () => { fireEvent.click(pageButton(new RegExp("^" + label))); });
        expect(clientMocks.exportVersion).toHaveBeenCalledExactlyOnceWith("v2", mode);
        const device = mode === "copy" ? downloadMocks.copyToClipboard : downloadMocks.downloadText;
        expect(device).toHaveBeenCalledOnce();
        expect(clientMocks.recordCopyFollowUp).toHaveBeenCalledExactlyOnceWith("act-1",
          { versionId: "v2", decision: "pending", mode, locale: "en" });
        expect(device.mock.invocationCallOrder[0]).toBeLessThan(clientMocks.recordCopyFollowUp.mock.invocationCallOrder[0]);
        expect(clientMocks.markApplied).not.toHaveBeenCalled();
      });

    it("keeps the successful copy toast when a prior report retired the reminder", async () => {
      mountOffer({ versions: [selected] });
      openWhy();
      clientMocks.recordCopyFollowUp.mockResolvedValueOnce({ ok: false, status: 409, error: "follow_up_changed" });
      await act(async () => { fireEvent.click(pageButton(/^Copy text/)); });
      expect(toastMocks.success).toHaveBeenCalledWith(expect.stringContaining("Text copied."));
      expect(toastMocks.message).not.toHaveBeenCalled();
    });

    it("keeps real usage but skips enrollment when the task download cannot start", async () => {
      mountOffer({ versions: [selected] });
      openWhy();
      downloadMocks.downloadText.mockImplementationOnce(() => { throw new Error("denied"); });
      await act(async () => { fireEvent.click(pageButton(/^Download text file/)); });
      expect(clientMocks.recordCopyFollowUp).not.toHaveBeenCalled();
      expect(toastMocks.error).toHaveBeenCalledWith(expect.stringMatching(/could not start.*One delivery counted.*2 \/ 10/i));
      expect(pageButton(/^Start download again/)).toBeEnabled();
    });

    it.each([undefined, "inactive"] as const)("keeps ordinary task downloads outside the pilot (%s)", async campaign => {
      mountOffer({ initialVersionId: "v2", versions: [latest, { ...selected, campaign }] });
      openWhy();
      await act(async () => { fireEvent.click(pageButton(/^Download text file/)); });
      expect(downloadMocks.downloadText).toHaveBeenCalledExactlyOnceWith("offer-instagram-post-v2.md", "Member edit", "text/markdown;charset=utf-8");
      expect(clientMocks.recordCopyFollowUp).not.toHaveBeenCalled();
    });
  });

  it("shows the offer card beside the evidence: title, price, validity and revision", () => {
    mountOffer({ latestVersionOfferRevision: 2, versions: [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", offerRevision: 2 })] });
    const card = screen.getByTestId("offer-card");
    expect(card).toHaveTextContent("Autumn set menu");
    expect(card).toHaveTextContent("HK$1,280");
    expect(card).toHaveTextContent("1 Oct 2026 to 31 Oct 2026");
    expect(card).toHaveTextContent("Revision2");
  });

  it("shows the stale banner when the latest version recorded an older revision than the offer's", () => {
    mountOffer({ latestVersionOfferRevision: 1 });
    expect(screen.getByTestId("offer-stale-banner")).toHaveTextContent(offerCopy.stale.offer_changed);
  });

  it("shows no banner when the draft was written from the current revision", () => {
    mountOffer({ latestVersionOfferRevision: 2, versions: [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", offerRevision: 2 })] });
    expect(screen.queryByTestId("offer-stale-banner")).toBeNull();
  });

  it("shows no banner before any draft exists", () => {
    mountOffer({ latestVersionOfferRevision: null, versions: [] });
    expect(screen.queryByTestId("offer-stale-banner")).toBeNull();
  });

  it("says the offer has ended, or is not confirmed, in plain words", () => {
    mountOffer({ offer: { ...offer, expired: true }, latestVersionOfferRevision: 2, versions: [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", offerRevision: 2 })] });
    expect(screen.getByTestId("offer-stale-banner")).toHaveTextContent(offerCopy.stale.offer_expired);
    cleanup();
    mountOffer({ offer: { ...offer, status: "archived" }, latestVersionOfferRevision: 2, versions: [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", offerRevision: 2 })] });
    expect(screen.getByTestId("offer-stale-banner")).toHaveTextContent(offerCopy.stale.offer_inactive);
  });

  it.each([
    ["unavailable", { offer: null }],
    ["changed", { latestVersionOfferRevision: 1 }],
    ["ended", { offer: { ...offer, expired: true }, latestVersionOfferRevision: 2, versions: [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", offerRevision: 2 })] }],
    ["inactive", { offer: { ...offer, status: "archived" as const }, latestVersionOfferRevision: 2, versions: [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", offerRevision: 2 })] }],
  ] satisfies Array<[string, Parameters<typeof mountOffer>[0]]>)("disables every Approve control while the stale-offer banner shows (%s)", (_kind, props) => {
    mountOffer(props);
    expect(screen.getByTestId("offer-stale-banner")).toBeInTheDocument();
    const approves = screen.getAllByRole("button", { name: /^Confirm this version/ });
    expect(approves.length).toBeGreaterThan(0);
    for (const button of approves) expect(button).toBeDisabled();
  });

  it("keeps the historical action without exposing an inaccessible current offer", () => {
    mountOffer({ offer: null, versions: [versionRow({ id: "ver-1", version_no: 1, approval_state: "approved", offerRevision: 1 })] });
    expect(screen.getByTestId("offer-stale-banner")).toHaveTextContent(offerCopy.stale.offer_unavailable);
    expect(screen.queryByText(offer.title)).not.toBeInTheDocument();
    openWhy();
    for (const button of screen.queryAllByRole("button", { name: /^Download text file|^Copy/ })) expect(button).toBeDisabled();
  });

  it("disables Export and Copy for an approved version once its offer has ended", () => {
    mountOffer({ offer: { ...offer, expired: true }, latestVersionOfferRevision: 2, versions: [versionRow({ id: "ver-1", version_no: 1, approval_state: "approved", offerRevision: 2 })] });
    expect(screen.getByTestId("offer-stale-banner")).toHaveTextContent(offerCopy.stale.offer_expired);
    openWhy();
    for (const name of [/^Download text file/, /^Copy/]) {
      const buttons = screen.getAllByRole("button", { name });
      for (const button of buttons) expect(button).toBeDisabled();
    }
  });

  it("judges an older approved version by its own recorded revision, not the latest draft's", () => {
    // v1 was approved from revision 1; the offer moved to revision 2 and v2 was drafted from it.
    // The server refuses to export v1 (offer_changed), so selecting it from history must not enable delivery.
    mountOffer({
      latestVersionOfferRevision: 2,
      versions: [
        versionRow({ id: "ver-2", version_no: 2, approval_state: "draft", offerRevision: 2 }),
        versionRow({ id: "ver-1", version_no: 1, approval_state: "approved", offerRevision: 1 }),
      ],
      initialVersionId: "ver-1",
    });
    expect(screen.getByTestId("offer-stale-banner")).toHaveTextContent(offerCopy.stale.offer_changed);
    openWhy();
    for (const name of [/^Download text file/, /^Copy/]) {
      for (const button of screen.getAllByRole("button", { name })) expect(button).toBeDisabled();
    }
  });

  it("shows Download beside Copy after confirming a current offer draft", () => {
    mountOffer({ latestVersionOfferRevision: 2, versions: [versionRow({ id: "ver-1", version_no: 1, approval_state: "approved", offerRevision: 2 })] });
    expect(screen.queryByTestId("offer-stale-banner")).toBeNull();
    const download = screen.getByRole("button", { name: "Download text file" });
    expect(download).toBeEnabled();
    expect(download.closest("details")).toBeNull();
    expect(within(download.closest(".delivery-card")! as HTMLElement).getByRole("button", { name: "Copy text" })).toBeEnabled();
    openWhy();
    expect(screen.getAllByRole("button", { name: "Download text file" })).toHaveLength(1);
  });

  it("maps an approve answering 409 offer_changed to the owner copy, never the code", async () => {
    clientMocks.approveVersion.mockResolvedValue({ ok: false, status: 409, error: "offer_changed" });
    mountOffer({ latestVersionOfferRevision: 2, versions: [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", offerRevision: 2 })] });
    await confirmSavedVersion("Confirm this version");
    expect(clientMocks.approveVersion).toHaveBeenCalledWith("ver-1", undefined);
    expect(toastMocks.error).toHaveBeenCalledWith(offerCopy.stale.offer_changed);
    expect(screen.getByTestId("offer-stale-banner")).toHaveTextContent(offerCopy.stale.offer_changed);
    expect(document.body.textContent ?? "").not.toContain("offer_changed");
  });

  it.each(["offer_expired", "offer_inactive"] as const)("maps 409 %s in every locale", async (code) => {
    for (const locale of ["en", "zh-HK", "zh-TW"] as const) {
      clientMocks.approveVersion.mockResolvedValue({ ok: false, status: 409, error: code });
      toastMocks.error.mockReset();
      mountOffer({ locale, latestVersionOfferRevision: 2, versions: [versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", offerRevision: 2 })] });
      const approve = copy[locale].action.approval.approve;
      await confirmSavedVersion(approve);
      expect(toastMocks.error).toHaveBeenCalledWith(copy[locale].workspace.offers.stale[code]);
      expect(document.body.textContent ?? "").not.toContain(code);
      cleanup();
    }
  });

  it("drops a refusal banner once a new draft exists, so it never outlives the state it described", async () => {
    clientMocks.approveVersion.mockResolvedValue({ ok: false, status: 409, error: "offer_changed" });
    const current = (versions: ActionDetail["versions"], revision: number | null) => {
      const value = detail(OFFER_KEY);
      value.offerId = "offer-1";
      value.versions = versions;
      return (
        <ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1" timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value} auditRows={[]} locations={[{ slug: "yik-yam", name: "Yik Yam" }]} approvedAssets={[]} offer={offer} latestVersionOfferRevision={revision} />
      );
    };
    const v1 = versionRow({ id: "ver-1", version_no: 1, approval_state: "draft", offerRevision: 2 });
    const view = renderLive(current([v1], 2));
    await confirmSavedVersion("Confirm this version");
    expect(screen.getByTestId("offer-stale-banner")).toBeInTheDocument();
    // A new draft is generated from the current offer: the page re-renders with it.
    view.rerender(current([versionRow({ id: "ver-2", version_no: 2, approval_state: "draft", offerRevision: 2 }), v1], 2));
    expect(screen.queryByTestId("offer-stale-banner")).toBeNull();
  });

  it("never offers an input for offer_id, even when the run reports it as missing", () => {
    const value = detail(OFFER_KEY);
    value.offerId = "offer-1";
    value.action.actionState = "needs_input";
    value.action.missingInputs = ["offer_id", "brand_voice"];
    renderLive(
      <ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1" timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value} auditRows={[]} locations={[{ slug: "yik-yam", name: "Yik Yam" }]} approvedAssets={[]} offer={offer} latestVersionOfferRevision={null} />,
    );
    expect(document.querySelector("#input-offer_id")).toBeNull();
    expect(document.querySelector("#input-brand_voice")).not.toBeNull();
    expect(screen.queryByLabelText(copy.en.workspace.inputs.offer_id)).toBeNull();
  });

  it("renders no offer card or banner for an ordinary action", () => {
    const value = detail(AGENT_TEMPLATES[0].key);
    renderLive(
      <ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1" timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value} auditRows={[]} locations={[{ slug: "yik-yam", name: "Yik Yam" }]} approvedAssets={[]} />,
    );
    expect(screen.queryByTestId("offer-card")).toBeNull();
    expect(screen.queryByTestId("offer-stale-banner")).toBeNull();
  });
});

describe("export step and button read first_exported_at, not delivery_state (P4.6)", () => {
  const KEY = AGENT_TEMPLATES[0].key;

  function renderVersion(version: Partial<ActionDetail["versions"][number]>) {
    const value = detail(KEY);
    value.versions = [versionRow({ id: "ver-1", version_no: 1, approval_state: "approved", approved_at: "2026-10-04T01:00:00Z", ...version })];
    value.action.latestVersion = { id: "ver-1", versionNo: 1, approvalState: "approved", deliveryState: value.versions[0].delivery_state };
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(
      <ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1" timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value} auditRows={[]} locations={[{ slug: "yik-yam", name: "Yik Yam" }]} approvedAssets={[]} />,
    );
    return root.textContent ?? "";
  }

  it("exported then published: the export stays recorded and the button offers a repeat export", () => {
    const text = renderVersion({ delivery_state: "published", first_exported_at: "2026-10-04T02:00:00Z" });
    expect(text).toContain("Export recorded");
    expect(text).toContain("Download again (already counted)");
  });

  it("exporting a published version reads as exported", () => {
    // export_output_version keeps delivery_state 'published' and only sets first_exported_at.
    const text = renderVersion({ delivery_state: "published", first_exported_at: "2026-10-04T03:00:00Z" });
    expect(text).toContain("Export recorded");
  });

  it("published but never exported: the export step is still pending", () => {
    const text = renderVersion({ delivery_state: "published", first_exported_at: null });
    expect(text).not.toContain("Export recorded");
    expect(text).not.toContain("Download again (already counted)");
  });

  it("a deleted Google reply on an exported version still shows the export", () => {
    const text = renderVersion({ delivery_state: "exported", first_exported_at: "2026-10-04T02:00:00Z" });
    expect(text).toContain("Export recorded");
    expect(text).toContain("Download again (already counted)");
  });
});

describe("copying an approved version", () => {
  const DRAFTED_KEY = AGENT_TEMPLATES[0].key;
  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    toastMocks.error.mockReset();
    toastMocks.success.mockReset();
    clientMocks.exportVersion.mockReset();
    downloadMocks.copyToClipboard.mockReset();
    clientMocks.recordCopyFollowUp.mockReset().mockResolvedValue({ ok: true, data: { id: "1" } });
  });
  afterEach(cleanup);

  function mountApproved() {
    const value = detail(DRAFTED_KEY);
    value.action.latestVersion = { id: "ver-1", versionNo: 1, approvalState: "approved", deliveryState: "exported" };
    value.versions = [versionRow({ id: "ver-1", version_no: 1, approval_state: "approved", delivery_state: "exported" })];
    renderLive(
      <ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1" timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam"
        detail={value} auditRows={[]} locations={[{ slug: "yik-yam", name: "Yik Yam" }]} approvedAssets={[]} />,
    );
  }

  it("QA21 retries a denied copy locally without losing the counted receipt", async () => {
    downloadMocks.copyToClipboard.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    clientMocks.exportVersion.mockResolvedValue({
      ok: true, data: { deliveryId: "d1", counted: true, usage: { period: "2026-12", approved_deliveries: 3, allowance: 3 } },
    });
    mountApproved();
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /^Copy text/ })[0]); });
    expect(clientMocks.recordCopyFollowUp).not.toHaveBeenCalled();
    expect(screen.getByText(/Export counted.*3 \/ 3/)).toBeVisible();
    const text = downloadMocks.copyToClipboard.mock.calls[0]?.[0] ?? "";
    expect(screen.getByRole("textbox", { name: "Text to copy" })).toHaveValue(text);
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Copy again" })[0]); });
    expect(clientMocks.exportVersion).toHaveBeenCalledOnce();
    expect(downloadMocks.copyToClipboard).toHaveBeenLastCalledWith(text);
    expect(clientMocks.recordCopyFollowUp).toHaveBeenCalledOnce();
    expect(screen.getByText(/Text copied.*3 \/ 3/)).toBeVisible();
  });

  it("does not claim the text was copied when the clipboard refused it", async () => {
    downloadMocks.copyToClipboard.mockResolvedValue(false);
    clientMocks.exportVersion.mockResolvedValue({ ok: true, data: { counted: false } });
    mountApproved();
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /^Copy text/ })[0]); });
    expect(toastMocks.error).toHaveBeenCalledWith("Clipboard unavailable; copy the text manually.");
    expect(JSON.stringify(toastMocks.success.mock.calls)).not.toContain("Approved text copied");
    expect(clientMocks.recordCopyFollowUp).not.toHaveBeenCalled();
  });

  it.each([
    ["zh-HK", "今次匯出已計咗一次。再複製唔會扣多次。", "再複製"],
    ["zh-TW", "這次匯出已計入用量。再次複製不會重複計次。", "再次複製"],
  ] as const)("QA21 localises a denied copy and retries locally in %s", async (locale, message, retry) => {
    downloadMocks.copyToClipboard.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    clientMocks.exportVersion.mockResolvedValue({
      ok: true, data: { deliveryId: "d1", counted: true, usage: { period: "2026-12", approved_deliveries: 3, allowance: 3 } },
    });
    const value = detail(DRAFTED_KEY);
    value.versions = [versionRow({ id: "ver-1", version_no: 1, approval_state: "approved", delivery_state: "exported" })];
    renderLive(<ActionDetailClient locale={locale} workspaceSlug="kam-man-house" workspaceId="ws-1" timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam"
      detail={value} auditRows={[]} locations={[{ slug: "yik-yam", name: "Yik Yam" }]} approvedAssets={[]} />);
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /^(Copy text|複製)$/ })[0]); });
    expect(screen.getByRole("status")).toHaveTextContent(message);
    expect(screen.getByRole("textbox", { name: /^(Text to copy|可複製嘅文字|可複製的文字)$/ })).toHaveValue("draft body");
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: retry })[0]); });
    expect(clientMocks.exportVersion).toHaveBeenCalledOnce();
    expect(downloadMocks.copyToClipboard).toHaveBeenCalledTimes(2);
  });

  it("still confirms a successful repeat copy", async () => {
    downloadMocks.copyToClipboard.mockResolvedValue(true);
    clientMocks.exportVersion.mockResolvedValue({ ok: true, data: { counted: false } });
    mountApproved();
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /^Copy text/ })[0]); });
    expect(toastMocks.error).not.toHaveBeenCalled();
    expect(toastMocks.success).toHaveBeenCalledWith(expect.stringContaining("Approved text copied"));
    expect(clientMocks.recordCopyFollowUp).toHaveBeenCalledWith("act-1", { versionId: "ver-1", decision: "pending", locale: "en" });
  });
});

describe("saved task answers (QA F-09, F-04)", () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  function answered(profile?: ActionDetail["profile"], role: "owner" | "manager" | "viewer" = "owner") {
    const value = detail("visibility-content");
    value.faqQuestions = [
      { key: "owner_fact_1", question: localized("What is your phone number?", "你嘅電話係？"), prefill: null, brandFactKey: "phone", saved: "+852 2345 6789" },
      { key: "owner_fact_2", question: localized("Do you take group bookings?", "接唔接團體訂位？"), prefill: null, brandFactKey: null, saved: "Groups of 6 or more, by WhatsApp" },
      { key: "owner_fact_3", question: localized("Unanswered?", "未答？"), prefill: null, brandFactKey: "opening_hours", saved: null },
    ];
    value.profile = profile;
    return renderLive(<ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1"
      timezone="Asia/Hong_Kong" role={role} inScope location="yik-yam" detail={value}
      auditRows={[]} locations={[]} approvedAssets={[]} />);
  }

  it("shows what the owner saved instead of letting the questions vanish", () => {
    answered({ ready: true, facts: {} });
    const panel = screen.getByRole("region", { name: "Your answers" });
    expect(panel.textContent).toContain("What is your phone number?");
    expect(panel.textContent).toContain("+852 2345 6789");
    expect(panel.textContent).toContain("Groups of 6 or more, by WhatsApp");
    expect(panel.textContent).not.toContain("Unanswered?");
  });

  it("saves the answers to the shop profile in one tap, keyed by profile fact or by the question", async () => {
    clientMocks.saveBrandFacts.mockResolvedValue({ ok: true, data: { brand: {} } });
    answered({ ready: true, facts: {} });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Also save to shop profile" })); });
    expect(clientMocks.saveBrandFacts).toHaveBeenCalledWith("ws-1", {
      phone: "+852 2345 6789",
      "Do you take group bookings?": "Groups of 6 or more, by WhatsApp",
    });
    expect(toastMocks.success).toHaveBeenCalledWith("Saved to your shop profile");
  });

  it("marks answers already in the profile and only sends the rest", async () => {
    clientMocks.saveBrandFacts.mockResolvedValue({ ok: true, data: { brand: {} } });
    answered({ ready: true, facts: { phone: "+852 2345 6789" } });
    expect(screen.getByRole("region", { name: "Your answers" }).textContent).toContain("In your shop profile");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Also save to shop profile" })); });
    expect(clientMocks.saveBrandFacts).toHaveBeenCalledWith("ws-1", { "Do you take group bookings?": "Groups of 6 or more, by WhatsApp" });
  });

  it("hides the save once everything is in the profile", () => {
    answered({ ready: true, facts: { phone: "+852 2345 6789", "Do you take group bookings?": "Groups of 6 or more, by WhatsApp" } });
    expect(screen.queryByRole("button", { name: "Also save to shop profile" })).toBeNull();
  });

  it("sends the owner to set up the profile first rather than picking a voice for them", () => {
    answered({ ready: false, facts: {} });
    expect(screen.queryByRole("button", { name: "Also save to shop profile" })).toBeNull();
    expect(screen.getByRole("link", { name: "Open shop profile" }).getAttribute("href")).toBe("/en/owner/kam-man-house/business/profile");
  });

  it("offers the profile save to owners only; a manager can still edit answers", () => {
    answered({ ready: true, facts: {} }, "manager");
    expect(screen.queryByRole("button", { name: "Also save to shop profile" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit answers" })).toBeEnabled();
  });

  it("reopens the answers form with the saved values", () => {
    answered({ ready: true, facts: {} });
    fireEvent.click(screen.getByRole("button", { name: "Edit answers" }));
    expect((screen.getByLabelText("What is your phone number?") as HTMLTextAreaElement).value).toBe("+852 2345 6789");
    expect(screen.queryByRole("region", { name: "Your answers" })).toBeNull();
  });

  it("shows a viewer the answers without controls", () => {
    answered({ ready: true, facts: {} }, "viewer");
    expect(screen.getByRole("region", { name: "Your answers" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit answers" })).toBeNull();
  });
});

describe("saved answers beyond the scan's FAQ questions (QA F-09 re-test, 2026-12-12)", () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  function typed(templateKey: TemplateKey, ownerAnswers: NonNullable<ActionDetail["ownerAnswers"]>, profile: ActionDetail["profile"] = { ready: true, facts: {} }) {
    const value = detail(templateKey);
    value.faqQuestions = [];
    value.ownerAnswers = ownerAnswers;
    value.profile = profile;
    return renderLive(<ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1"
      timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value}
      auditRows={[]} locations={[]} approvedAssets={[]} />);
  }

  it("keeps an approved claim and booking link visible after the draft used them", () => {
    typed("ig-bio", [
      { key: "approved_claim", saved: "Handmade noodles since 1998", profileFactKey: null },
      { key: "cta_link", saved: "https://example.test/book", profileFactKey: "booking_contact" },
    ]);
    const panel = screen.getByRole("region", { name: "Your answers" });
    expect(panel.textContent).toContain("Approved claim");
    expect(panel.textContent).toContain("Handmade noodles since 1998");
    expect(panel.textContent).toContain("https://example.test/book");
  });

  it("sends only answers with a profile field to the shop profile", async () => {
    clientMocks.saveBrandFacts.mockResolvedValue({ ok: true, data: { brand: {} } });
    typed("ig-bio", [
      { key: "approved_claim", saved: "Handmade noodles since 1998", profileFactKey: null },
      { key: "cta_link", saved: "https://example.test/book", profileFactKey: "booking_contact" },
    ]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Also save to shop profile" })); });
    expect(clientMocks.saveBrandFacts).toHaveBeenCalledWith("ws-1", { booking_contact: "https://example.test/book" });
  });

  it("offers no profile save when no answer has a profile field", () => {
    typed("ig-bio", [{ key: "approved_claim", saved: "Handmade noodles since 1998", profileFactKey: null }]);
    expect(screen.getByRole("region", { name: "Your answers" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Also save to shop profile" })).toBeNull();
  });

  it("keeps FAQ answers visible when the scan supplied no questions", () => {
    typed("visibility-content", [
      { key: "owner_fact_1", saved: "We seat 40 people", profileFactKey: null },
      { key: "owner_fact_2", saved: "Book by WhatsApp", profileFactKey: null },
    ]);
    const panel = screen.getByRole("region", { name: "Your answers" });
    expect(panel.textContent).toContain("We seat 40 people");
    expect(panel.textContent).toContain("Book by WhatsApp");
  });

  it("keeps typed answers visible beside Kinnso's follow-up questions, without Edit answers (website-basics run, 2026-12-12)", () => {
    const value = detail("website-basics");
    value.faqQuestions = [];
    value.ownerAnswers = [{ key: "approved_claim", saved: "Handmade noodles since 1998", profileFactKey: null }];
    value.profile = { ready: true, facts: {} };
    value.action = { ...value.action, actionState: "needs_input", missingInputs: ["What the business does"] };
    renderLive(<ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1"
      timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value}
      auditRows={[]} locations={[]} approvedAssets={[]} />);
    expect(screen.getByLabelText("What the business does")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Your answers" }).textContent).toContain("Handmade noodles since 1998");
    expect(screen.queryByRole("button", { name: "Edit answers" })).toBeNull();
  });

  it("reopens the form with the typed answers", () => {
    typed("ig-bio", [{ key: "cta_link", saved: "https://example.test/book", profileFactKey: "booking_contact" }]);
    fireEvent.click(screen.getByRole("button", { name: "Edit answers" }));
    expect((screen.getByLabelText("CTA link") as HTMLInputElement).value).toBe("https://example.test/book");
  });
});

describe("task answers after reload and confirm", () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it("reopens Kinnso's follow-up questions from the saved run after a reload", () => {
    const value = detail("website-basics");
    value.action = { ...value.action, actionState: "needs_input", missingInputs: [] };
    value.ownerAnswers = [{ key: "approved_claim", saved: "Handmade noodles since 1998", profileFactKey: null }];
    value.runs = [{
      id: "facts-run", action_id: "act-1", agent_key: "website_basics", state: "succeeded", error: null,
      created_at: "2026-12-12T08:00:00Z", finished_at: "2026-12-12T08:00:20Z",
      facts_needed: ["What the business does"],
    }];
    renderLive(<ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1"
      timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value}
      auditRows={[]} locations={[]} approvedAssets={[]} />);
    expect(screen.getByLabelText("What the business does")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Write a draft$/ })).toBeNull();
    expect(screen.getByRole("region", { name: "Your answers" }).textContent).toContain("Handmade noodles since 1998");
  });

  it("keeps saved answers visible while a draft is waiting to be confirmed", () => {
    const value = detail("ig-bio");
    value.versions = [versionRow({ id: "v1", version_no: 1, approval_state: "draft" })];
    value.ownerAnswers = [{ key: "approved_claim", saved: "Handmade noodles since 1998", profileFactKey: null }];
    renderLive(<ActionDetailClient locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1"
      timezone="Asia/Hong_Kong" role="owner" inScope location="yik-yam" detail={value}
      auditRows={[]} locations={[]} approvedAssets={[]} />);
    expect(screen.getByRole("region", { name: "Your answers" }).textContent).toContain("Handmade noodles since 1998");
    expect(screen.queryByRole("button", { name: "Edit answers" })).toBeNull();
  });
});
