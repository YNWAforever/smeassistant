import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Membership } from "@/lib/auth";
import type { McpConnection } from "@/lib/repositories/mcp";
import { buildTrendModel } from "@/lib/trends/history-model";
import { buildAeoTrendModel } from "@/lib/trends/aeo-trend-model";
import type { ModuleStates } from "@/lib/workspace/module-states";
import { buildActionOverview, type ActionRow } from "@/lib/workspace/overview";
import type { InsightsModel, MeasurementRow } from "@/lib/workspace/queries-pages";
import type { WorkspaceContext } from "@/lib/workspace/queries";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({ getPool: () => ({}) }));
const pages = vi.hoisted(() => ({
  getInsights: vi.fn(),
  listActions: vi.fn(),
  googleConnectedNow: vi.fn(),
  loadSnapshotsForLocation: vi.fn(),
}));
vi.mock("@/lib/workspace/queries-pages", () => pages);
const queries = vi.hoisted(() => ({ loadWorkspaceContext: vi.fn() }));
vi.mock("@/lib/workspace/queries", () => queries);
const readRepo = vi.hoisted(() => ({ measurements: vi.fn() }));
vi.mock("@/lib/repositories/workspace-read", () => ({ workspaceReadRepository: () => readRepo }));

import { assertNoPrivateFields, type McpToolResult } from "../facts";
import type { McpAuthOk } from "../scope";
import { openTasks } from "./open-tasks";
import { shopSummary } from "./shop-summary";
import { whatChanged } from "./what-changed";
import { isoTimestamp } from "./shared";

// --- fixtures (shaped like lib/workspace/queries-pages.test.ts) -------------------------------

const PRIVATE = ["Chan Tai Man", "Slow service", "+852 2345 6789", "owner@example.com"];
const ORIGIN = "https://kinnso.test";
const NOW = new Date("2026-12-13T00:00:00Z");
const OBSERVED = "2026-12-01T04:00:00Z";
const OBSERVED_ISO = "2026-12-01T04:00:00.000Z"; // observed_at is always Date#toISOString()

const owner: Membership = { workspaceId: "ws-1", workspaceSlug: "kam-man-house", userId: "u1", email: "owner@example.com", role: "owner", locationScope: null };

function context(membership: Membership = owner, over: Partial<WorkspaceContext["workspace"]> = {}): WorkspaceContext {
  return {
    workspace: { id: "ws-1", slug: "kam-man-house", name: "Kam Man House", market: "hk", tier: "paid", timezone: "Asia/Hong_Kong", isDemo: false, instagramHandle: null, industry: "fnb", district: null, ...over },
    locations: [
      { id: "loc-1", slug: "yik-yam", name: "Yik Yam Street", address: "1 Yik Yam Street", district: null, isPrimary: true, placeId: "place-1" },
      { id: "loc-2", slug: "tin-hau", name: "Tin Hau", address: null, district: null, isPrimary: false, placeId: null },
    ],
    usage: { period: "2026-12", approvedDeliveries: 0, allowance: null },
    unreadNotifications: 0,
    membership,
    account: { name: "Chan Tai Man", email: "owner@example.com" },
  };
}

function auth(membership: Membership = owner): McpAuthOk {
  const connection: McpConnection = {
    id: "conn-1", clientId: "client-1", userId: membership.userId, workspaceId: membership.workspaceId, scope: "kinnso.read", locale: "en",
    state: "active", endedReason: null, endedBy: null, createdAt: NOW, lastUsedAt: null,
  };
  return { ok: true, connection, membership, locale: "en" };
}

const measured = { status: "measured", confidence: "high", limitationCode: null, score: 70 } as const;
const states = (over: Partial<ModuleStates> = {}): ModuleStates => ({
  google_business: measured,
  instagram: { status: "unavailable", confidence: "none", limitationCode: "IG_HANDLE_NOT_PROVIDED", score: null },
  search_ai: { status: "failed", confidence: "none", limitationCode: null, score: null },
  website: { status: "unsupported", confidence: "none", limitationCode: null, score: null },
  ...over,
});

function insights(over: Partial<InsightsModel> = {}): InsightsModel {
  return {
    locationSlug: "yik-yam",
    location: context().locations[0],
    series: [{ snapshotId: "snap-1", observedAt: OBSERVED, score: null, coverage: 0.25, comparable: false, incomparableReason: null }],
    trend: buildTrendModel(null),
    aeoTrend: buildAeoTrendModel([]),
    metricCards: [],
    ledgerComparable: false,
    ledger: { resolved: [], regressed: [], decayed: [] },
    perLocation: [],
    deliveries: [],
    headModuleStates: states(),
    headIntersectionModules: [],
    ...over,
  };
}

const actionRow = (over: Partial<ActionRow> = {}): ActionRow => ({
  id: "a1", workspace_id: "ws-1", location_id: "loc-1", template_key: "review-response", source: "finding", source_finding_keys: [],
  title: { en: "Reply to recent reviews", "zh-HK": "回覆最近嘅評論", "zh-TW": "回覆最近的評論" },
  summary: { en: "s", "zh-HK": "s", "zh-TW": "s" },
  evidence: { factType: "Observed", source: "google_business", value: "Chan Tai Man: Slow service, call +852 2345 6789", detail: { en: "Slow service", "zh-HK": "Slow service", "zh-TW": "Slow service" }, observedAt: OBSERVED },
  priority: "urgent", priority_score: 61, priority_factors: [{ key: "impact", points: 20 }, { key: "effort", points: -3 }], effort_minutes: 10,
  required_inputs: ["brand_voice", "owner_fact_1"], provided_inputs: { owner_fact_1: "Chan Tai Man owner@example.com" },
  assignee_user_id: null, due_at: null, action_state: "needs_input", measurement_state: "not_eligible", capability: "Live",
  created_at: "2026-11-30T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...over,
});
const overview = (over: Partial<ActionRow> = {}) => buildActionOverview(actionRow(over), { location: null, latestRun: null, latestVersion: null });

function measurement(over: Partial<MeasurementRow> = {}): MeasurementRow {
  return { id: "m1", action_id: "a1", metric_key: "gbp.response_rate_pct", before_value: 40, after_value: 60, delta: 20, fact_type: "Attributed", attribution_basis: null, window_days: 30, created_at: "2026-12-02T00:00:00Z", location_id: "loc-1", ...over };
}

const comparableDiff = {
  comparable: true, incomparable_reason: null, composite_withheld_reason: null, composite_base: 58, composite_head: 62, composite_delta: 4,
  resolved_findings: ["gbp.rating_low", "gbp.hours_incomplete"], regressed_findings: ["gbp.owner_response_low"], decayed_findings: ["gbp.review_freshness"],
  lost_coverage: [], gained_coverage: [], created_at: OBSERVED,
};

function ok(result: McpToolResult | { error: string }): McpToolResult {
  if ("error" in result) throw new Error(`unexpected tool error ${result.error}`);
  return result;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("APP_ORIGIN", `${ORIGIN}/`);
  queries.loadWorkspaceContext.mockImplementation(async (membership: Membership) => context(membership));
  pages.getInsights.mockResolvedValue(insights());
  pages.googleConnectedNow.mockResolvedValue(false);
  pages.loadSnapshotsForLocation.mockResolvedValue([{ id: "snap-1" }]);
  pages.listActions.mockResolvedValue({ actions: [overview()], counts: {}, nextCursor: null, hasMore: false });
  readRepo.measurements.mockResolvedValue([]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

// --- shop_summary ----------------------------------------------------------------------------

describe("shop_summary", () => {
  it("reports the scan date and age, from the Results page model for the default (primary) location", async () => {
    const result = ok(await shopSummary(auth(), {}));
    expect(pages.getInsights).toHaveBeenCalledWith(expect.objectContaining({ workspace: expect.objectContaining({ id: "ws-1" }) }), "yik-yam");
    const date = result.facts.find((f) => f.label === "Last scan")!;
    expect(date).toMatchObject({ value: "2026-12-01", source: "Kinnso scan", observed_at: OBSERVED_ISO, fact_type: "Observed" });
    const age = result.facts.find((f) => f.label === "Days since the last scan")!;
    expect(age).toMatchObject({ value: "11", fact_type: "Observed" });
    expect(age.limitation).toBeUndefined();
  });

  it("flags a scan older than 30 days as possibly out of date", async () => {
    pages.getInsights.mockResolvedValue(insights({ series: [{ snapshotId: "s", observedAt: "2026-10-01T00:00:00Z", score: 60, coverage: 1, comparable: false, incomparableReason: null }] }));
    const age = ok(await shopSummary(auth(), {})).facts.find((f) => f.label === "Days since the last scan")!;
    expect(age.value).toBe("73");
    expect(age.limitation).toMatch(/out of date/);
  });

  it("reports coverage as an Observed percentage from the Kinnso scan", async () => {
    const coverage = ok(await shopSummary(auth(), {})).facts.find((f) => f.label === "Coverage")!;
    expect(coverage).toMatchObject({ value: "25%", fact_type: "Observed", source: "Kinnso scan", observed_at: OBSERVED_ISO });
  });

  it("reports a withheld score as Unknown with the reason, and a measured score as Observed", async () => {
    const withheld = ok(await shopSummary(auth(), {})).facts.find((f) => f.label === "Visibility score")!;
    expect(withheld).toMatchObject({ fact_type: "Unknown", value: "Withheld" });
    expect(withheld.limitation).toMatch(/Fewer than two/);
    pages.getInsights.mockResolvedValue(insights({ series: [{ snapshotId: "s", observedAt: OBSERVED, score: 61.6, coverage: 0.9, comparable: false, incomparableReason: null }] }));
    const scored = ok(await shopSummary(auth(), {})).facts.find((f) => f.label === "Visibility score")!;
    expect(scored).toMatchObject({ fact_type: "Observed", value: "62/100" });
  });

  it("lists every resultsNextStep gap with its fix text from resultsNextCopy", async () => {
    const result = ok(await shopSummary(auth(), {}));
    const gaps = result.facts.filter((f) => f.label.startsWith("Not checked: "));
    expect(gaps.map((g) => [g.label, g.value])).toEqual([
      ["Not checked: Instagram", "Add your Instagram account so the next scan can check it."],
      ["Not checked: Website", "No website was given for this scan. Ask Fimmick to add it before the next scan."],
      ["Not checked: Google Search and AI answers", "We'll try again on the next scan."],
    ]);
    expect(result.links).toContainEqual({ label: "Open connections in Kinnso", href: `${ORIGIN}/en/owner/kam-man-house/business/integrations?location=yik-yam` });
  });

  it("uses the live Google connection for the fix, like Results", async () => {
    pages.getInsights.mockResolvedValue(insights({ headModuleStates: states({ google_business: { status: "unavailable", confidence: "none", limitationCode: null, score: null } }) }));
    pages.googleConnectedNow.mockResolvedValue(true);
    const result = ok(await shopSummary(auth(), {}));
    expect(result.facts.find((f) => f.label === "Not checked: Google Business Profile")?.value).toBe("Google is connected now, so the next scan can read your profile.");
    expect(result.facts.find((f) => f.label === "Google Business Profile connection")).toMatchObject({ value: "Connected", fact_type: "Observed", observed_at: NOW.toISOString() });
  });

  it("links to Results with absolute URLs carrying the location", async () => {
    const result = ok(await shopSummary(auth(), {}));
    expect(result.links[0]).toEqual({ label: "Open Results in Kinnso", href: `${ORIGIN}/en/owner/kam-man-house/insights?location=yik-yam` });
  });
});

// --- open_tasks ------------------------------------------------------------------------------

describe("open_tasks", () => {
  it("reads the Tasks page's default open view for the location, at most 10, in listActions order", async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => overview({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, title: { en: `Task ${i}`, "zh-HK": `T${i}`, "zh-TW": `T${i}` } }));
    pages.listActions.mockResolvedValue({ actions: twelve, counts: {}, nextCursor: null, hasMore: true });
    const result = ok(await openTasks(auth(), {}));
    expect(pages.listActions).toHaveBeenCalledWith(expect.anything(), { location: "yik-yam", view: "all", pageSize: 10 });
    expect(result.facts).toHaveLength(10);
    expect(result.facts.map((f) => f.label)).toEqual(twelve.slice(0, 10).map((t) => t.title.en));
  });

  it("gives title, priority, reasons, display state, effort and missing-input names, and a task link", async () => {
    const result = ok(await openTasks(auth(), {}));
    const fact = result.facts[0];
    expect(fact.label).toBe("Reply to recent reviews");
    expect(fact.value).toContain("Priority: Urgent");
    expect(fact.value).toContain(`Status: ${overview().displayPhase.en}`);
    expect(fact.value).toContain("about 10 min");
    expect(fact.value).toContain("Still needed: Brand voice");
    expect(fact.value).toMatch(/Why: /);
    expect(fact).toMatchObject({ source: "Kinnso tasks", observed_at: OBSERVED_ISO, fact_type: "Recommended" });
    expect(result.links).toContainEqual({ label: "Reply to recent reviews", href: `${ORIGIN}/en/owner/kam-man-house/actions/a1?location=yik-yam` });
    expect(result.links[0]).toEqual({ label: "Open Tasks in Kinnso", href: `${ORIGIN}/en/owner/kam-man-house/actions?location=yik-yam` });
  });

  it("never returns provided_inputs values", async () => {
    const result = ok(await openTasks(auth(), {}));
    expect(JSON.stringify(result)).not.toContain("Chan Tai Man");
    expect(JSON.stringify(result)).not.toContain("owner@example.com");
  });
});

// --- what_changed ----------------------------------------------------------------------------

describe("what_changed", () => {
  it("not comparable: exactly one Unknown fact with the reason", async () => {
    pages.getInsights.mockResolvedValue(insights({ trend: buildTrendModel({ ...comparableDiff, comparable: false, incomparable_reason: "SCORING_VERSION_MISMATCH" }) }));
    const result = ok(await whatChanged(auth(), {}));
    expect(result.facts).toEqual([expect.objectContaining({ fact_type: "Unknown", value: "Scoring version changed", observed_at: OBSERVED_ISO })]);
    expect(readRepo.measurements).not.toHaveBeenCalled();
  });

  it("a single scan (no diff) says there is nothing to compare yet", async () => {
    const result = ok(await whatChanged(auth(), {}));
    expect(result.facts).toHaveLength(1);
    expect(result.facts[0]).toMatchObject({ fact_type: "Unknown", value: "Only one scan so far, so nothing to compare yet" });
  });

  it("comparable: resolved, regressed and decayed counts, and metric deltas only for intersection modules", async () => {
    pages.getInsights.mockResolvedValue(insights({
      trend: buildTrendModel(comparableDiff),
      ledgerComparable: true,
      ledger: { resolved: comparableDiff.resolved_findings, regressed: comparableDiff.regressed_findings, decayed: comparableDiff.decayed_findings },
      headIntersectionModules: ["gbp"],
      metricCards: [
        { metricKey: "gbp.rating", before: 4.1, after: 4.3, delta: 0.2, factType: "Observed", observedAt: OBSERVED },
        { metricKey: "ig.days_since_last_post", before: 30, after: 5, delta: -25, factType: "Observed", observedAt: OBSERVED },
        { metricKey: "gbp.response_rate_pct", before: null, after: 50, delta: null, factType: "Unknown", observedAt: OBSERVED },
      ],
    }));
    const result = ok(await whatChanged(auth(), {}));
    const value = (label: string) => result.facts.find((f) => f.label === label);
    expect(value("Findings resolved")).toMatchObject({ value: "2", fact_type: "Observed", source: "Kinnso scan comparison" });
    expect(value("Findings that got worse")).toMatchObject({ value: "1", fact_type: "Observed" });
    expect(value("Findings that aged")).toMatchObject({ value: "1", fact_type: "Observed" });
    expect(value("Visibility score change")).toMatchObject({ value: "58 → 62 (+4)", fact_type: "Observed" });
    const metricFacts = result.facts.filter((f) => f.value.includes("→") && f.label !== "Visibility score change");
    expect(metricFacts).toHaveLength(1);
    expect(metricFacts[0].value).toBe("4.1 → 4.3 (+0.2)");
  });

  it("labels measurements Attributed or Observed, and never says caused", async () => {
    pages.getInsights.mockResolvedValue(insights({ trend: buildTrendModel(comparableDiff), ledgerComparable: true, ledger: { resolved: [], regressed: [], decayed: [] }, headIntersectionModules: ["gbp", "ig", "aeo"] }));
    readRepo.measurements.mockResolvedValue([measurement(), measurement({ id: "m2", metric_key: "ig.days_since_last_post", before_value: "12", after_value: "3", delta: "-9", fact_type: "Observed" })]);
    const result = ok(await whatChanged(auth(), {}));
    expect(readRepo.measurements).toHaveBeenCalledWith("ws-1", undefined, 5, "loc-1");
    const outcomes = result.facts.filter((f) => f.label.startsWith("After a finished task"));
    expect(outcomes.map((f) => f.fact_type)).toEqual(["Attributed", "Observed"]);
    expect(outcomes[0]).toMatchObject({ value: "40% → 60% (+20)", observed_at: "2026-12-02T00:00:00.000Z" });
    expect(outcomes[0].limitation).toMatch(/Other things may also have played a part/);
    expect(outcomes[1].value).toBe("12 → 3 (-9)");
    for (const locale of ["en", "zh-HK", "zh-TW"] as const) {
      const localized = ok(await whatChanged(auth(), { language: locale }));
      expect(JSON.stringify(localized).toLowerCase()).not.toContain("caused");
      expect(JSON.stringify(localized)).not.toMatch(/導致|造成/);
    }
  });
});

// --- timestamps --------------------------------------------------------------------------------

const PG = "2026-12-01 04:00:00.123456+00"; // what `timestamptz::text` returns from the repositories
const PG_ISO = "2026-12-01T04:00:00.123Z";
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe("isoTimestamp", () => {
  it("normalises Postgres text and ISO to toISOString(); null or unparseable is null", () => {
    expect(isoTimestamp(PG)).toBe(PG_ISO);
    expect(isoTimestamp("2026-12-01 12:00:00+08")).toBe("2026-12-01T04:00:00.000Z");
    expect(isoTimestamp("2026-12-01 09:30:00.5+05:30")).toBe("2026-12-01T04:00:00.500Z");
    expect(isoTimestamp("2026-12-01T04:00:00Z")).toBe("2026-12-01T04:00:00.000Z");
    expect(isoTimestamp(null)).toBeNull();
    expect(isoTimestamp("")).toBeNull();
    expect(isoTimestamp("not a date")).toBeNull();
  });
});

function pgComparableInsights(): InsightsModel {
  return insights({
    series: [{ snapshotId: "snap-1", observedAt: PG, score: 62, coverage: 0.25, comparable: true, incomparableReason: null }],
    trend: buildTrendModel(comparableDiff),
    ledgerComparable: true,
    ledger: { resolved: ["gbp.rating_low"], regressed: [], decayed: [] },
    headIntersectionModules: ["gbp"],
    metricCards: [{ metricKey: "gbp.rating", before: 4.1, after: 4.3, delta: 0.2, factType: "Observed", observedAt: PG }],
  });
}

describe.each(Object.entries({ shop_summary: shopSummary, open_tasks: openTasks, what_changed: whatChanged }))("%s with Postgres-text timestamps", (_name, tool) => {
  it("returns every observed_at as ISO and passes the private-field guard (no phone false positive)", async () => {
    pages.getInsights.mockResolvedValue(pgComparableInsights());
    pages.listActions.mockResolvedValue({ actions: [overview({ evidence: { factType: "Observed", source: "google_business", value: "", detail: { en: "", "zh-HK": "", "zh-TW": "" }, observedAt: PG } })], counts: {}, nextCursor: null, hasMore: false });
    readRepo.measurements.mockResolvedValue([measurement({ created_at: "2026-12-02 01:02:03.654321+00", after_observed_at: PG, action_location_id: "loc-1" })]);
    const result = ok(await tool(auth(), {}));
    expect(result.facts.length).toBeGreaterThan(0);
    for (const fact of result.facts) expect(fact.observed_at).toMatch(ISO_RE);
    expect(result.facts.some((f) => f.observed_at === PG_ISO)).toBe(true);
    expect(JSON.stringify(result)).not.toContain(".123456+00");
    expect(() => assertNoPrivateFields(result, PRIVATE)).not.toThrow();
  });
});

describe("timestamps that cannot be parsed", () => {
  it("make the fact Unknown with a null observed_at", async () => {
    pages.listActions.mockResolvedValue({ actions: [{ ...overview(), evidence: { ...overview().evidence, observedAt: "not a date" }, createdAt: "" }], counts: {}, nextCursor: null, hasMore: false });
    const fact = ok(await openTasks(auth(), {})).facts[0];
    expect(fact).toMatchObject({ observed_at: null, fact_type: "Unknown" });
  });
});

describe("what_changed measurements", () => {
  const comparableOnly = () => insights({ trend: buildTrendModel(comparableDiff), ledgerComparable: true, ledger: { resolved: [], regressed: [], decayed: [] }, headIntersectionModules: ["gbp"] });

  it("drop rows whose action belongs to another location (manager scope), keep this location's and workspace-wide ones", async () => {
    const manager: Membership = { ...owner, role: "manager", locationScope: ["loc-1"] };
    pages.getInsights.mockResolvedValue(comparableOnly());
    readRepo.measurements.mockResolvedValue([
      measurement({ id: "mine", action_location_id: "loc-1", metric_key: "gbp.rating", before_value: 4, after_value: 4.5, delta: 0.5 }),
      measurement({ id: "other", action_location_id: "loc-2", location_id: null, metric_key: "ig.days_since_last_post", before_value: 30, after_value: 2, delta: -28 }),
      measurement({ id: "wide", action_location_id: null, location_id: null, metric_key: "aeo.ai_citation_count", before_value: 0, after_value: 1, delta: 1 }),
    ]);
    const outcomes = ok(await whatChanged(auth(manager), {})).facts.filter((f) => f.label.startsWith("After a finished task"));
    expect(outcomes.map((f) => f.value)).toEqual(["4.0 → 4.5 (+0.5)", "0 → 1 (+1)"]);
  });

  it("date an outcome by the after-scan's observed time, falling back to created_at only without one", async () => {
    pages.getInsights.mockResolvedValue(comparableOnly());
    readRepo.measurements.mockResolvedValue([
      measurement({ id: "with-scan", after_observed_at: "2026-11-28 08:00:00+00", created_at: "2026-12-02 00:00:00+00" }),
      measurement({ id: "no-scan", after_observed_at: null, created_at: "2026-12-02 00:00:00+00" }),
    ]);
    const outcomes = ok(await whatChanged(auth(), {})).facts.filter((f) => f.label.startsWith("After a finished task"));
    expect(outcomes.map((f) => f.observed_at)).toEqual(["2026-11-28T08:00:00.000Z", "2026-12-02T00:00:00.000Z"]);
  });
});

// --- shared behaviour ------------------------------------------------------------------------

const tools = { shop_summary: shopSummary, open_tasks: openTasks, what_changed: whatChanged } as const;

describe.each(Object.entries(tools))("%s", (_name, tool) => {
  it("no scan yet: a normal result with a note and a start-scan link (Review Focus 4)", async () => {
    pages.getInsights.mockResolvedValue(insights({ series: [], headModuleStates: null }));
    pages.loadSnapshotsForLocation.mockResolvedValue([]);
    const result = ok(await tool(auth(), {}));
    expect(result.facts).toEqual([]);
    expect(result.note).toMatch(/No scan yet/);
    expect(result.links).toEqual([{ label: "Start a scan", href: `${ORIGIN}/en/scan` }]);
  });

  it("another workspace's location slug is location_not_in_scope, with no page reads (Review Focus 1)", async () => {
    expect(await tool(auth(), { location: "other-shop-main" })).toEqual({ error: "location_not_in_scope" });
    expect(pages.getInsights).not.toHaveBeenCalled();
    expect(pages.listActions).not.toHaveBeenCalled();
  });

  it("a manager asking for a location outside their scope gets location_not_in_scope", async () => {
    const manager: Membership = { ...owner, role: "manager", locationScope: ["loc-2"] };
    expect(await tool(auth(manager), { location: "yik-yam" })).toEqual({ error: "location_not_in_scope" });
    expect(pages.getInsights).not.toHaveBeenCalled();
    expect(pages.listActions).not.toHaveBeenCalled();
  });

  it("a scoped manager defaults to the first location in their scope", async () => {
    const manager: Membership = { ...owner, role: "manager", locationScope: ["loc-2"] };
    const result = ok(await tool(auth(manager), {}));
    expect(result.links.every((link) => link.href.endsWith("?location=tin-hau"))).toBe(true);
  });

  it("a viewer may read any location", async () => {
    const viewer: Membership = { ...owner, role: "viewer" };
    const result = ok(await tool(auth(viewer), { location: "tin-hau" }));
    expect(result.links.length).toBeGreaterThan(0);
  });

  it("never returns reviewer names, review text, phone numbers or emails", async () => {
    pages.getInsights.mockResolvedValue(insights({ trend: buildTrendModel(comparableDiff), ledgerComparable: true, ledger: { resolved: ["gbp.rating_low"], regressed: [], decayed: [] }, headIntersectionModules: ["gbp"] }));
    readRepo.measurements.mockResolvedValue([measurement()]);
    const result = ok(await tool(auth(), {}));
    expect(result.facts.length).toBeGreaterThan(0);
    expect(() => assertNoPrivateFields(result, PRIVATE)).not.toThrow();
  });

  it("labels a demo workspace's answers demo", async () => {
    queries.loadWorkspaceContext.mockImplementation(async (membership: Membership) => context(membership, { isDemo: true }));
    expect(ok(await tool(auth(), {})).demo).toBe(true);
    queries.loadWorkspaceContext.mockImplementation(async (membership: Membership) => context(membership));
    expect(ok(await tool(auth(), {})).demo).toBeUndefined();
  });

  it("language zh-TW takes labels from the zh-TW copy and links from the zh-TW locale", async () => {
    pages.getInsights.mockResolvedValue(insights({ series: [], headModuleStates: null }));
    pages.loadSnapshotsForLocation.mockResolvedValue([]);
    const result = ok(await tool(auth(), { language: "zh-TW" }));
    expect(result.note).toBe("這個據點還沒掃描過，所以還沒有資料可以報告。開始掃描，收集店家的公開資料。");
    expect(result.links[0]).toEqual({ label: "開始掃描", href: `${ORIGIN}/zh-TW/scan` });
  });

  it("returns a tool error rather than relative links when APP_ORIGIN is unset", async () => {
    vi.stubEnv("APP_ORIGIN", "");
    expect(await tool(auth(), {})).toEqual({ error: "app_origin_unset" });
  });
});

describe("language", () => {
  it("zh-TW labels come from the zh-TW copy", async () => {
    const result = ok(await shopSummary(auth(), { language: "zh-TW" }));
    expect(result.facts.find((f) => f.label === "涵蓋率")).toMatchObject({ value: "25%", source: "Kinnso 掃描" });
    expect(result.facts.some((f) => f.label === "沒能檢查：Instagram")).toBe(true);
    expect(result.links[0].href).toBe(`${ORIGIN}/zh-TW/owner/kam-man-house/insights?location=yik-yam`);
  });

  it("falls back to the connection's locale when no language is given", async () => {
    const zh: McpAuthOk = { ...auth(), locale: "zh-HK" };
    const result = ok(await shopSummary(zh, {}));
    expect(result.facts.some((f) => f.label === "覆蓋率")).toBe(true);
  });
});
