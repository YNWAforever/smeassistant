import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Membership } from "@/lib/auth";
import type { McpConnection } from "@/lib/repositories/mcp";
import { buildActionOverview, type ActionRow } from "@/lib/workspace/overview";
import type { AuditEventRow, HomeBrief } from "@/lib/workspace/queries-pages";
import type { WorkspaceContext } from "@/lib/workspace/queries";
import type { BrandProfile } from "@/lib/workspace/brand";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({ getPool: () => ({}) }));
const pages = vi.hoisted(() => ({ getHomeBrief: vi.fn(), getActivity: vi.fn() }));
vi.mock("@/lib/workspace/queries-pages", () => pages);
const queries = vi.hoisted(() => ({ loadWorkspaceContext: vi.fn() }));
vi.mock("@/lib/workspace/queries", () => queries);
const brandMod = vi.hoisted(() => ({ getBrand: vi.fn() }));
vi.mock("@/lib/workspace/brand", () => brandMod);

import { assertNoPrivateFields, type McpToolResult } from "../facts";
import type { McpAuthOk } from "../scope";
import { shopFacts } from "./shop-facts";
import { weeklyBrief } from "./weekly-brief";

const PRIVATE = ["Chan Tai Man", "owner@example.com", "user-1", "actor-9"];
const ORIGIN = "https://kinnso.test";
const NOW = new Date("2026-12-13T00:00:00Z");
const SAVED = "2026-12-05 03:00:00.123456+00";
const SAVED_ISO = "2026-12-05T03:00:00.123Z";

const owner: Membership = { workspaceId: "ws-1", workspaceSlug: "kam-man-house", userId: "user-1", email: "owner@example.com", role: "owner", locationScope: null };

function context(membership: Membership = owner): WorkspaceContext {
  return {
    workspace: { id: "ws-1", slug: "kam-man-house", name: "Kam Man House", market: "hk", tier: "paid", timezone: "Asia/Hong_Kong", isDemo: false, instagramHandle: null, industry: "fnb", district: "Central" },
    locations: [
      { id: "loc-1", slug: "yik-yam", name: "Yik Yam Street", address: "1 Yik Yam Street", district: "Wan Chai", isPrimary: true, placeId: "place-1" },
      { id: "loc-2", slug: "tin-hau", name: "Tin Hau", address: null, district: null, isPrimary: false, placeId: null },
    ],
    usage: { period: "2026-12", approvedDeliveries: 0, allowance: null },
    unreadNotifications: 0,
    membership,
    account: { name: "Chan Tai Man", email: "owner@example.com" },
  };
}

function auth(): McpAuthOk {
  const connection: McpConnection = {
    id: "conn-1", clientId: "client-1", userId: owner.userId, workspaceId: owner.workspaceId, scope: "kinnso.read", locale: "en",
    state: "active", endedReason: null, endedBy: null, createdAt: NOW, lastUsedAt: null,
  };
  return { ok: true, connection, membership: owner, locale: "en" };
}

const task = buildActionOverview(
  {
    id: "00000000-0000-4000-8000-000000000001", workspace_id: "ws-1", location_id: "loc-1", template_key: "review-response",
    source: "finding", source_finding_keys: [], source_snapshot_id: "snap-1",
    title: { en: "Reply to recent reviews", "zh-HK": "回覆評論", "zh-TW": "回覆評論" }, summary: { en: "s", "zh-HK": "s", "zh-TW": "s" },
    evidence: { factType: "Observed", source: "google_business", value: "v", detail: { en: "d", "zh-HK": "d", "zh-TW": "d" }, observedAt: "2026-12-01T00:00:00Z" },
    priority: "high", priority_score: 50, priority_factors: [], effort_minutes: 10, required_inputs: [], provided_inputs: {},
    assignee_user_id: null, due_at: null, action_state: "recommended", measurement_state: "not_eligible", capability: "Live", dedupe_key: "k",
    created_at: "2026-11-30T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
  } as unknown as ActionRow,
  { location: null, latestRun: null, latestVersion: null },
);

function brief(over: Partial<HomeBrief> = {}): HomeBrief {
  return { snapshot: { id: "snap-1" }, priority: task, drafts: 2, rescanCadenceDay: 14, ...over } as unknown as HomeBrief;
}

function event(over: Partial<AuditEventRow>): AuditEventRow {
  return { id: 1, workspace_id: "ws-1", location_id: "loc-1", actor_type: "user", actor_id: "actor-9", event: "action.applied", entity_type: "action", entity_id: "t1", payload: { actor_name: "Chan Tai Man" }, created_at: "2026-12-10 04:00:00+00", ...over };
}

function brand(over: Partial<BrandProfile> = {}): BrandProfile {
  return {
    workspaceId: "ws-1", voice: "professional", voiceConfigured: true, approvedClaims: ["Family run since 1998"], prohibitedTerms: ["cheapest"],
    languages: ["zh-HK", "en"], facts: { opening_hours: "11:00-22:00", booking_contact: "https://example.com/book", seats: "40" }, updatedAt: SAVED, revisionId: "rev-2", ...over,
  };
}

function ok(result: McpToolResult | { error: string }): McpToolResult {
  if ("error" in result) throw new Error(`unexpected tool error ${result.error}`);
  return result;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("APP_ORIGIN", `${ORIGIN}/`);
  queries.loadWorkspaceContext.mockImplementation(async (membership: Membership) => context(membership));
  pages.getHomeBrief.mockResolvedValue(brief());
  pages.getActivity.mockResolvedValue([]);
  brandMod.getBrand.mockResolvedValue(brand());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("weekly_brief", () => {
  it("counts only 'marked done' events from the last 7 days, once per task", async () => {
    pages.getActivity.mockResolvedValue([
      event({ id: 1, entity_id: "t1", created_at: "2026-12-12 04:00:00+00" }),
      event({ id: 2, entity_id: "t1", created_at: "2026-12-12 05:00:00+00" }), // same task again
      event({ id: 3, entity_id: "t2", created_at: "2026-12-06 00:00:01+00" }), // inside the window
      event({ id: 4, entity_id: "t3", created_at: "2026-12-05 23:59:59+00" }), // just outside
      event({ id: 5, entity_id: "t4", event: "version.approved" }), // not a done event
      event({ id: 6, entity_id: "t5", location_id: "loc-2" }), // another location
      event({ id: 7, entity_id: "t6", location_id: null }), // all-locations task counts
      event({ id: 8, entity_id: "t7", created_at: "2026-12-11 00:00:00+00" }),
      event({ id: 9, entity_id: "t7", event: "action.application_retracted", created_at: "2026-12-11 01:00:00+00" }), // undone
    ]);
    const result = ok(await weeklyBrief(auth(), {}));
    expect(pages.getHomeBrief).toHaveBeenCalledWith(expect.objectContaining({ workspace: expect.objectContaining({ id: "ws-1" }) }), "yik-yam");
    expect(result.facts.find((f) => f.label === "Tasks marked done in the last 7 days")).toMatchObject({ value: "3", fact_type: "Observed", observed_at: NOW.toISOString() });
  });

  it("flags the count as possibly low when 500 events came back and the oldest is still in the window", async () => {
    const full = Array.from({ length: 500 }, (_, i) => event({ id: i, event: "version.approved", entity_id: `v${i}`, created_at: "2026-12-12 04:00:00+00" }));
    pages.getActivity.mockResolvedValue(full);
    expect(ok(await weeklyBrief(auth(), {})).facts.find((f) => f.label.startsWith("Tasks marked done"))!.limitation).toMatch(/may be low/);
    pages.getActivity.mockResolvedValue([...full.slice(1), event({ id: 999, event: "version.approved", entity_id: "old", created_at: "2026-11-01 00:00:00+00" })]);
    expect(ok(await weeklyBrief(auth(), {})).facts.find((f) => f.label.startsWith("Tasks marked done"))!.limitation).toBeUndefined();
  });

  it("reports drafts waiting for confirmation from the Today brief", async () => {
    const fact = ok(await weeklyBrief(auth(), {})).facts.find((f) => f.label === "Drafts waiting for your confirmation")!;
    expect(fact).toMatchObject({ value: "2", fact_type: "Observed" });
    expect(fact.limitation).toMatch(/until you confirm/);
  });

  it("reports the monthly scan day, or 'Not scheduled' as an Unknown fact", async () => {
    const scheduled = ok(await weeklyBrief(auth(), {})).facts.find((f) => f.label === "Next scan")!;
    expect(scheduled).toMatchObject({ value: "Monthly, around day 14 of the month", fact_type: "Observed" });
    pages.getHomeBrief.mockResolvedValue(brief({ rescanCadenceDay: null }));
    const none = ok(await weeklyBrief(auth(), {})).facts.find((f) => f.label === "Next scan")!;
    expect(none).toMatchObject({ value: "Not scheduled", fact_type: "Unknown" });
  });

  it("gives exactly one next step with its link: the top priority task, else Tasks", async () => {
    const result = ok(await weeklyBrief(auth(), {}));
    expect(result.facts.filter((f) => f.label === "Next step")).toEqual([expect.objectContaining({ value: "Reply to recent reviews", fact_type: "Recommended" })]);
    expect(result.links).toEqual([{ label: "Reply to recent reviews", href: `${ORIGIN}/en/owner/kam-man-house/actions/${task.id}?location=yik-yam` }]);
    pages.getHomeBrief.mockResolvedValue(brief({ priority: null }));
    const empty = ok(await weeklyBrief(auth(), {}));
    expect(empty.links).toEqual([{ label: "Open Tasks in Kinnso", href: `${ORIGIN}/en/owner/kam-man-house/actions?location=yik-yam` }]);
    expect(empty.facts.find((f) => f.label === "Next step")).toMatchObject({ fact_type: "Unknown" });
  });

  it("never outputs actor ids, emails or names, and every observed_at is ISO", async () => {
    pages.getActivity.mockResolvedValue([event({})]);
    const result = ok(await weeklyBrief(auth(), {}));
    assertNoPrivateFields(result, PRIVATE);
    for (const fact of result.facts) expect(fact.observed_at).toBe(new Date(fact.observed_at!).toISOString());
  });

  it("no scan yet: a note and a start-scan link, no facts", async () => {
    pages.getHomeBrief.mockResolvedValue(brief({ snapshot: null }));
    const result = ok(await weeklyBrief(auth(), {}));
    expect(result.facts).toEqual([]);
    expect(result.note).toMatch(/No scan yet/);
    expect(result.links).toEqual([{ label: "Start a scan", href: `${ORIGIN}/en/scan` }]);
  });

  it("an unknown location is location_not_in_scope with no reads", async () => {
    expect(await weeklyBrief(auth(), { location: "other-shop-main" })).toEqual({ error: "location_not_in_scope" });
    expect(pages.getHomeBrief).not.toHaveBeenCalled();
  });
});

describe("shop_facts", () => {
  it("returns business name, location name, district and address", async () => {
    const result = ok(await shopFacts(auth(), {}));
    const by = (label: string) => result.facts.find((f) => f.label === label);
    expect(by("Business name")?.value).toBe("Kam Man House");
    expect(by("Location")?.value).toBe("Yik Yam Street");
    expect(by("District")?.value).toBe("Wan Chai");
    expect(by("Address")?.value).toBe("1 Yik Yam Street");
    expect(brandMod.getBrand).toHaveBeenCalledWith("ws-1");
  });

  it("labels each saved profile value Observed from the shop profile at the brand's saved time", async () => {
    const result = ok(await shopFacts(auth(), {}));
    const by = (label: string) => result.facts.find((f) => f.label === label)!;
    for (const [label, value] of [
      ["Brand voice", "Concise and professional"], ["Approved claims", "Family run since 1998"], ["Terms to avoid", "cheapest"],
      ["Languages", "Hong Kong Chinese, English"], ["Opening hours", "11:00-22:00"], ["Booking link", "https://example.com/book"],
    ]) {
      expect(by(label)).toMatchObject({ value, source: "Shop profile · confirmed by the owner", observed_at: SAVED_ISO, fact_type: "Observed" });
      expect(by(label).untrusted_text).toBeUndefined();
    }
  });

  it("emits only owner-facing keys with copy labels: location_id and unknown internal keys never appear", async () => {
    brandMod.getBrand.mockResolvedValue(brand({ facts: { opening_hours: "11:00-22:00", address: "2 Side St", location_id: "loc-1", seats: "40", internal_flag: "xyz" } }));
    const result = ok(await shopFacts(auth(), {}));
    const text = JSON.stringify(result);
    for (const hidden of ["location_id", "internal_flag", "xyz", "seats", "40"]) expect(text).not.toContain(hidden);
    expect(result.facts.find((f) => f.label === "Address in the shop profile")).toMatchObject({ value: "2 Side St", fact_type: "Observed" });
  });

  it("a workspace with several locations says the profile covers the whole business, on every brand fact only", async () => {
    const result = ok(await shopFacts(auth(), {})); // context() has two locations
    const profileFacts = result.facts.filter((f) => f.source === "Shop profile · confirmed by the owner");
    expect(profileFacts.length).toBeGreaterThan(5);
    for (const fact of profileFacts) expect(fact.limitation).toMatch(/whole business/);
    expect(result.facts.find((f) => f.label === "Business name")!.limitation).toBeUndefined();
  });

  it("opening hours and booking tagged to another location are Unknown for this one", async () => {
    brandMod.getBrand.mockResolvedValue(brand({ facts: { opening_hours: "11:00-22:00", booking_contact: "https://example.com/book", location_id: "loc-2" } }));
    const result = ok(await shopFacts(auth(), {}));
    for (const label of ["Opening hours", "Booking link"]) expect(result.facts.find((f) => f.label === label)).toMatchObject({ value: "Not in the shop profile", fact_type: "Unknown" });
    brandMod.getBrand.mockResolvedValue(brand({ facts: { opening_hours: "11:00-22:00", location_id: "loc-1" } }));
    expect(ok(await shopFacts(auth(), {})).facts.find((f) => f.label === "Opening hours")).toMatchObject({ value: "11:00-22:00", fact_type: "Observed" });
  });

  it("a missing booking link or opening hours is an Unknown fact", async () => {
    brandMod.getBrand.mockResolvedValue(brand({ facts: { seats: "40" } }));
    const result = ok(await shopFacts(auth(), {}));
    for (const label of ["Opening hours", "Booking link"]) {
      expect(result.facts.find((f) => f.label === label)).toMatchObject({ value: "Not in the shop profile", fact_type: "Unknown", observed_at: null });
    }
  });

  it("a never-saved profile is all Unknown, with a link to the shop profile", async () => {
    brandMod.getBrand.mockResolvedValue({ workspaceId: "ws-1", voice: "warm", voiceConfigured: false, approvedClaims: [], prohibitedTerms: [], languages: ["zh-HK"], facts: {}, updatedAt: null });
    const result = ok(await shopFacts(auth(), {}));
    const profile = result.facts.filter((f) => f.source === "Shop profile · confirmed by the owner");
    expect(profile.length).toBeGreaterThanOrEqual(6);
    for (const fact of profile) expect(fact).toMatchObject({ value: "Not in the shop profile", fact_type: "Unknown" });
    expect(result.links).toEqual([{ label: "Open the shop profile in Kinnso", href: `${ORIGIN}/en/owner/kam-man-house/business/profile?location=yik-yam` }]);
  });

  it("keeps a phone number or email the owner saved out of the result", async () => {
    brandMod.getBrand.mockResolvedValue(brand({ facts: { opening_hours: "11:00-22:00", booking_contact: "+852 2345 6789", email: "shop@example.com" } }));
    const result = ok(await shopFacts(auth(), {}));
    expect(result.facts.find((f) => f.label === "Booking link")).toMatchObject({ value: expect.stringMatching(/Kept private/) });
    assertNoPrivateFields(result, [...PRIVATE, "shop@example.com"]);
  });

  it("still works when there is no scan, passes the private-field guard and is labelled demo for a demo workspace", async () => {
    const result = ok(await shopFacts(auth(), {}));
    expect(result.note).toBeUndefined();
    assertNoPrivateFields(result, PRIVATE);
    queries.loadWorkspaceContext.mockImplementation(async (m: Membership) => ({ ...context(m), workspace: { ...context(m).workspace, isDemo: true } }));
    expect(ok(await shopFacts(auth(), {})).demo).toBe(true);
  });
});
