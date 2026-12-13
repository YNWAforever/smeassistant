import "server-only";
import type { PoolClient } from "pg";
import type { Offer } from "../workspace/offers";

export type CampaignVersionRef = { versionId: string; versionNo: number; offerRevision: number | null };

/** The caller holds the authorized offer and action locks. A stale head is
 * still the optimistic concurrency token, never source copy for a new offer. */
export async function latestCampaignVersion(
  db: Pick<PoolClient, "query">, offer: Offer, actionId: string, includeBody = false,
): Promise<{ ref: CampaignVersionRef; body: string | null } | null> {
  const latest = (await db.query<{
    id: string; version_no: number; meta: { offer_id?: string; offer_revision?: number } | null; body: string | null;
  }>(`SELECT id,version_no,meta,CASE WHEN $3 AND meta @> $4::jsonb THEN left(body,20000) END AS body
       FROM output_versions WHERE action_id=$1 AND workspace_id=$2 ORDER BY version_no DESC LIMIT 1`,
    [actionId, offer.workspaceId, includeBody, JSON.stringify({ offer_id: offer.id, offer_revision: offer.revision })],
  )).rows[0];
  if (!latest) return null;
  const revision = latest.meta?.offer_id === offer.id ? latest.meta.offer_revision : null;
  return {
    ref: { versionId: latest.id, versionNo: latest.version_no, offerRevision: Number.isSafeInteger(revision) ? revision! : null },
    body: latest.body,
  };
}
