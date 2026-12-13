import "server-only";
import type { Membership } from "@/lib/auth";
import type { PrototypeLocale } from "@/lib/copy";
import { formatOfferPrice, marketCurrency } from "@/lib/workspace/offer-format";
import { canUseOffer, type Offer } from "@/lib/workspace/offers";
import { canAccessStudioLocation, type ActiveScope } from "./active-scope";
import type { CampaignCommand } from "./types";

export interface CampaignSource {
  membership: Membership;
  scope: ActiveScope;
  market: "hk" | "tw";
  locale: PrototypeLocale;
}

export type StudioCampaignOffer = Pick<Offer, "id" | "title" | "details" | "terms" | "validFrom" | "validUntil" | "revision"> & {
  price: string | null;
};

export interface StudioCampaignInputs {
  status: "ready" | "no_offers" | "unavailable";
  locationSlug: string;
  voice: NonNullable<CampaignCommand["voice"]> | null;
  aiStatus: "ready" | "paused" | "unconfigured";
  offers: StudioCampaignOffer[];
  offerCount: number;
  otherScopes: boolean;
}

export function canOpenBrief({ membership, scope }: CampaignSource): boolean {
  return scope.writable && scope.workspaceId === membership.workspaceId &&
    canAccessStudioLocation(membership, scope.locationId) && canUseOffer(membership, scope.locationId);
}

/** For other accessible scopes, expose only whether switching scope might help.
 * Keep workspace-wide and branch offers separate, like the action run gate. */
export function selectCampaignOffers(source: CampaignSource, rows: Offer[]) {
  const { membership, scope, market, locale } = source;
  const eligible = canOpenBrief(source) ? rows.filter(offer =>
    offer.workspaceId === scope.workspaceId && offer.status === "confirmed" && !!offer.confirmedAt &&
    !offer.expired && canAccessStudioLocation(membership, offer.locationId) && canUseOffer(membership, offer.locationId) &&
    (offer.priceAmount === null ? offer.currency === null : offer.currency === marketCurrency(market))
  ) : [];
  const here = eligible.filter(row => row.locationId === scope.locationId)
    .sort((a, b) => a.validUntil.localeCompare(b.validUntil) || a.id.localeCompare(b.id));
  const offers: StudioCampaignOffer[] = here.slice(0, 8).map(row => ({
    id: row.id, title: row.title, details: row.details, terms: row.terms,
    revision: row.revision, validFrom: row.validFrom, validUntil: row.validUntil,
    // zh-TW formats TWD as a bare "$". Keep the market visible in a multilingual workspace.
    price: formatOfferPrice(row.priceAmount, row.currency, locale)?.replace(/^\$/, market === "tw" ? "NT$" : "HK$") ?? null,
  }));
  return { offers, offerCount: here.length, otherScopes: eligible.length > here.length };
}
