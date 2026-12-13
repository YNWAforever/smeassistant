import "server-only";
import type { Pool } from "pg";
import { conflictingOfferFacts, offerDatesMissing, offerPriceMismatch, offerProhibitedHits, type OfferEvidence } from "@/lib/agents/offer-checks";
import { getPool } from "@/lib/db/client";
import { artifactRepository } from "@/lib/repositories/artifacts";
import { offerRepository } from "@/lib/repositories/offers";
import { offerEvidence } from "./runs";
import type { VersionScope } from "./versions";

type Copy = { body: string; alt_text?: string | null };

export function campaignApprovalConflict(copy: Copy, offer: OfferEvidence, prohibited: string[]): boolean {
  const combined = [copy.body, copy.alt_text].filter(Boolean).join("\n");
  return offerPriceMismatch(copy.body, offer) || offerDatesMissing(copy.body, offer) ||
    conflictingOfferFacts(combined, offer) || offerProhibitedHits(combined, prohibited).length > 0;
}

/** Read the immutable candidate, including a member edit, after normal task authorization.
 * Approval still runs the database's atomic revision, expiry and latest-version guards. */
export async function checkCampaignApproval(scope: VersionScope, db: Pick<Pool, "query"> = getPool()) {
  const row = (await db.query<Copy & { offer_id: string; revision: unknown; approval_state: string }>(
    `SELECT v.body,v.alt_text,v.approval_state,a.offer_id,v.meta->'offer_revision' AS revision
       FROM output_versions v
       JOIN actions a ON a.workspace_id=v.workspace_id AND a.id=v.action_id
       JOIN action_runs r ON r.workspace_id=a.workspace_id AND r.action_id=a.id AND r.id::text=v.meta->>'campaign_run_id'
      WHERE v.workspace_id=$1 AND v.action_id=$2 AND v.id=$3 AND a.location_id IS NOT DISTINCT FROM $4::uuid
        AND r.agent_key='promotion_copy' AND r.state='succeeded' AND r.input->'campaign'->>'offerId'=a.offer_id::text
        AND v.meta->>'offer_id'=a.offer_id::text`,
    [scope.workspaceId, scope.actionId, scope.versionId, scope.locationId],
  )).rows[0];
  if (!row) return "version_not_found";
  if (row.approval_state === "approved") return null;
  const offer = await offerRepository(db).get(scope.workspaceId, row.offer_id);
  if (!offer || offer.status !== "confirmed" || !offer.confirmedAt) return "offer_inactive";
  if (offer.expired) return "offer_expired";
  if (offer.locationId !== scope.locationId || offer.revision !== row.revision) return "offer_changed";
  const brand = await artifactRepository(db).assistantBrand(scope.workspaceId);
  const prohibited = Array.isArray(brand?.prohibited_terms)
    ? brand.prohibited_terms.filter((value): value is string => typeof value === "string") : [];
  return campaignApprovalConflict(row, offerEvidence(offer, null), [...offer.prohibitedTerms, ...prohibited])
    ? "offer_conflict" : null;
}
