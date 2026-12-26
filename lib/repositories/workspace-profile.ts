import "server-only";
import type { Pool } from "pg";
import { getPool } from "../db/client";
import { withTransaction } from "../db/transaction";
import { normalizeInstagramHandle } from "../scanner/ig-search/handle";
import { locationInstagram, ScanInputConflict, type LocationInstagramRow } from "../workspace/location-instagram";
import { insertAuditEvent } from "./claims";
import { INSTAGRAM_COLUMNS, LOCATION_TABLES, lockLocationInput, type LocationActor } from "./location-scan-input";

interface HandleUpdate extends LocationActor {
  handle: string | null;
  expectedRevision: number;
  locale: string | null;
}

async function readInput(client: Pick<Pool, "query">, workspaceId: string, locationId: string) {
  return (await client.query<LocationInstagramRow & { updated_by: string | null }>(
    `SELECT ${INSTAGRAM_COLUMNS}, i.updated_by FROM ${LOCATION_TABLES}
     WHERE l.workspace_id=$1 AND l.id=$2`,
    [workspaceId, locationId],
  )).rows[0];
}

export function workspaceProfileRepository(pool?: Pick<Pool, "query" | "connect">) {
  return {
    async instagramInput(workspaceId: string, locationId: string) {
      const row = await readInput(pool ?? getPool(), workspaceId, locationId);
      return row ? locationInstagram(row) : null;
    },

    async setInstagramHandle(update: HandleUpdate) {
      const { workspaceId, locationId, actorId, expectedRevision, handle, locale } = update;
      if (handle !== null && normalizeInstagramHandle(handle) !== handle) throw new ScanInputConflict();
      return withTransaction(async client => {
        if (!await lockLocationInput(client, update, "edit")) return null;
        const row = await readInput(client, workspaceId, locationId);
        if (!row) return null;
        const current = locationInstagram(row);
        if (current.state !== "conflict" && current.revision > 0 && current.handle === handle &&
            (current.revision === expectedRevision || (current.revision === expectedRevision + 1 && row.updated_by === actorId))) {
          return { handle, revision: current.revision };
        }
        if (current.revision !== expectedRevision) throw new ScanInputConflict();

        const location = await client.query<{ ig_handle: string | null }>(
          `UPDATE locations SET ig_handle=$3 WHERE workspace_id=$1 AND id=$2 RETURNING ig_handle`,
          [workspaceId, locationId, handle],
        );
        if (location.rows[0]?.ig_handle !== handle) throw new ScanInputConflict();
        if (row.is_primary) {
          const workspace = await client.query<{ instagram_handle: string | null }>(
            `UPDATE workspaces SET instagram_handle=$2 WHERE id=$1 RETURNING instagram_handle`,
            [workspaceId, handle],
          );
          if (workspace.rows[0]?.instagram_handle !== handle) throw new ScanInputConflict();
        }
        const recorded = await client.query<{ revision: number }>(
          `INSERT INTO location_scan_inputs (location_id,workspace_id,ig_handle,updated_by)
           VALUES ($1,$2,$3,$4) ON CONFLICT (location_id) DO UPDATE
           SET ig_handle=excluded.ig_handle, updated_by=excluded.updated_by, updated_at=now(),
               revision=location_scan_inputs.revision+1
           WHERE location_scan_inputs.workspace_id=excluded.workspace_id AND location_scan_inputs.revision=$5
           RETURNING revision`,
          [locationId, workspaceId, handle, actorId, expectedRevision],
        );
        const revision = recorded.rows[0]?.revision;
        if (revision !== expectedRevision + 1) throw new ScanInputConflict();
        await insertAuditEvent({
          workspace_id: workspaceId, location_id: locationId, actor_type: "user", actor_id: actorId,
          event: "integration.updated", entity_type: "location", entity_id: locationId,
          payload: { integration: "instagram", locale, revision, cleared: handle === null },
        }, client);
        return { handle, revision };
      }, pool);
    },
  };
}
