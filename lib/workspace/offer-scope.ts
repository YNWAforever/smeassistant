import type { Pool, PoolClient } from "pg";
import type { Membership } from "@/lib/auth";
import { withTransaction } from "@/lib/db/transaction";
import { offerRepository } from "@/lib/repositories/offers";
import { canManageOffer, canUseOffer, marketCurrency, OfferError, type Offer } from "./offers";

export interface OfferScope {
  offerId: string;
  workspaceId: string;
  locationId: string | null;
  revision: number;
}

export async function loadOfferScope(offerId: string): Promise<OfferScope | null> {
  return offerRepository().scope(offerId);
}

export interface LockedOffer {
  client: PoolClient;
  offer: Offer;
  member: Membership;
  intent: "manage" | "promote";
}

/**
 * The preliminary read authorizes the request before rate limiting. Recheck the
 * same scope and accepted membership after waiting for the offer lock. Use a
 * separate statement for the mutation so a relocation sees actions committed
 * while it waited, including those just created by a concurrent promotion.
 */
export function withLockedOffer<T>(
  scope: OfferScope, actor: Membership, intent: LockedOffer["intent"],
  run: (locked: LockedOffer) => Promise<T>, pool?: Pick<Pool, "connect">,
): Promise<T> {
  return withTransaction(async client => {
    const repo = offerRepository(client);
    const offer = await repo.lock(scope.workspaceId, scope.offerId);
    if (!offer || offer.workspaceId !== scope.workspaceId || offer.id !== scope.offerId) throw new OfferError("offer_not_found");
    if (intent === "promote" && !canUseOffer(actor, offer.locationId)) throw new OfferError("forbidden");
    if (offer.locationId !== scope.locationId || offer.revision !== scope.revision) {
      throw new OfferError(intent === "promote" ? "offer_changed" : "offer_revision_changed");
    }
    const access = await repo.lockAccess(scope.workspaceId, actor.userId, offer.locationId);
    if (!access || actor.workspaceId !== scope.workspaceId) throw new OfferError("forbidden");
    const member = { ...actor, role: access.role, locationScope: access.locationScope };
    const allowed = intent === "manage" ? canManageOffer : canUseOffer;
    if (!allowed(actor, offer.locationId) || !allowed(member, offer.locationId)) throw new OfferError("forbidden");
    if (intent === "promote") {
      if (offer.status !== "confirmed" || !offer.confirmedAt || (access.market !== "hk" && access.market !== "tw") ||
          (offer.currency !== null && offer.currency !== marketCurrency(access.market))) throw new OfferError("offer_inactive");
      // Confirmation, creation and approval share the workspace-local expiry check.
      // The Kinnso sender separately checks current validity in the destination market.
      if (offer.expired) throw new OfferError("offer_expired");
    }
    return run({ client, offer, member, intent });
  }, pool);
}
