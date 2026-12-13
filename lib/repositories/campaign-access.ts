import "server-only";
import type { PoolClient } from "pg";

// Fixed aliases a (action), v (version) and origin (the server-recorded run).
// A member edit inherits its run marker but has no action_run_id of its own.
const matchesOrigin = `origin.workspace_id=a.workspace_id AND origin.action_id=a.id
  AND origin.id::text=v.meta->>'campaign_run_id' AND origin.agent_key='promotion_copy' AND origin.state='succeeded'
  AND (v.author_type='user' OR v.action_run_id=origin.id)
  AND origin.input #>> '{campaign,offerId}'=a.offer_id::text AND v.meta->>'offer_id'=a.offer_id::text
  AND origin.input #> '{campaign,expectedOfferRevision}'=v.meta->'offer_revision'
  AND ((a.template_key='offer-instagram-post' AND origin.input #>> '{campaign,channel}'='instagram')
    OR (a.template_key='offer-google-post' AND origin.input #>> '{campaign,channel}'='google'))`;

export const campaignOrigin = `EXISTS (SELECT 1 FROM action_runs origin WHERE ${matchesOrigin})`;

/** Only the creator or a shared editor with current rights at the exact offer scope
 * may change a campaign. Pin the chat before the editor row, as sharing does.
 * Read-only preflights and Today use the same predicate without taking locks. */
export function campaignEditor(actor: "$3" | "$4" | "$5", lock = false) {
  return `EXISTS (
    SELECT 1 FROM (
      SELECT c.id,c.workspace_id,c.created_by FROM action_runs origin
      JOIN studio_conversations c ON c.workspace_id=origin.workspace_id AND c.id::text=origin.input #>> '{campaign,conversationId}'
      JOIN workspace_members wm ON wm.workspace_id=c.workspace_id AND wm.user_id=${actor} AND wm.accepted_at IS NOT NULL
      JOIN offers o ON o.workspace_id=c.workspace_id AND o.id=a.offer_id AND o.location_id IS NOT DISTINCT FROM c.location_id
      WHERE ${matchesOrigin} AND c.status='active' AND c.location_id IS NOT DISTINCT FROM a.location_id
        AND (wm.role='owner' OR (wm.role='manager' AND (wm.location_scope IS NULL OR c.location_id=ANY(wm.location_scope))))
      ${lock ? "FOR SHARE OF wm,c" : ""}
    ) chat
    WHERE chat.created_by=${actor} OR EXISTS (
      SELECT 1 FROM studio_conversation_members sm
      WHERE sm.workspace_id=chat.workspace_id AND sm.conversation_id=chat.id AND sm.user_id=${actor} AND sm.role='editor'
      ${lock ? "FOR SHARE" : ""}
    )
  )`;
}

/** Run after the action lock, in the same transaction as the write. A broken
 * campaign reference must fail closed even when the pilot switch is off. */
export async function lockCampaignVersion(
  db: Pick<PoolClient, "query">, scope: { workspaceId: string; actionId: string; versionId: string }, actorId: string | null,
) {
  const result = await db.query(
    `SELECT 1 FROM actions a JOIN output_versions v ON v.workspace_id=a.workspace_id AND v.action_id=a.id
     WHERE a.workspace_id=$1 AND a.id=$2 AND v.id=$3 AND ${campaignEditor("$4", true)}`,
    [scope.workspaceId, scope.actionId, scope.versionId, actorId],
  );
  return result.rows.length > 0;
}
