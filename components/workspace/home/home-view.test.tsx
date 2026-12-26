import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/en/owner/shop",
  useSearchParams: () => new URLSearchParams(),
}))
const workspaceId = "47880b7e-61ea-43b2-8f9e-19c40b688b6c"
const page = vi.hoisted(() => vi.fn())
vi.mock("@/lib/workspace/page-context", () => ({ loadOwnerPage: page }))
function openHome(locale = "en", role = "owner", locationScope: string[] | null = null) {
  const locations = [{ id: "b", slug: "branch", name: "Branch" }]
  page.mockResolvedValue({
    locale, workspaceSlug: "shop", locationSlug: "branch", locations, query: {},
    ctx: { workspace: { id: workspaceId, market: "hk", timezone: "Asia/Hong_Kong" }, locations },
    membership: { role, locationScope, workspaceId, userId: "user" },
  })
  return WorkspaceHome({ params: Promise.resolve({ locale, workspaceSlug: "shop" }) })
}
vi.mock("@/lib/workspace/queries-pages", () => ({ getHomeBrief: async () => brief() }))
vi.mock("@/lib/workspace/problems", () => ({ loadWorkspaceProblems: async () => null }))
vi.mock("@/lib/workspace/getting-started", () => ({ loadGettingStarted: async () => null }))

import WorkspaceHome from "@/app/[locale]/owner/[workspaceSlug]/(today)/page"
import { HomeView } from "./home-view"
import type { HomeBrief } from "@/lib/workspace/queries-pages"
import type { ActionOverview } from "@/lib/workspace/overview"

const action = {
  id: "action-1",
  templateKey: "google-post",
  title: { en: "Post this week's update", "zh-HK": "貼今個星期更新", "zh-TW": "貼這個星期更新" },
  summary: { en: "A short update is ready to review.", "zh-HK": "有個短更新等你睇。", "zh-TW": "有個短更新等你確認。" },
  priority: "high",
  effortMinutes: 10,
  displayPhase: { en: "Draft", "zh-HK": "草稿", "zh-TW": "草稿" },
  evidence: {
    factType: "Observed",
    detail: { en: "The profile has no post this week.", "zh-HK": "今個星期未有帖文。", "zh-TW": "這個星期沒有貼文。" },
    observedAt: "2026-11-10T02:00:00.000Z",
  },
  latestVersion: { id: "version-1", versionNo: 2, approvalState: "draft", deliveryState: "not_started" },
} as unknown as ActionOverview

function brief(overrides: Partial<HomeBrief> = {}): HomeBrief {
  return {
    locationSlug: "branch",
    location: null,
    snapshot: { id: "snap-1" } as HomeBrief["snapshot"],
    priority: action,
    openActions: [action],
    openActionCount: 3,
    month: { resolved: 2, regressed: null, awaitingApproval: 1, completed: 4, measured: 3 },
    drafts: 1,
    ...overrides,
  } as HomeBrief
}

describe("owner home v2", () => {
  afterEach(() => vi.unstubAllEnvs())

  it.each([
    ["true", "true"], ["false", "true"], ["true", "false"], ["false", "false"],
  ])("keeps a scoped Tasks path when Home=%s and Studio=%s", async (home, studio) => {
    vi.stubEnv("VERCEL_ENV", "preview")
    vi.stubEnv("CONVERSATION_HOME_ENABLED", home)
    vi.stubEnv("CONVERSATION_STUDIO_ENABLED", studio)
    const html = renderToStaticMarkup(await openHome())
    if (home === "true" && studio === "true") {
      expect(html).toContain("Ask Kinnso to write or change something")
      for (const ask of ["write_ig", "reply_reviews", "plan_week"]) {
        expect(html).toContain(`href="/en/owner/shop/conversation?new=1&amp;ask=${ask}&amp;location=branch"`)
      }
      expect(html.match(/ask=/g)).toHaveLength(3)
    } else {
      expect(html).not.toContain("/conversation")
      expect(html).not.toContain("ask Kinnso")
      expect(html).toContain('href="/en/owner/shop/actions?location=branch"')
    }
    expect(html).not.toContain("assistant-launcher")
  })

  it.each([
    ["en", "Promote an offer"], ["zh-HK", "推廣優惠"], ["zh-TW", "推廣優惠"],
  ])("replaces only the Instagram goal for eligible editors in %s", async (locale, label) => {
    vi.stubEnv("CONVERSATION_HOME_ENABLED", "true")
    vi.stubEnv("CONVERSATION_STUDIO_ENABLED", "true")
    vi.stubEnv("OFFER_PROMOTIONS_ENABLED", "true")
    vi.stubEnv("STUDIO_CAMPAIGN_ENABLED", "true")
    vi.stubEnv("STUDIO_CAMPAIGN_WORKSPACE_IDS", workspaceId)
    for (const [role, scope, eligible] of [
      ["owner", null, true], ["manager", ["b"], true], ["manager", ["a"], false], ["viewer", null, false],
    ] as const) {
      const html = renderToStaticMarkup(await openHome(locale, role, scope && [...scope]))
      expect(html.match(/ask=/g)).toHaveLength(3)
      expect(html).toContain("ask=reply_reviews")
      expect(html).toContain("ask=plan_week")
      if (eligible) {
        expect(html).toContain(`href="/${locale}/owner/shop/conversation?new=1&amp;ask=promote_offer&amp;location=branch"`)
        expect(html).toContain(label)
        expect(html).not.toContain("ask=write_ig")
      } else {
        expect(html).not.toContain("ask=promote_offer")
        expect(html).toContain("ask=write_ig")
      }
    }
  })

  it("leads with one next step and its action link", () => {
    const html = renderToStaticMarkup(<HomeView locale="en" workspaceSlug="shop" timezone="Asia/Hong_Kong" locations={[{ slug: "branch", name: "Branch" }]} brief={brief()} role="owner" studioEnabled />)
    expect(html).toContain("One next step, the drafts waiting for you")
    expect(html).toContain("Next step")
    expect(html).toContain("Post this week&#x27;s update")
    expect(html).toContain("/en/owner/shop/actions/action-1?version=version-1")
    expect(html).toContain("Review draft")
  })

  it.each([
    ["en", "View copy", "Open task"],
    ["zh-HK", "查看文案", "開始做"],
    ["zh-TW", "查看文案", "開始做"],
  ] as const)("links to the exported version and reserves the copy label for promotions in %s", (locale, viewCopy, open) => {
    for (const [templateKey, displayPhaseKey, deliveryState, label] of [
      ["offer-instagram-post", "exported", "exported", viewCopy],
      ["offer-google-post", "exported", "exported", viewCopy],
      ["gbp-post", "exported", "exported", open],
      ["offer-google-post", "approved_export_ready", "export_ready", open],
    ] as const) {
      const priority: ActionOverview = {
        ...action,
        id: "saved-task",
        templateKey,
        displayPhaseKey,
        approvalState: "approved",
        deliveryState,
        latestVersion: { id: "saved-version", versionNo: 3, approvalState: "approved", deliveryState },
      }
      const html = renderToStaticMarkup(<HomeView locale={locale} workspaceSlug="shop" timezone="Asia/Hong_Kong" locations={[]}
        brief={brief({ priority, openActions: [priority, action] })} role="owner" />)
      const link = html.match(/<a [^>]*href="([^"]+\/actions\/saved-task\?[^"]+)"[^>]*>([^<]*)/)
      expect(link?.[1]).toBe(`/${locale}/owner/shop/actions/saved-task?version=saved-version&amp;location=branch`)
      expect(link?.[2]).toBe(label)
    }
  })

  it("shows the month as effort counts and never a score", () => {
    const html = renderToStaticMarkup(<HomeView locale="en" workspaceSlug="shop" timezone="Asia/Hong_Kong" locations={[]} brief={brief()} role="owner" />)
    expect(html).toContain("This month")
    expect(html).toContain(">4<")
    expect(html).not.toMatch(/score|overall/i)
  })

  it("asks for one location instead of aggregating an all-locations brief", () => {
    const html = renderToStaticMarkup(<HomeView locale="en" workspaceSlug="shop" timezone="Asia/Hong_Kong" locations={[{ slug: "a", name: "A" }, { slug: "b", name: "B" }]} brief={brief({ locationSlug: "all", priority: null, openActions: [], openActionCount: 0 })} role="owner" />)
    expect(html).toContain("Choose one location to see its next step")
    expect(html).not.toContain("aggregate")
  })

  it("does not show a blank source or an empty evidence detail in the why disclosure", () => {
    const withoutDetail = {
      ...action,
      evidence: { factType: "Observed", source: "", detail: { en: "", "zh-HK": "", "zh-TW": "" }, observedAt: "2026-11-10T02:00:00.000Z" },
    } as unknown as ActionOverview
    const html = renderToStaticMarkup(<HomeView locale="en" workspaceSlug="shop" timezone="Asia/Hong_Kong" locations={[]} brief={brief({ priority: withoutDetail })} role="owner" />)
    expect(html).toContain("Why this?")
    expect(html).toContain("Observed ·")
    expect(html).not.toContain("Observed  ·")
    expect(html).not.toContain("<p></p>")
  })

  it.each([
    ["en", "A scan finding does not measure effects on customers, search rankings or clicks."],
    ["zh-HK", "掃描發現唔代表已量度到對顧客、搜尋排名或者點擊嘅影響。"],
    ["zh-TW", "掃描發現不代表已量測對顧客、搜尋排名或點擊的影響。"],
  ] as const)("separates unmeasured effects from the observed finding in %s", (locale, limitation) => {
    const html = renderToStaticMarkup(<HomeView locale={locale} workspaceSlug="shop" timezone="Asia/Hong_Kong" locations={[]} brief={brief()} role="owner" />)
    expect(html).toContain(limitation)
    expect(html).toMatch(/fact-unknown[^]*<\/span>[^]*does not measure|fact-unknown[^]*<\/span>[^]*掃描發現/)
  })

  it("starts an unscanned shop with the free scan", () => {
    const html = renderToStaticMarkup(<HomeView locale="en" workspaceSlug="shop" timezone="Asia/Hong_Kong" locations={[{ slug: "a", name: "A" }]} brief={brief({ snapshot: null, priority: null, openActions: [], openActionCount: 0 })} role="owner" />)
    expect(html).toContain("Start with one free scan")
    expect(html).toContain("/en/scan")
  })

  it("QA24 lists draft-ready and changes-requested work separately from generating and closed tasks", () => {
    const waiting = [
      ["draft", "draft_ready", "Version one"],
      ["changes", "changes_requested", "Version two"],
      ["generating", "generating", "Still writing"],
      ["closed", "measured", "Already measured"],
    ].map(([id, displayPhaseKey, text]) => ({
      ...action, id, title: { en: text, "zh-HK": text, "zh-TW": text }, displayPhaseKey,
      latestVersion: { id: `version-${id}`, versionNo: 1, approvalState: displayPhaseKey === "changes_requested" ? "changes_requested" : "draft",
        deliveryState: "not_requested" },
    })) as unknown as ActionOverview[]
    const html = renderToStaticMarkup(<HomeView locale="en" workspaceSlug="shop" timezone="Asia/Hong_Kong" locations={[]}
      brief={brief({ priority: null, openActions: waiting, openActionCount: 4, month: { resolved: null, regressed: null, awaitingApproval: 2, completed: 1, measured: 1 } })}
      role="owner" />)
    expect(html).toContain("Version one")
    expect(html).toContain("Version two")
    expect(html).not.toContain("Still writing")
    expect(html).toContain("version=version-draft")
    expect(html).toContain("version=version-changes")
    expect(html).toMatch(/Waiting for you[\s\S]*?>2<\/dd>/)
  })
})

describe("Today scan-age note (QA F-07)", () => {
  const NOW = new Date("2026-12-11T04:00:00Z")
  it("says the next step rests on an old scan and links to Results", () => {
    const html = renderToStaticMarkup(<HomeView locale="en" workspaceSlug="shop" timezone="Asia/Hong_Kong" locations={[]} now={NOW}
      brief={brief({ snapshot: { id: "snap-1", observedAt: "2026-10-16T02:00:00Z" } as HomeBrief["snapshot"] })} role="owner" />)
    expect(html).toContain("Based on the scan from 16 Oct")
    expect(html).toContain("8 weeks ago")
    expect(html).toContain('href="/en/owner/shop/insights?location=branch"')
  })

  it("stays quiet for a recent scan", () => {
    const html = renderToStaticMarkup(<HomeView locale="zh-HK" workspaceSlug="shop" timezone="Asia/Hong_Kong" locations={[]} now={NOW}
      brief={brief({ snapshot: { id: "snap-1", observedAt: "2026-12-01T02:00:00Z" } as HomeBrief["snapshot"] })} role="owner" />)
    expect(html).not.toContain("home-v2-scan-age")
  })
})
