import "server-only";
import type { Pool, PoolClient } from "pg";
import { getPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { GBP_SCOPE_REQUIRED } from "@/lib/oauth/google-connection";
import type { ReviewChoiceContext, ReviewSelection } from "@/lib/publishing/review-selection";
import { approveVersion, createVersion, type ActionScope } from "@/lib/workspace/versions";
import { localized } from "@/lib/domain";
import { completionId } from "@/lib/workspace/completion-id";
import { artifactRepository } from "./artifacts";
import { publishingRepository } from "./publishing";

type Executor = Pick<Pool, "query">;
type PoolLike = Pick<Pool, "connect">;

export interface BoundReview {
  version_id: string;
  workspace_id: string;
  location_id: string;
  connection_id: string | null;
  place_id: string;
  review_name: string;
  review_revision: string;
  facts_revision_id: string | null;
  expires_at: Date;
}

export class ReviewBindingError extends Error {
  constructor(readonly code: "review_binding_changed" | "version_changed" | "unbound_target") {
    super(code);
  }
}

export function sameReviewScope(left: ReviewChoiceContext, right: ReviewChoiceContext): boolean {
  return left.workspaceId === right.workspaceId && left.locationId === right.locationId &&
    left.actionId === right.actionId && left.placeId === right.placeId &&
    left.connectionId === right.connectionId && left.factsRevisionId === right.factsRevisionId;
}

export async function reviewChoiceContext(
  scope: ActionScope, actorId: string, pool: Executor = getPool(), lock = false,
): Promise<ReviewChoiceContext | null> {
  if (!scope.locationId) return null;
  const values = [scope.actionId, scope.workspaceId, scope.locationId, actorId, GBP_SCOPE_REQUIRED];
  const row = (await pool.query<{
    placeId: string; connectionId: string; factsRevisionId: string | null; baseVersionId: string | null;
  }>(`SELECT l.place_id AS "placeId", c.id AS "connectionId",
        (SELECT current_revision_id FROM brand_profiles WHERE workspace_id=w.id) AS "factsRevisionId",
        (SELECT id FROM output_versions WHERE action_id=a.id AND workspace_id=w.id ORDER BY version_no DESC LIMIT 1) AS "baseVersionId"
      FROM actions a
      JOIN workspaces w ON w.id=a.workspace_id AND w.tier IN ('lite','paid') AND NOT w.is_demo AND NOT w.is_internal
      JOIN locations l ON l.id=a.location_id AND l.workspace_id=w.id AND l.place_id IS NOT NULL
      JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=$4 AND m.accepted_at IS NOT NULL
      JOIN oauth_connections c ON c.workspace_id=w.id AND c.provider='google_gbp' AND c.status='active' AND $5=ANY(c.scopes)
      WHERE a.id=$1 AND w.id=$2 AND l.id=$3 AND a.template_key='review-response'
        AND a.action_state NOT IN ('cancelled','dismissed','expired')
        AND (m.role='owner' OR (m.role='manager' AND (m.location_scope IS NULL OR l.id=ANY(m.location_scope))))
      ${lock ? "FOR UPDATE OF a FOR SHARE OF w,l,m,c" : ""}`, values)).rows[0];
  return row ? {
    ...row, actorId, actionId: scope.actionId, workspaceId: scope.workspaceId, locationId: scope.locationId,
  } : null;
}

export async function boundReview(versionId: string, pool: Executor = getPool()): Promise<BoundReview | null> {
  return (await pool.query<BoundReview>(`SELECT b.* FROM review_reply_bindings b
    JOIN output_versions v ON v.id=b.version_id AND v.workspace_id=b.workspace_id
    JOIN actions a ON a.id=v.action_id AND a.workspace_id=b.workspace_id AND a.location_id=b.location_id
    JOIN locations l ON l.id=a.location_id AND l.workspace_id=a.workspace_id WHERE b.version_id=$1`, [versionId])).rows[0] ?? null;
}

export async function createBoundReviewDraft(
  selected: ReviewSelection, body: string, pool: PoolLike = getPool(),
) {
  return withTransaction(async client => {
    const current = await reviewChoiceContext(selected, selected.actorId, client, true);
    if (!current || !sameReviewScope(current, selected) || selected.expiresAt <= Date.now()) {
      throw new ReviewBindingError("review_binding_changed");
    }
    if (current.baseVersionId !== selected.baseVersionId) throw new ReviewBindingError("version_changed");
    const version = await createVersion(artifactRepository(client), {
      actionId: selected.actionId, actorId: selected.actorId, authorType: "user", body,
      baseVersionId: selected.baseVersionId, meta: { review_reply_mode: "managed_single" },
    });
    const inserted = await client.query(`INSERT INTO review_reply_bindings
      (version_id,workspace_id,location_id,connection_id,place_id,review_name,review_revision,facts_revision_id,expires_at,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING version_id`,
    [version.versionId, selected.workspaceId, selected.locationId, selected.connectionId,
      selected.placeId, selected.reviewName, selected.reviewRevision, selected.factsRevisionId,
      new Date(selected.expiresAt), selected.actorId]);
    if (inserted.rowCount !== 1) throw new ReviewBindingError("review_binding_changed");
    return version;
  }, pool);
}

async function requireCurrentBinding(input: {
  scope: ActionScope; versionId: string; actorId: string; binding: BoundReview;
}, client: PoolClient) {
  const current = await reviewChoiceContext(input.scope, input.actorId, client, true);
  const bound = await boundReview(input.versionId, client);
  if (!current || !bound || current.workspaceId !== bound.workspace_id || current.locationId !== bound.location_id ||
    current.connectionId !== bound.connection_id || current.placeId !== bound.place_id ||
    current.factsRevisionId !== bound.facts_revision_id || bound.expires_at.getTime() <= Date.now() ||
    bound.review_name !== input.binding.review_name || bound.review_revision !== input.binding.review_revision) {
    throw new ReviewBindingError("review_binding_changed");
  }
  if (current.baseVersionId !== input.versionId) throw new ReviewBindingError("version_changed");
  return bound;
}

export type BoundReviewDecision = {
  scope: ActionScope;
  versionId: string;
  actorId: string;
  binding: BoundReview;
};

export function approveBoundReview(input: BoundReviewDecision & { comment: string | null }, pool: PoolLike = getPool()) {
  return withTransaction(async client => {
    await requireCurrentBinding(input, client);
    await client.query("SELECT set_config('app.checked_review_approval', $1, true)", [input.versionId]);
    return approveVersion(artifactRepository(client), input);
  }, pool);
}

export function beginBoundReview(input: BoundReviewDecision & {
  targetRef: string; idempotencyKey: string;
}, pool: PoolLike = getPool()) {
  return withTransaction(async client => {
    const bound = await requireCurrentBinding(input, client);
    if (bound.review_name !== input.targetRef) throw new ReviewBindingError("unbound_target");
    await client.query("SELECT set_config('app.checked_review_publish', $1, true)", [input.versionId]);
    return publishingRepository(client).begin(input);
  }, pool);
}

export function pilotSettlementRepository(pool: PoolLike & Executor = getPool()) {
  return {
    getDelivery: publishingRepository(pool).getDelivery,
    finish(input: Parameters<ReturnType<typeof publishingRepository>["finish"]>[0]) {
      return withTransaction(async client => {
        const repository = publishingRepository(client);
        const delivery = await repository.getDelivery(input.deliveryId);
        if (!delivery?.managedReviewReply || delivery.channel !== "google_business") throw new ReviewBindingError("unbound_target");
        const result = await repository.finish(input);
        if (result.kind !== "finished" || result.state !== "published") return result;
        const target = (await client.query<{ workspace_slug: string; location_slug: string; recipient: string }>(
          `SELECT w.slug AS workspace_slug,l.slug AS location_slug,m.user_id AS recipient
           FROM deliveries d JOIN actions a ON a.id=$2 AND a.workspace_id=d.workspace_id
           JOIN workspaces w ON w.id=a.workspace_id
           JOIN locations l ON l.id=a.location_id AND l.workspace_id=w.id
           JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=d.created_by AND m.accepted_at IS NOT NULL
           WHERE d.id=$1 AND (m.role='owner' OR (m.role='manager' AND (m.location_scope IS NULL OR l.id=ANY(m.location_scope))))`,
          [delivery.id, delivery.actionId])).rows[0];
        if (target) {
          const id = completionId("fixture-review-receipt", delivery.id, target.recipient);
          const href = `/owner/${encodeURIComponent(target.workspace_slug)}/actions/${delivery.actionId}?version=${delivery.versionId}&location=${encodeURIComponent(target.location_slug)}`;
          await client.query(`INSERT INTO workspace_notifications(id,workspace_id,user_id,kind,title,href)
            VALUES ($1,$2,$3,'delivery.exported',$4,$5) ON CONFLICT (id) DO NOTHING`,
          [id, delivery.workspaceId, target.recipient,
            localized("Test reply verified", "測試回覆已核實", "測試回覆已確認"), href]);
        }
        return result;
      }, pool);
    },
  };
}

export async function markPilotWrite(input: {
  deliveryId: string; versionId: string; workspaceId: string; locationId: string;
  connectionId: string; actorId: string;
}, pool: Executor = getPool()): Promise<boolean> {
  const { deliveryId, versionId, workspaceId, locationId, connectionId, actorId } = input;
  const result = await pool.query(`UPDATE deliveries d SET payload=COALESCE(d.payload,'{}'::jsonb) ||
      jsonb_build_object('pilot_write_started_at',now())
    FROM output_versions v, review_reply_bindings b, locations l, oauth_connections c, workspace_members m, workspaces w
    WHERE d.id=$1 AND d.version_id=$2 AND d.workspace_id=$3 AND d.created_by=$6
      AND d.state='publishing' AND d.channel='google_business' AND d.mode='publish'
      AND NOT COALESCE(d.payload ? 'pilot_write_started_at',false)
      AND v.id=d.version_id AND v.workspace_id=d.workspace_id AND v.approval_state='approved'
      AND NOT EXISTS (SELECT 1 FROM output_versions newer WHERE newer.action_id=v.action_id AND newer.version_no>v.version_no)
      AND b.version_id=v.id AND b.workspace_id=d.workspace_id AND b.location_id=$4
      AND b.expires_at > now() AND b.review_name=d.target_ref AND b.connection_id=$5
      AND b.facts_revision_id IS NOT DISTINCT FROM (SELECT current_revision_id FROM brand_profiles WHERE workspace_id=d.workspace_id)
      AND w.id=d.workspace_id AND w.tier IN ('lite','paid') AND NOT w.is_demo AND NOT w.is_internal
      AND l.id=b.location_id AND l.workspace_id=d.workspace_id AND l.place_id=b.place_id
      AND c.id=b.connection_id AND c.workspace_id=d.workspace_id AND c.status='active' AND c.provider='google_gbp'
      AND $7=ANY(c.scopes) AND (c.expires_at IS NULL OR c.expires_at>now())
      AND m.workspace_id=b.workspace_id AND m.user_id=$6 AND m.accepted_at IS NOT NULL
      AND (m.role='owner' OR (m.role='manager' AND (m.location_scope IS NULL OR l.id=ANY(m.location_scope))))
    RETURNING d.id`, [deliveryId, versionId, workspaceId, locationId, connectionId, actorId, GBP_SCOPE_REQUIRED]);
  return result.rowCount === 1;
}
