// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { act, cleanup, fireEvent, render as renderLive, screen } from "@testing-library/react";

const clientMocks = vi.hoisted(() => ({ createObjectiveAction: vi.fn() }));
const toastMocks = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), message: vi.fn() }));
vi.mock("@/lib/workspace/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createObjectiveAction: clientMocks.createObjectiveAction,
}));
vi.mock("sonner", () => ({ toast: toastMocks }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/en/owner/kam-man-house/create",
  useSearchParams: () => new URLSearchParams(),
}));

import { CreateView, type CreateViewProps } from "@/components/workspace/create-view";
import { copy } from "@/lib/copy";
import { isOfferTemplate, TEMPLATES } from "@/lib/workspace/templates";
import { stashNewTaskGoal } from "@/lib/workspace/new-task-handoff";
import { getMessages } from "@/lib/i18n";

/**
 * The registry is the source of truth for both the split and the badges.
 * Offer-backed templates are reached from Offers, not from an objective (R11).
 */
const AGENT_TEMPLATES = TEMPLATES.filter((template) => template.agentKey !== null && !isOfferTemplate(template));
const LEAD_KEYS = ["review-response", "visibility-content", "website-basics"] as const;

function render(overrides: Partial<CreateViewProps> = {}) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(
    <CreateView
      locale="en"
      workspaceSlug="kam-man-house"
      workspaceId="ws-1"
      role="owner"
      inScope
      location="yik-yam"
      locationId="loc-1"
      locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
      openActions={[]}
      {...overrides}
    />,
  );
  return root;
}

function cardTitles(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll(".goal-card h2")).map((node) => node.textContent?.trim() ?? "");
}

describe("CreateView goal ordering", () => {
  it("leads with review reply, FAQ and website basics, in that order", () => {
    const titles = cardTitles(render());
    const labels = copy.en.workspace.templates;
    expect(titles.slice(0, LEAD_KEYS.length)).toEqual(LEAD_KEYS.map((key) => labels[key].title));
  });

  it("keeps every agent-backed capability except offer-backed ones (reached from Offers) reachable, exactly once", () => {
    const titles = cardTitles(render());
    const labels = copy.en.workspace.templates;
    const expected = AGENT_TEMPLATES.map((template) => labels[template.key].title);
    expect(titles.slice().sort()).toEqual(expected.slice().sort());
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("offers neither offer template: offer actions are created only from an offer", () => {
    const titles = cardTitles(render());
    const labels = copy.en.workspace.templates;
    expect(titles).not.toContain(labels["offer-instagram-post"].title);
    expect(titles).not.toContain(labels["offer-google-post"].title);
    expect(TEMPLATES.filter(isOfferTemplate).map((t) => t.key)).toEqual(["offer-instagram-post", "offer-google-post"]);
  });

  it.each(["en", "zh-HK", "zh-TW"] as const)("shows only three goals until other writing is opened (%s)", locale => {
    const root = render({ locale });
    const more = root.querySelector("details.other-goals")!;
    expect(more).not.toBeNull();
    expect(more.hasAttribute("open")).toBe(false);
    expect(more.querySelector("summary")?.textContent).toBe(locale === "en" ? "Other ways to write" : "其他寫法");
    const face = [...root.querySelectorAll(".goal-card")].filter(card => !card.closest("details"));
    expect(face.map(card => card.querySelector("h2")?.textContent)).toEqual(LEAD_KEYS.map(key => copy[locale].workspace.templates[key].title));
    expect(cardTitles(root).length).toBe(AGENT_TEMPLATES.length);
  });

  it("keeps secondary evidence-led goals in the disclosure and starts on a visible lead goal", () => {
    const root = render({ openActions: [{ id: "social", templateKey: "social-post", evidence: "A social opportunity", freshness: "today", factType: "Observed" }] });
    expect(root.querySelector(".goal-card.is-selected h2")?.textContent).toBe("Reply to unanswered Google reviews");
    expect(root.querySelector("details .goal-card h2")?.textContent).toBeTruthy();
    expect(root.querySelector('[role="tablist"]')).toBeNull();
  });

});

describe("CreateView capability labelling", () => {
  // Guards the condition, not the four Beta instances: a template promoted or
  // demoted in lib/workspace/templates.ts is covered without editing this test.
  it.each(AGENT_TEMPLATES.map((t) => [t.key, t.capability] as const))(
    "labels %s with its real capability (%s); Live needs no badge",
    (key, capability) => {
      const root = render();
      const title = copy.en.workspace.templates[key].title;
      const card = Array.from(root.querySelectorAll(".goal-card")).find(
        (node) => node.querySelector("h2")?.textContent?.trim() === title,
      );
      expect(card, `no card rendered for ${key}`).toBeTruthy();
      if (capability === "Live") expect(card?.querySelector(".cap-live")).toBeNull();
      else expect(card?.textContent).toContain(capability);
    },
  );

  it("shows Beta on exactly the templates the registry calls Beta", () => {
    const root = render();
    const labels = copy.en.workspace.templates;
    const betaTitles = Array.from(root.querySelectorAll(".goal-card"))
      .filter((node) => node.textContent?.includes("Beta"))
      .map((node) => node.querySelector("h2")?.textContent?.trim());
    const expected = AGENT_TEMPLATES.filter((t) => t.capability === "Beta").map((t) => labels[t.key].title);
    expect(betaTitles.slice().sort()).toEqual(expected.slice().sort());
    expect(expected.length).toBeGreaterThan(0);
  });
});

describe("CreateView and the AI drafting limit", () => {
  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    clientMocks.createObjectiveAction.mockReset().mockResolvedValue({ ok: true, data: { actionId: "act-new", runError: "ai_budget_reached" } });
    toastMocks.error.mockReset();
  });
  afterEach(cleanup);

  it.each([
    ["en", "Anything to add? (optional)", "Start writing"],
    ["zh-HK", "有冇嘢想補充？（可以唔填）", "開始寫稿"],
    ["zh-TW", "有沒有想補充的？（可以不填）", "開始寫稿"],
  ] as const)("says in %s that the action exists but today's drafting limit was reached", async (locale, field, button) => {
    renderLive(
      <CreateView
        locale={locale}
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        role="owner"
        inScope
        location="yik-yam"
        locationId="loc-1"
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        openActions={[]}
      />,
    );
    fireEvent.change(screen.getByLabelText(field), { target: { value: "Promote this week's lunch set warmly" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(button) }));
    });
    expect(clientMocks.createObjectiveAction).toHaveBeenCalledOnce();
    expect(toastMocks.error).toHaveBeenCalledWith(getMessages(locale).budget.aiLimit);
  });
});

describe("CreateView while AI drafting is paused (P3.5d)", () => {
  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    clientMocks.createObjectiveAction.mockReset().mockResolvedValue({ ok: true, data: { actionId: "act-new", runError: "ai_paused" } });
    toastMocks.error.mockReset();
  });
  afterEach(cleanup);

  it.each([
    ["en", "Anything to add? (optional)", "Start writing"],
    ["zh-HK", "有冇嘢想補充？（可以唔填）", "開始寫稿"],
    ["zh-TW", "有沒有想補充的？（可以不填）", "開始寫稿"],
  ] as const)("says in %s that the action exists but AI drafting is paused", async (locale, field, button) => {
    renderLive(
      <CreateView
        locale={locale}
        workspaceSlug="kam-man-house"
        workspaceId="ws-1"
        role="owner"
        inScope
        location="yik-yam"
        locationId="loc-1"
        locations={[{ slug: "yik-yam", name: "Yik Yam" }]}
        openActions={[]}
      />,
    );
    fireEvent.change(screen.getByLabelText(field), { target: { value: "Promote this week's lunch set warmly" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(button) }));
    });
    expect(clientMocks.createObjectiveAction).toHaveBeenCalledOnce();
    expect(toastMocks.error).toHaveBeenCalledWith(getMessages(locale).pause.ai);
  });
});


it("keeps the selected goal's fact-type labels inside a closed explanation", () => {
  const root = render({ locale: "zh-HK" });
  const facts = root.querySelector(".fact-stack")!;
  expect(facts.closest("details")?.hasAttribute("open")).toBe(false);
  expect(facts.closest("details")?.querySelector("summary")?.textContent).toBe("點解咁講");
  expect(root.querySelector(".page-intro")?.textContent ?? "").not.toContain("Agent");
});

describe("CreateView from Ask Kinnso's Make this a task", () => {
  afterEach(() => {
    cleanup();
    window.sessionStorage.clear();
  });

  it("preselects the template and fills in the owner's words until the owner edits them", () => {
    stashNewTaskGoal("social-post", "Write an Instagram post about our new mango dessert");
    renderLive(
      <CreateView locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1" role="owner" inScope location="yik-yam" locationId="loc-1" locations={[{ slug: "yik-yam", name: "Yik Yam" }]} openActions={[]} initialTemplate="social-post" />,
    );
    const field = screen.getByLabelText(copy.en.workspaceActions.create.objectiveLabel) as HTMLTextAreaElement;
    expect(field.value).toBe("Write an Instagram post about our new mango dessert");
    expect(document.activeElement).toBe(field);
    const selected = document.querySelector(".goal-card.is-selected h2");
    expect(selected?.textContent).toBe(copy.en.workspace.templates["social-post"].title);
    expect(selected?.closest("details")?.open).toBe(true);
    fireEvent.change(field, { target: { value: "Post about the mango dessert this weekend" } });
    expect(field.value).toBe("Post about the mango dessert this weekend");
    // Spent: a later visit to the form starts empty.
    expect(window.sessionStorage.length).toBe(0);
  });

  it("ignores words stashed for another template and an unknown template", () => {
    stashNewTaskGoal("review-response", "Reply to reviews");
    renderLive(
      <CreateView locale="en" workspaceSlug="kam-man-house" workspaceId="ws-1" role="owner" inScope location="yik-yam" locationId="loc-1" locations={[{ slug: "yik-yam", name: "Yik Yam" }]} openActions={[]} initialTemplate="not-a-template" />,
    );
    const field = screen.getByLabelText(copy.en.workspaceActions.create.objectiveLabel) as HTMLTextAreaElement;
    expect(field.value).toBe("");
    expect(document.querySelector(".goal-card.is-selected h2")?.textContent).toBe(copy.en.workspace.templates["review-response"].title);
  });
});

it("keeps the viewer's creation page read-only with an Ask owner primary", () => {
  const root = render({ role: "viewer", locale: "zh-HK" });
  expect(root.querySelector(".create-review-layout button.w-full")?.textContent).toContain("問店主改");
  expect(root.querySelector(".create-review-layout button.w-full")?.hasAttribute("disabled")).toBe(true);
  expect(root.querySelector(".role-notice")?.textContent).toBe("你睇到，改要問店主。");
});

describe("New task on a phone (QA F-10)", () => {
  beforeEach(() => {
    if (!window.matchMedia)
      window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    clientMocks.createObjectiveAction.mockReset().mockResolvedValue({ ok: true, data: { actionId: "act-new" } });
    toastMocks.error.mockReset();
  });
  afterEach(cleanup);

  it("drops the 'Your idea' badge and keeps the scan badge only where a scan backs the card", () => {
    const root = render({ openActions: [{ id: "a1", templateKey: "review-response", evidence: "3 reviews without a reply", freshness: "today", factType: "Observed" }] });
    expect(root.textContent).not.toContain("Your idea");
    expect(root.querySelector(".goal-card")?.textContent).toContain("From your scan");
    expect(root.querySelectorAll(".goal-card").length).toBeGreaterThan(1);
    expect(root.querySelectorAll(".goal-card")[1].textContent).not.toContain("From your scan");
  });

  it("uses a neutral example, and lists what Kinnso may ask for without warning icons", () => {
    const root = render({ openActions: [{ id: "a1", templateKey: "review-response", evidence: "3 reviews", freshness: "today", factType: "Observed" }] });
    expect((root.querySelector("#objective") as HTMLTextAreaElement).placeholder).not.toMatch(/lunch/i);
    const inputs = root.querySelector(".required-inputs")!;
    expect(inputs.textContent).toContain("Kinnso may ask you for");
    expect(inputs.querySelector(".lucide-triangle-alert, .lucide-alert-triangle")).toBeNull();
    expect(inputs.textContent).toContain("from your scan");
  });

  it("puts Start writing in the chosen task's card, before what Kinnso may ask for", () => {
    const card = render().querySelector(".create-choice")!;
    const start = Array.from(card.querySelectorAll("button")).find((node) => node.textContent?.includes("Start writing"))!;
    expect(start).toBeDefined();
    expect(start.compareDocumentPosition(card.querySelector(".required-inputs")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(render().querySelector(".usage-before-generation button")).toBeNull();
  });

  it("starts without typing anything: the optional field falls back to the task itself", async () => {
    renderLive(<CreateView locale="zh-HK" workspaceSlug="kam-man-house" workspaceId="ws-1" role="owner" inScope location="yik-yam" locationId="loc-1" locations={[{ slug: "yik-yam", name: "Yik Yam" }]} openActions={[]} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /開始寫稿/ })); });
    expect(toastMocks.error).not.toHaveBeenCalled();
    expect(clientMocks.createObjectiveAction).toHaveBeenCalledWith(expect.objectContaining({ template_key: "review-response", objective: copy["zh-HK"].workspace.templates["review-response"].title }));
  });
});
