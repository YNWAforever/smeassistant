import "server-only";
import type { PoolClient } from "pg";
import { tierAllows } from "../commercial/contract";
import { ScanInputConflict } from "../workspace/location-instagram";
import type { ScanDiffRow } from "../workspace/snapshots";

export const INSTAGRAM_COLUMNS = `l.is_primary, l.ig_handle AS location_handle,
  CASE WHEN l.is_primary THEN w.instagram_handle END AS workspace_handle,
  i.revision, i.workspace_id=l.workspace_id AS recorded_in_scope,
  CASE WHEN i.workspace_id=l.workspace_id THEN i.ig_handle END AS recorded_handle`;

export const LOCATION_TABLES = `locations l JOIN workspaces w ON w.id=l.workspace_id
  LEFT JOIN location_scan_inputs i ON i.location_id=l.id`;

export const INSTAGRAM_PAIR_SQL = `NOT coalesce(
  nullif(lower(btrim(b.ig_handle)), '') = nullif(lower(btrim(h.ig_handle)), ''), false
) AS instagram_changed`;

export type BranchDiff = ScanDiffRow & { instagram_changed: boolean };

export function branchDiff(row: BranchDiff | undefined): ScanDiffRow | null {
  if (!row) return null;
  const { instagram_changed, ...diff } = row;
  if (!instagram_changed || !diff.comparable || !diff.intersection_modules.includes("ig")) return diff;
  const peers = diff.intersection_modules.filter(module => module !== "ig" && module !== "trust");
  const independent = (key: string) => !key.startsWith("ig.") && key !== "trust.social_proof" && key !== "trust.cross_signal";
  return {
    ...diff, comparable: peers.length > 0, intersection_modules: peers,
    incomparable_reason: peers.length ? null : "INSTAGRAM_IDENTITY_CHANGED",
    composite_withheld_reason: peers.length ? "INSTAGRAM_IDENTITY_CHANGED" : null,
    composite_base: null, composite_head: null, composite_delta: null,
    resolved_findings: diff.resolved_findings.filter(independent),
    regressed_findings: diff.regressed_findings.filter(independent),
    decayed_findings: diff.decayed_findings.filter(independent),
  };
}

export interface LocationActor {
  workspaceId: string;
  locationId: string;
  actorId: string;
}

export async function lockLocationInput(client: PoolClient, actor: LocationActor, operation: "edit" | "rescan") {
  const { workspaceId, locationId, actorId } = actor;
  const scope = await client.query<{ tier: string; role: string; in_scope: boolean }>(
    `SELECT w.tier, m.role, (m.location_scope IS NULL OR l.id=ANY(m.location_scope)) AS in_scope
     FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
     JOIN locations l ON l.workspace_id=w.id
     WHERE w.id=$1 AND l.id=$2 AND m.user_id=$3 AND m.accepted_at IS NOT NULL
     FOR ${operation === "edit" ? "UPDATE" : "SHARE"} OF w FOR SHARE OF m FOR UPDATE OF l`,
    [workspaceId, locationId, actorId],
  );
  const member = scope.rows[0];
  if (scope.rowCount !== 1 || !member) return false;
  if (member.role !== "owner" && !(operation === "rescan" && member.role === "manager" && member.in_scope)) return false;
  if (operation === "rescan" && !tierAllows(member.tier, "rescans")) return false;
  const recorded = await client.query<{ in_scope: boolean }>(
    `SELECT workspace_id=$1 AS in_scope FROM location_scan_inputs WHERE location_id=$2
     FOR ${operation === "edit" ? "UPDATE" : "SHARE"}`,
    [workspaceId, locationId],
  );
  if (recorded.rows[0] && !recorded.rows[0].in_scope) throw new ScanInputConflict();
  return true;
}
