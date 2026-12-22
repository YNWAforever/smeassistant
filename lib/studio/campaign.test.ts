import { describe, expect, it, vi } from "vitest";
import type { Membership } from "@/lib/auth";
import type { Offer } from "@/lib/workspace/offers";
import { selectCampaignOffers } from "./campaign";
import { loadStudioCampaignInputs } from "./campaign-inputs";

const workspaceId = "abcdef01-1234-4123-8456-012345678901";
const membership: Membership = { workspaceId, role: "owner", locationScope: null, workspaceSlug: "cafe", userId: "owner", email: "owner@example.test" };
const offer: Offer = {
  id: "a", workspaceId, locationId: "shop", title: "Lunch", details: "Rice and tea", terms: "Dine in",
  validFrom: "2026-12-01", validUntil: "2026-12-15", expired: false, confirmedAt: "2026-11-01",
  status: "confirmed", revision: 2, priceAmount: 88, currency: "HKD", claims: [], prohibitedTerms: [],
  assetId: null, createdAt: "", updatedAt: "",
};
const scope = { workspaceId, locationId: "shop", locationSlug: "central", writable: true, conversationId: null };
const env = { NODE_ENV: "test", CONVERSATION_HOME_ENABLED: "true", CONVERSATION_STUDIO_ENABLED: "true",
  OFFER_PROMOTIONS_ENABLED: "true", STUDIO_CAMPAIGN_ENABLED: "true", STUDIO_CAMPAIGN_WORKSPACE_IDS: workspaceId };
const args = { membership, scope, market: "hk", locale: "en", voice: "warm" } as const;

describe("scoped campaign inputs", () => {
  it("offers only confirmed, unexpired rows with matching location, market and current rights", () => {
    const rows = [
      offer, { ...offer, workspaceId: "foreign" }, { ...offer, locationId: "elsewhere" },
      { ...offer, locationId: null }, { ...offer, expired: true }, { ...offer, status: "draft" as const },
      { ...offer, status: "archived" as const }, { ...offer, confirmedAt: null }, { ...offer, currency: "TWD" as const },
    ];
    const result = selectCampaignOffers(args, rows);
    expect(result.offers).toEqual([expect.objectContaining({ id: "a", price: "HK$88", revision: 2, terms: "Dine in", canEdit: true })]);
    expect(result.offers[0]).not.toHaveProperty("prohibitedTerms");
    expect(result.otherScopes).toBe(true);
    expect(selectCampaignOffers({ ...args, membership: { ...membership, role: "viewer" } }, rows).offers).toHaveLength(0);
  });

  it("does not turn a workspace-wide offer into a branch offer or reveal another branch to a scoped manager", () => {
    const rows = [{ ...offer, locationId: null }, { ...offer, locationId: "other" }];
    const manager = { ...membership, role: "manager" as const, locationScope: ["shop"] };
    expect(selectCampaignOffers({ ...args, membership: manager }, rows)).toMatchObject({ offers: [], otherScopes: false });
    expect(selectCampaignOffers({ ...args, scope: { ...scope, locationId: null, locationSlug: "all" } }, rows).offers).toHaveLength(1);
  });

  it("lets a manager use a workspace-wide offer without marking it editable", () => {
    const manager = { ...membership, role: "manager" as const, locationScope: null };
    const rows = [{ ...offer, locationId: null }];
    const result = selectCampaignOffers({ ...args, membership: manager, scope: { ...scope, locationId: null, locationSlug: "all" } }, rows);
    expect(result.offers).toEqual([expect.objectContaining({ id: "a", canEdit: false })]);
  });

  it("keeps currency independent of language and does not manufacture missing prices", () => {
    const tw = { ...args, market: "tw" as const, locale: "zh-HK" as const };
    const rows = [{ ...offer, currency: "TWD" as const }, { ...offer, id: "b", currency: null, priceAmount: null }];
    expect(selectCampaignOffers(tw, rows).offers.map(o => o.price)).toEqual(["NT$88", null]);
  });

  it("bounds the view and prioritizes earliest expiry", () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ ...offer, id: String(i), validUntil: "2026-12-20" }));
    const result = selectCampaignOffers(args, [...rows, offer]);
    expect(result.offerCount).toBe(11);
    expect(result.offers).toHaveLength(8);
    expect(result.offers[0].id).toBe(offer.id);
  });

  it("reads nothing on denial and distinguishes unavailable from no offers", async () => {
    const list = vi.fn(async () => [offer]);
    expect(await loadStudioCampaignInputs(args, { list, env: {} })).toBeNull();
    expect(await loadStudioCampaignInputs({ ...args, scope: { ...scope, writable: false } }, { list, env })).toBeNull();
    expect(list).not.toHaveBeenCalled();
    const paused = await loadStudioCampaignInputs(args, { list, env, aiStatus: "paused" });
    expect(paused).toMatchObject({ status: "ready", voice: "warm", aiStatus: "paused" });
    const none = await loadStudioCampaignInputs({ ...args, voice: null }, { list: async () => [], env });
    expect(none).toMatchObject({ status: "no_offers", voice: null });
    list.mockRejectedValueOnce(new Error("offline"));
    expect(await loadStudioCampaignInputs(args, { list, env })).toMatchObject({ status: "unavailable", offers: [] });
  });
});
