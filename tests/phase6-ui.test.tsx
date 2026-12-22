import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { BrandView } from "@/components/workspace/brand-view";
import { EvidenceGallery } from "@/components/workspace/evidence-gallery";
import { RescanButton, rescanFailureMessage } from "@/components/workspace/rescan-button";
import { TeamView } from "@/components/workspace/team-view";
import { getMessages } from "@/lib/i18n";
import type { EvidenceGalleryItem } from "@/lib/report/view-model";
import type { BrandProfile } from "@/lib/workspace/brand";
import type { TeamModel } from "@/lib/workspace/team";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

/**
 * Phase 6 UI contracts (CONTRACT-6 "Stream B"): the real role drives every
 * control, tier gates carry the billing link, and nothing renders demo rows.
 */
const item: EvidenceGalleryItem = { id: "ev-1", provider: "instagram", evidenceType: "post", sourceUrl: "https://instagram.com/p/1", mediaUrl: "https://signed.example/1.jpg", capturedAt: "2026-09-01T10:00:00Z", publishedAt: null, text: "Lunch set", metadata: {}, status: "stored", limitationCode: null };

describe("EvidenceGallery", () => {
  it("renders nothing without items and the report's gallery markup with them", () => {
    expect(renderToStaticMarkup(<EvidenceGallery locale="en" items={[]} />)).toBe("");
    expect(renderToStaticMarkup(<EvidenceGallery locale="en" items={undefined} />)).toBe("");
    const html = renderToStaticMarkup(<EvidenceGallery locale="zh-HK" items={[item]} />);
    expect(html).toContain('class="evidence-passport"');
    expect(html).toContain('src="https://signed.example/1.jpg"');
    expect(html).toContain("instagram · post");
  });
});

describe("RescanButton", () => {
  // Server-resolved and passed down: the rescan now collects a
  // policy-versioned public-evidence consent instead of the route inventing one.
  const base = { market: "hk" as const, locale: "en" as const, workspaceId: "ws", workspaceSlug: "shop", locationId: "loc-1", consentPolicyVersion: "2026-07-28" };
  it("is hidden for viewers", () => {
    expect(renderToStaticMarkup(<RescanButton {...base} tier="paid" role="viewer" />)).toBe("");
  });
  it("is absent on lite, so there is no unusable rescan or plan detour", () => {
    const html = renderToStaticMarkup(<RescanButton {...base} tier="lite" role="owner" />);
    expect(html).toBe("");
  });
  it("is enabled for a paid member with a location, hidden for the all-locations scope", () => {
    expect(renderToStaticMarkup(<RescanButton {...base} tier="paid" role="manager" />)).not.toContain('disabled=""');
    expect(renderToStaticMarkup(<RescanButton {...base} locationId={null} tier="paid" role="owner" />)).toBe("");
  });
});

const team: TeamModel = {
  members: [
    { id: "m-owner", email: "owner@example.com", role: "owner", userId: "u1", acceptedAt: "2026-08-01T00:00:00Z", invitedAt: null, locationScope: null },
    { id: "m-mgr", email: "may@example.com", role: "manager", userId: "u2", acceptedAt: "2026-08-02T00:00:00Z", invitedAt: "2026-08-01T00:00:00Z", locationScope: ["loc-1"] },
    { id: "m-view", email: "ken@example.com", role: "viewer", userId: null, acceptedAt: null, invitedAt: "2026-08-03T00:00:00Z", locationScope: null },
  ],
  locations: [
    { id: "loc-1", slug: "yik-yam", name: "Yik Yam Street", address: null, district: null, isPrimary: true, placeId: null },
    { id: "loc-2", slug: "tin-hau", name: "Tin Hau", address: null, district: null, isPrimary: false, placeId: null },
  ],
};

describe("TeamView", () => {
  it("gives owners the invite sheet and remove buttons, never a preview-role select", () => {
    const html = renderToStaticMarkup(<TeamView locale="en" workspaceId="ws" role="owner" timezone="Asia/Hong_Kong" model={team} />);
    expect(html).toContain("Invite member");
    expect(html).toContain("Remove may@example.com");
    expect(html).toContain("Remove ken@example.com");
    expect(html).not.toContain("Remove owner@example.com");
    expect(html).not.toContain("Preview as");
    expect(html).not.toContain("role-notice");
    expect(html).toContain("Invite pending");
  });
  it("shows managers and viewers the read-only table behind the permission banner", () => {
    const html = renderToStaticMarkup(<TeamView locale="zh-HK" workspaceId="ws" role="viewer" timezone="Asia/Hong_Kong" model={team} />);
    expect(html).toContain("role-notice");
    expect(html).not.toContain("邀請成員");
    expect(html).not.toContain("移除");
    expect(html).toContain("Yik Yam Street");
    expect(html).toContain("所有地點");
  });
});

const brand: BrandProfile = { workspaceId: "ws", voice: "professional", voiceConfigured: true, approvedClaims: ["20 seats"], prohibitedTerms: ["best"], languages: ["zh-HK", "en"], facts: { seats: "20" }, updatedAt: "2026-09-01T00:00:00Z" };

describe("BrandView", () => {
  it('shows the actual saved revision content separately from the current profile',()=>{
    const history:BrandProfile={...brand,revisionId:'revision-b',revisions:[{id:'revision-a',createdAt:'2026-10-11T00:00:00Z',source:'save',actorId:null,profile:{voice:'warm',approved_claims:['Known prior claim'],prohibited_terms:['Prior forbidden term'],languages:['en'],facts:{seats:'12'}}}]};
    const html=renderToStaticMarkup(<BrandView locale='en' workspaceId='ws' actorId='fixture-owner' role='owner' brand={history}/>);
    expect(html).toContain('Known prior claim');expect(html).toContain('Prior forbidden term');expect(html).toContain('<dd>12</dd>');expect(html).toContain('revision-a');expect(html).toContain('20 seats');
  });
  it("binds the prototype layout to the profile and gates saving on the owner role", () => {
    const owner = renderToStaticMarkup(<BrandView locale="en" workspaceId="ws" actorId="fixture-owner" role="owner" brand={brand} />);
    expect(owner).toContain('type="submit"');
    expect(owner).toMatch(/<button[^>]*type="submit"[^>]*>.*?Save<\/button>/);
    expect(owner).not.toContain("role-notice");
    expect(owner).toContain("Clear and professional");
    expect(owner).toContain("20 seats");
    expect(owner).toContain('value="seats"');
    // QA F-16: one written date format, not an ISO date beside it.
    expect(owner).toContain("Updated 1 Sept 2026");
    const viewer = renderToStaticMarkup(<BrandView locale="zh-TW" workspaceId="ws" actorId="fixture-viewer" role="viewer" brand={brand} />);
    expect(viewer).not.toContain('type="submit"');
    expect(viewer).toContain("role-notice");
    expect(viewer).toContain('readOnly=""');
  });
});

describe("rescanFailureMessage budget refusals", () => {
  const EXPECTED = {
    en: { workspace: "This workspace has reached today's scan limit. Try again tomorrow.", capacity: "Scanning is at capacity right now. Please try again in a few hours." },
    "zh-HK": { workspace: "此工作台今日的掃描次數已達上限，請明天再試。", capacity: "掃描服務暫時已滿額，請於數小時後再試。" },
    "zh-TW": { workspace: "此工作台今日的掃描次數已達上限，請明天再試。", capacity: "掃描服務目前已達上限，請於幾個小時後再試。" },
  } as const;

  it.each(["en", "zh-HK", "zh-TW"] as const)("names the workspace limit and global capacity separately in %s", (locale) => {
    expect(rescanFailureMessage({ ok: false, status: 429, error: "workspace_scan_budget_reached" }, locale)).toBe(EXPECTED[locale].workspace);
    expect(rescanFailureMessage({ ok: false, status: 503, error: "at_capacity" }, locale)).toBe(EXPECTED[locale].capacity);
  });

  it("gives distinct recovery steps for the two rescan conflicts", () => {
    expect(rescanFailureMessage({ ok: false, status: 409, error: "consent_policy_stale" }, "en")).toContain("confirm");
    expect(rescanFailureMessage({ ok: false, status: 409, error: "snapshot_not_rescannable" }, "en")).toContain("Start a new scan");
  });

  it("still reports the per-workspace rate limit as the rate limit", () => {
    expect(rescanFailureMessage({ ok: false, status: 429, error: "rate_limited" }, "en")).toBe("Rescan limit reached for today (3 per workspace); try again tomorrow.");
  });

  it.each(["en", "zh-HK", "zh-TW"] as const)("shows the paused, nothing-started copy (P3.5d) in %s, ahead of the capacity refusal", (locale) => {
    // A rescan refusal never created a job, so this is "nothing was started",
    // not the scanning page's "your scan is saved" (which is only true there).
    expect(rescanFailureMessage({ ok: false, status: 503, error: "paused" }, locale)).toBe(getMessages(locale).pause.scansNotStarted);
  });
});
