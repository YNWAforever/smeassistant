// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/en/owner/kam-man-house/insights", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { buildAeoTrendModel } from "@/lib/trends/aeo-trend-model";
import { buildTrendModel } from "@/lib/trends/history-model";
import { branchInstagramCopy } from "@/lib/copy-branch-instagram";
import { comparisonReasonText } from "@/lib/workspace/format";
import type { InsightsModel } from "@/lib/workspace/queries-pages";
import { InsightsView, insightsLeadSentence } from "./insights-view";

const location = { id: "loc-1", slug: "yik-yam", name: "Yik Yam Street", address: null, district: null, isPrimary: true, placeId: "p1" };
const at = "2026-08-25T01:42:00Z";

function model(overrides: Partial<InsightsModel> = {}): InsightsModel {
  return {
    locationSlug: "yik-yam",
    location,
    series: [{ snapshotId: "s1", observedAt: at, score: 62, coverage: 0.9, comparable: false, incomparableReason: null }],
    trend: buildTrendModel(null),
    aeoTrend: buildAeoTrendModel([{ job_id: "j1", surface: "ai_overview", cited: true, captured_at: at }]),
    metricCards: [
      { metricKey: "gbp.response_rate_pct", before: 18, after: 46, delta: 28, factType: "Attributed", observedAt: at },
      { metricKey: "aeo.ai_citation_count", before: null, after: 1, delta: null, factType: "Unknown", observedAt: at },
    ],
    ledgerComparable: true,
    ledger: { resolved: ["ig.bio_cta"], regressed: [], decayed: [] },
    perLocation: [],
    deliveries: [{ action_id: "a1", template_key: "ig-bio", title: { en: "Rewrite the bio", "zh-HK": "重寫簡介（港）", "zh-TW": "重寫簡介（台）" }, version_id: "ver-old", version_no: 1, mode: "copy", channel: null, delivered_at: at }],
    ...overrides,
  };
}

function render(locale: "en" | "zh-HK" | "zh-TW", overrides: Partial<InsightsModel> = {}, studioHref?: string) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(<InsightsView locale={locale} workspaceSlug="kam-man-house" timezone="Asia/Hong_Kong" locations={[{ slug: location.slug, name: location.name }]} model={model(overrides)} studioHref={studioHref} />);
  return root;
}

it("offers a continue-in-Studio link only when the deployment configures it", () => {
  const linked = render("en", {}, "/en/owner/kam-man-house/conversation?location=yik-yam");
  const link = linked.querySelector(".owner-studio-link");
  expect(link?.textContent).toContain("Ask Kinnso");
  expect(link?.getAttribute("href")).toBe("/en/owner/kam-man-house/conversation?location=yik-yam");
  expect(render("en").querySelector(".owner-studio-link")).toBeNull();
});

describe("InsightsView", () => {
  it("shows an attributed card's earlier value instead of claiming there is none", () => {
    const cards = Array.from(render("en").querySelectorAll(".metric-change-card"));
    expect(cards[0].textContent).toContain("From 18");
    expect(cards[0].textContent).not.toContain("No comparable earlier value");
    expect(cards[1].textContent).toContain("No comparable earlier value");
  });

  it("opens the explanation with before and after, with series and presence rates still closed", () => {
    const root = render("zh-HK");
    const why = root.querySelector("details.insights-why");
    expect(why?.children[1].classList.contains("before-after-grid")).toBe(true);
    expect(why?.children[1].textContent).toContain("18 → 46");
    for (const selector of [".insights-series-disclosure", ".insights-presence-disclosure"]) {
      const disclosure = why?.querySelector(selector);
      expect(disclosure?.tagName).toBe("DETAILS");
      expect(disclosure?.hasAttribute("open")).toBe(false);
    }
    expect(why?.querySelector(".trend-card table")?.closest("details")?.classList.contains("insights-series-disclosure")).toBe(true);
    expect(why?.querySelector(".surface-trend-card")?.closest("details")?.classList.contains("insights-presence-disclosure")).toBe(true);
  });

  it("does not invent an earlier value for unknown facts", () => {
    const cards = Array.from(render("en").querySelectorAll(".metric-change-card"));
    expect(cards[1].querySelector("h2")?.textContent).toBe("— → 1");
    expect(cards[1].textContent).toContain("No comparable earlier value");
  });

  it("keeps the comparison limitation first when no metric values are available", () => {
    const why = render("en", { metricCards: [] }).querySelector("details.insights-why");
    expect(why?.children[1].textContent).toContain("No comparable earlier value");
  });

  it("keeps all locations separate without a combined score", () => {
    const root = render("zh-HK", {
      locationSlug: "all",
      perLocation: [{ location, score: 62, coverage: 0.9, comparable: false, observedAt: at }],
    });
    expect(root.querySelector(".page-intro")?.textContent).not.toContain("62");
    expect(root.querySelector(".insight-summary-grid")).toBeNull();
    const why = root.querySelector("details.insights-why");
    expect(why?.hasAttribute("open")).toBe(false);
    expect(why?.querySelector(".location-proof-grid")?.textContent).toContain("62");
  });

  it("names findings and AI surfaces in words, not codes", () => {
    const text = render("en").textContent ?? "";
    expect(text).not.toContain("bio cta");
    expect(text).not.toContain("ai_overview");
    expect(text).toContain("AI Overview presence");
  });

  it("leads zh-HK coverage in shop language and keeps the missing-source rule under 點解咁講", () => {
    const root = render("zh-HK");
    const stats = Array.from(root.querySelectorAll(".insight-stat"));
    const coverage = stats[3];
    expect(coverage?.textContent).toContain("呢次查到");
    expect(coverage?.textContent).not.toContain("覆蓋率");
    const why = coverage?.querySelector("details");
    expect(why?.hasAttribute("open")).toBe(false);
    expect(why?.querySelector("summary")?.textContent).toContain("點解咁講");
    expect(why?.textContent).toContain("唔會當零分");
    expect(why?.textContent).toContain("唔會拉低分數");
    const denominator = root.querySelector(".surface-trend-card details");
    expect(denominator?.hasAttribute("open")).toBe(false);
    expect(denominator?.textContent).toContain("唔會當 0%");
    expect(root.textContent).toContain("睇今次同上次差幾遠。");
    expect(root.textContent).not.toContain("不製造合併平均分");
    expect(root.textContent).not.toContain("比較資格");
  });

  it("leads zh-HK with 有冇好啲 and keeps score maths inside 點解咁講", () => {
    const root = render("zh-HK");
    const intro = root.querySelector(".page-intro");
    expect(intro?.querySelector("h1")?.textContent).toBe("有冇好啲");
    expect(intro?.textContent).toContain("好咗");
    expect(intro?.textContent).not.toMatch(/分母|%|評分方法/);
    const why = root.querySelector("details.insights-why");
    expect(why?.hasAttribute("open")).toBe(false);
    expect(why?.querySelector("summary")?.textContent).toContain("點解咁講");
    expect(why?.querySelector(".insight-summary-grid")).not.toBeNull();
    expect(why?.querySelector(".surface-trend-card")).not.toBeNull();
    expect(why?.textContent).toContain("睇今次同上次差幾遠。");
  });

  it("says what is missing in shop language when a comparison is not possible", () => {
    const root = render("zh-HK", { ledgerComparable: false, ledger: { resolved: [], regressed: [], decayed: [] } });
    const intro = root.querySelector(".page-intro");
    expect(intro?.querySelector("h1")?.textContent).toBe("有冇好啲");
    expect(intro?.textContent).toContain("未有上次可以比");
    expect(intro?.textContent).not.toMatch(/分母|覆蓋率|評分版本/);
    expect(insightsLeadSentence(model({
      ledgerComparable: false,
      ledger: { resolved: [], regressed: [], decayed: [] },
      trend: { ...buildTrendModel(null), reasonCode: "NO_SHARED_MEASURED_MODULE", direction: "unavailable" },
    }), "zh-HK")).toContain("上次同今次查到嘅嘢唔同");
  });

  it("shows the starting point, with the one rescan control above it, when there is nothing to compare yet", () => {
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(<InsightsView locale="zh-HK" workspaceSlug="kam-man-house" timezone="Asia/Hong_Kong" locations={[{ slug: location.slug, name: location.name }]}
      model={model({ ledgerComparable: false, ledger: { resolved: [], regressed: [], decayed: [] } })} rescan={<button type="button">重新掃描</button>} />);
    const baseline = root.querySelector(".insights-baseline");
    expect(baseline?.closest("details")).toBeNull();
    expect(baseline?.textContent).toContain("你嘅起點");
    expect(baseline?.textContent).toContain("90%");
    // The page's rescan control appears once, at the top, not again in the card.
    expect(baseline?.querySelector("button")).toBeNull();
    expect([...root.querySelectorAll("button")].filter((b) => b.textContent === "重新掃描")).toHaveLength(1);
    // No score is shown on the baseline: one scan is not a trend.
    expect(baseline?.textContent).not.toContain("62");
  });

  it("calls only a first scan the starting point, not a later scan that cannot be compared", () => {
    const later = { snapshotId: "s2", observedAt: "2026-09-25T00:00:00Z", score: 70, coverage: 0.5, comparable: false, incomparableReason: "NO_SHARED_MEASURED_MODULE" };
    const base = model({ ledgerComparable: false, ledger: { resolved: [], regressed: [], decayed: [] } });
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(<InsightsView locale="zh-HK" workspaceSlug="kam-man-house" timezone="Asia/Hong_Kong" locations={[{ slug: location.slug, name: location.name }]}
      model={{ ...base, series: [...base.series, later] }} />);
    expect(root.querySelector(".insights-baseline")).toBeNull();
    expect(root.querySelectorAll(".k-scan-bar[data-gap]")).toHaveLength(1);
  });

  it("drops the starting-point card once a comparison exists", () => {
    expect(render("en").querySelector(".insights-baseline")).toBeNull();
  });

  it("titles delivered work in the page's own locale", () => {
    expect(render("zh-TW").textContent).toContain("重寫簡介（台）");
    expect(render("zh-HK").textContent).toContain("重寫簡介（港）");
  });

  it("QA22 keeps the exact delivered version available before a scan exists", () => {
    const card = render("en", { series: [] }).querySelector(".delivered-work-card");
    expect(card?.querySelector("a")?.getAttribute("href")).toMatch(/\?version=[^&]+&location=/);
  });
});

describe("InsightsView without a comparable diff (guardrails 2 and 3)", () => {
  it("shows resolved and regressed as unknown rather than 0", () => {
    const stats = Array.from(render("en", { ledgerComparable: false, ledger: { resolved: [], regressed: [], decayed: [] } }).querySelectorAll(".insight-stat"));
    expect(stats[1].querySelector("strong")?.textContent).toBe("—");
    expect(stats[2].querySelector("strong")?.textContent).toBe("—");
    expect(stats[1].textContent).toContain("No comparable scan yet");
  });
  it("uses a flat glyph for the score card when there is no comparable change", () => {
    const first = render("en").querySelector(".insight-stat");
    expect(first?.querySelector('[data-trend="flat"]')).not.toBeNull();
    expect(first?.querySelector('[data-trend="up"]')).toBeNull();
  });
});

describe("QA35 truthful comparison states", () => {
  const noChange = { ledgerComparable: false, ledger: { resolved: [], regressed: [], decayed: [] }, trend: buildTrendModel(null) };
  it.each([
    ["en", "We have both scans. The comparison is pending."],
    ["zh-HK", "兩次檢查都有記錄，等緊比較結果。"],
    ["zh-TW", "兩次檢查都已記錄，正在等候比較結果。"],
  ] as const)("shows the stored-scans pending copy in %s", (locale, expected) => {
    const state = { kind: "pending_diff" as const, reason: null };
    expect(insightsLeadSentence(model({ ...noChange, comparisonState: state }), locale)).toBe(expected);
    const root = render(locale, { ...noChange, comparisonState: state });
    expect(root.querySelector('[data-comparison-state="pending_diff"]')?.textContent).toContain(expected);
    expect(root.querySelector(".insights-baseline")).toBeNull();
  });

  it.each(["no_place", "pending_base", "failed"] as const)("does not call %s a first scan in any locale", (kind) => {
    for (const locale of ["en", "zh-HK", "zh-TW"] as const) {
      const root = render(locale, { ...noChange, comparisonState: { kind, reason: null } });
      const card = root.querySelector(`[data-comparison-state="${kind}"]`);
      expect(card?.getAttribute("role")).toBe("status");
      expect(card?.textContent?.trim()).not.toBe("");
      expect(root.querySelector(".insights-baseline")).toBeNull();
      expect(insightsLeadSentence(model({ ...noChange, comparisonState: { kind, reason: null } }), locale)).toBe(card?.textContent?.trim());
    }
  });

  it("keeps incompatible reasons explicit and never paints them as a trend", () => {
    const state = { kind: "incompatible" as const, reason: "SCORING_VERSION_MISMATCH" };
    const root = render("en", { ...noChange, comparisonState: state });
    expect(root.querySelector('[data-comparison-state="incompatible"]')?.textContent)
      .toContain("Scoring version changed");
    expect(root.querySelector(".insights-baseline")).toBeNull();
    expect(root.textContent).not.toContain("Only one scan so far");
  });

  it("leaves a ready comparison to the real score and ledger while first scan keeps the starting point", () => {
    expect(render("en", { comparisonState: { kind: "ready", reason: null } }).querySelector(".insights-comparison-state")).toBeNull();
    const first = render("en", { ...noChange, comparisonState: { kind: "first_scan", reason: null } });
    expect(first.querySelector(".insights-baseline")).not.toBeNull();
    expect(first.querySelector(".insights-comparison-state")).toBeNull();
  });
});

it.each([
  ["paid owner", true, "再掃一次"],
  ["lite owner", false, "下次掃完再睇"],
  ["viewer", false, "下次掃完再睇"],
  ["out-of-scope manager", false, "下次掃完再睇"],
] as const)("one-scan Insights gives %s an honest next step", (_role, eligible, expected) => {
  const one = model({ ledgerComparable: false, ledger: { resolved: [], regressed: [], decayed: [] }, trend: buildTrendModel(null) });
  expect(insightsLeadSentence(one, "zh-HK", eligible)).toContain(expected);
});

describe("Results next step (QA F-06, F-07)", () => {
  it.each(["en", "zh-HK", "zh-TW"] as const)("QA28 explains the Instagram comparison boundary in %s", locale => {
    const reason = comparisonReasonText("INSTAGRAM_IDENTITY_CHANGED", locale);
    expect(reason).toBe(branchInstagramCopy[locale].incomparable);
    expect(reason).toContain("Instagram");
  });

  const measured = { status: "measured" as const, confidence: "high" as const, limitationCode: null, score: 60 };
  const step = (overrides: Partial<import("@/lib/workspace/results-next-step").ResultsNextStep> = {}) => ({
    observedAt: "2026-10-16T02:00:00Z", ageDays: 56, stale: true,
    gaps: [{ source: "instagram" as const, fix: "add_instagram" as const }, { source: "search_ai" as const, fix: "next_scan" as const }],
    rescan: "upgrade" as const, ...overrides,
  });
  function withStep(locale: "en" | "zh-HK" | "zh-TW", value: ReturnType<typeof step>, rescan?: React.ReactNode) {
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(<InsightsView locale={locale} workspaceSlug="kam-man-house" timezone="Asia/Hong_Kong" locations={[{ slug: location.slug, name: location.name }]}
      model={model({ headModuleStates: { google_business: measured, instagram: measured, search_ai: measured, website: measured } })} nextStep={value} rescan={rescan} />);
    return root.querySelector(".results-next-step");
  }

  it("says how old the scan is, flags it when stale and says what was not checked with a fix", () => {
    const card = withStep("en", step())!;
    expect(card.textContent).toContain("This scan may be out of date");
    expect(card.textContent).toContain("Last scan: 16 Oct");
    expect(card.textContent).toContain("8 weeks ago");
    expect(card.textContent).toContain("Instagram");
    expect(card.textContent).toContain("Add your Instagram account");
    expect(card.textContent).not.toContain("Add your website");
    expect(card.textContent).toContain("We'll try again on the next scan.");
    expect(card.querySelector('a[href="/en/owner/kam-man-house/business/integrations?location=yik-yam"]')).not.toBeNull();
  });

  it("never leaves a Lite owner at a dead end, and points others at the owner", () => {
    expect(withStep("en", step())!.querySelector('a[href="/en/owner/kam-man-house/settings/plan"]')?.textContent).toContain("See the Growth plan");
    const manager = withStep("zh-HK", step({ rescan: "ask_owner" }))!;
    expect(manager.textContent).toContain("請店主再掃一次。");
    expect(manager.querySelector('a[href$="/settings/plan"]')).toBeNull();
  });

  it("puts the real rescan button in the card when the owner can rescan", () => {
    const card = withStep("zh-TW", step({ rescan: "button", stale: false, ageDays: 3, gaps: [] }), <button className="rescan-probe">再掃一次</button>)!;
    expect(card.querySelector(".rescan-probe")).not.toBeNull();
    expect(card.textContent).toContain("再掃描一次，看看有什麼變化");
    expect(card.textContent).toContain("3 天前");
    expect(card.querySelector(".results-next-gaps")).toBeNull();
  });

  it("hides the integrations link when only a retry can help", () => {
    const card = withStep("en", step({ gaps: [{ source: "search_ai", fix: "next_scan" }] }))!;
    expect(card.querySelector('a[href*="/business/integrations"]')).toBeNull();
  });
});

it("does not send a missing website to a page that cannot edit it (Codex review on #209)", () => {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(<InsightsView locale="en" workspaceSlug="kam-man-house" timezone="Asia/Hong_Kong" locations={[{ slug: location.slug, name: location.name }]}
    model={model()} nextStep={{ observedAt: at, ageDays: 2, stale: false, gaps: [{ source: "website", fix: "add_website" }], rescan: "ask_owner" }} />);
  const card = root.querySelector(".results-next-step")!;
  expect(card.textContent).toContain("Ask Fimmick to add it before the next scan.");
  expect(card.querySelector('a[href*="/business/integrations"]')).toBeNull();
});
