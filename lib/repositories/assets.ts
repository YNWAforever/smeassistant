import "server-only";
import { DatabaseError, type Pool } from "pg";
import { getPool } from "../db/client";
import type { AssetRow, AssetUploadAudit, UpdateRightsInput } from "../workspace/assets";
import type { AuditEvent } from "../workspace/audit";

const ASSET_UPLOADED_EVENT = "asset.uploaded" satisfies AuditEvent;
const ASSET_RIGHTS_EVENT = "asset.rights_confirmed" satisfies AuditEvent;
const COLUMNS = "id,workspace_id,location_id,kind,storage_path,filename,alt_text,rights_status,rights_confirmed_at::text,uploaded_by,created_at::text";
export function assetRepository(client?: Pick<Pool, "query">) {
  const db = () => client ?? getPool();
  return {
    async list(workspaceId: string): Promise<AssetRow[]> { return (await db().query<AssetRow>(`SELECT ${COLUMNS} FROM assets WHERE split_part(storage_path,'/',3) <> '__conversation_document__' AND workspace_id=$1 ORDER BY created_at DESC`, [workspaceId])).rows; },
    async get(workspaceId: string, id: string): Promise<AssetRow | null> { return (await db().query<AssetRow>(`SELECT ${COLUMNS} FROM assets WHERE split_part(storage_path,'/',3) <> '__conversation_document__' AND workspace_id=$1 AND id=$2 AND (location_id IS NULL OR EXISTS(SELECT 1 FROM locations l WHERE l.id=assets.location_id AND l.workspace_id=assets.workspace_id))`, [workspaceId, id])).rows[0] ?? null; },
    async insert(row: Omit<AssetRow, "created_at">, audit?: AssetUploadAudit): Promise<AssetRow> {
      const insert = `INSERT INTO assets(id,workspace_id,location_id,kind,storage_path,filename,alt_text,rights_status,rights_confirmed_at,uploaded_by)
        SELECT $1,$2,$3,$4,$5,$6,$7,'needs_review',NULL,$8
        WHERE $3::uuid IS NULL OR EXISTS(SELECT 1 FROM locations WHERE id=$3 AND workspace_id=$2)`;
      const values: unknown[] = [row.id, row.workspace_id, row.location_id, row.kind, row.storage_path, row.filename, row.alt_text, row.uploaded_by];
      const result = audit ? await db().query<AssetRow>(`WITH uploaded AS (
        ${insert} RETURNING *
      ), audited AS (
        INSERT INTO audit_events(workspace_id,location_id,actor_type,actor_id,event,entity_type,entity_id,payload,created_at)
        SELECT workspace_id,location_id,'user',uploaded_by,'${ASSET_UPLOADED_EVENT}','asset',id,$9::jsonb,created_at
        FROM uploaded
      ) SELECT ${COLUMNS} FROM uploaded`, [...values, audit])
        : await db().query<AssetRow>(`${insert} RETURNING ${COLUMNS}`, values);
      if (!result.rows[0]) throw new Error("asset_location_invalid");
      return result.rows[0];
    },
    async updateRights(input: UpdateRightsInput): Promise<AssetRow | null> {
      const auditContext = { locale: input.locale, ...(input.ipHash ? { ip_hash: input.ipHash } : {}) };
      const scope = [input.workspaceId, input.assetId, input.locationId];
      try {
        const result = await db().query<AssetRow>(`WITH updated AS (
          UPDATE assets SET rights_status=$4, rights_confirmed_at=clock_timestamp(),
            alt_text=CASE WHEN $5 THEN $6 ELSE alt_text END
          WHERE workspace_id=$1 AND id=$2 AND location_id IS NOT DISTINCT FROM $3::uuid
            AND split_part(storage_path,'/',3) <> '__conversation_document__'
            AND NOT EXISTS (SELECT 1 FROM audit_events WHERE idempotency_key=$9)
          RETURNING *
        ), audited AS (
          INSERT INTO audit_events(workspace_id,location_id,actor_type,actor_id,event,entity_type,entity_id,payload,created_at,idempotency_key)
          SELECT workspace_id,location_id,'user',$7,'${ASSET_RIGHTS_EVENT}','asset',id,
            $8::jsonb || jsonb_build_object('rights_status',rights_status,'filename',filename),rights_confirmed_at,$9
          FROM updated
        ) SELECT ${COLUMNS} FROM updated`, [
          ...scope, input.rightsStatus, input.altText !== undefined, input.altText ?? null,
          input.actorId, auditContext, input.idempotencyKey ?? null,
        ]);
        if (result.rows[0] || !input.idempotencyKey) return result.rows[0] ?? null;
      } catch (error) {
        // A concurrent replay can miss the earlier audit row in its snapshot.
        // The unique-index error rolls the asset update and audit back together.
        if (!input.idempotencyKey || !(error instanceof DatabaseError) || error.code !== "23505" ||
          error.constraint !== "audit_events_idempotency_key_idx") throw error;
      }
      const replay = await db().query<AssetRow>(`SELECT ${COLUMNS} FROM assets
        WHERE workspace_id=$1 AND id=$2 AND location_id IS NOT DISTINCT FROM $3::uuid
          AND split_part(storage_path,'/',3) <> '__conversation_document__'
          AND EXISTS (SELECT 1 FROM audit_events WHERE idempotency_key=$4 AND workspace_id=$1 AND entity_id=$2
            AND location_id IS NOT DISTINCT FROM $3::uuid AND actor_id=$5 AND event='${ASSET_RIGHTS_EVENT}')`,
      [...scope, input.idempotencyKey, input.actorId]);
      return replay.rows[0] ?? null;
    },
  };
}
