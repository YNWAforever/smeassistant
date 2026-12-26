import "server-only";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { getPool } from "../db/client";
import { VersionError, type VersionScope } from "../workspace/versions";
import { campaignEditor } from "./campaign-access";

export function exportIntentKey(versionId: string, mode: string, key: string) {
  return createHash("sha256").update(JSON.stringify(["artifact-export", versionId, mode, key])).digest("hex");
}

type ReceiptRow = {
  approval_state: string;
  delivery_id: string | null;
  counted: boolean | null;
  period: string | null;
  approved_deliveries: number | null;
  allowance: number | null;
};

export async function readExportReceipt(
  scope: VersionScope, actorId: string, mode: "copy" | "export", key: string | null,
  db: Pick<Pool, "query"> = getPool(),
) {
  try {
    const result = await db.query<ReceiptRow>(
      `SELECT v.approval_state, public.offer_current_for_version(v),
         d.id AS delivery_id, d.counted, u.period, u.approved_deliveries, u.allowance
       FROM output_versions v
       JOIN actions a ON a.workspace_id=v.workspace_id AND a.id=v.action_id
       JOIN workspaces w ON w.id=a.workspace_id
       JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=$4 AND m.accepted_at IS NOT NULL
       LEFT JOIN deliveries d ON d.workspace_id=w.id AND d.version_id=v.id AND d.created_by=m.user_id
         AND d.mode=$5 AND d.state='exported' AND ($6::text IS NULL OR d.idempotency_key=$6)
       LEFT JOIN workspace_usage u ON u.workspace_id=w.id AND u.period=to_char(now() AT TIME ZONE w.timezone,'YYYY-MM')
       WHERE w.id=$1 AND a.id=$2 AND v.id=$3 AND a.location_id IS NOT DISTINCT FROM $7::uuid
         AND (m.role='owner' OR (m.role='manager' AND (m.location_scope IS NULL OR a.location_id=ANY(m.location_scope))))
         AND ${scope.campaign ? campaignEditor("$4") : "NOT (v.meta ? 'campaign_run_id')"}
       ORDER BY d.counted DESC, d.created_at, d.id LIMIT 1`,
      [scope.workspaceId, scope.actionId, scope.versionId, actorId, mode,
        key ? exportIntentKey(scope.versionId, mode, key) : null, scope.locationId],
    );
    const row = result.rows[0];
    if (!row) throw new VersionError("version_not_found");
    if (row.approval_state !== "approved") throw new VersionError("not_approved");
    if (!row.delivery_id) return null;
    return {
      deliveryId: row.delivery_id,
      counted: false,
      receiptCounted: row.counted,
      ...(row.period && row.approved_deliveries !== null
        ? { usage: { period: row.period, approved_deliveries: row.approved_deliveries, allowance: row.allowance } }
        : { usage: null, usagePending: true }),
    };
  } catch (error) {
    if (error instanceof VersionError) throw error;
    if (error instanceof Error && (error.message === "offer_changed" ||
        error.message === "offer_inactive" || error.message === "offer_expired")) throw new VersionError(error.message);
    throw new Error("receipt_unavailable");
  }
}
