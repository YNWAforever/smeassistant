import "server-only";
import type { Pool, PoolClient } from "pg";
import { getPool } from "../db/client";
import { LOCATION_LIVE_JOB_SQL } from "../scan/claimable";
import { currentScanConsentPolicyVersion } from "../scan/consent";
import type { buildScanJobInsert } from "../scan/start-job";
import { locationInstagram, ScanInputConflict, type CurrentInstagram, type LocationInstagramRow } from "../workspace/location-instagram";
import { INSTAGRAM_COLUMNS, LOCATION_TABLES, lockLocationInput, type LocationActor } from "./location-scan-input";
import type { RescanSourceJob } from "../workspace/rescan";
import type { ScheduleInsert } from "../scheduler/create-schedule";

export interface ScanLocationGuard extends LocationActor {
  instagram: CurrentInstagram;
}

export class LiveRescanConsentConflict extends ScanInputConflict {
  constructor(readonly jobId: string) { super(); }
}

interface LiveJob extends LocationInstagramRow {
  id: string | null;
  ig_handle: string | null;
  input_snapshot: Record<string, unknown> | null;
  parent_job_id: string | null;
  same_place: boolean;
  same_market: boolean;
  granted: boolean | null;
  policy_version: string | null;
}

function reusableJob(row: LiveJob | undefined): string | null {
  if (!row) return null;
  const current = locationInstagram(row);
  if (current.state === "conflict") throw new ScanInputConflict();
  if (!row.id) return null;
  const snapshot = row.input_snapshot;
  if (!row.parent_job_id || !row.same_place || !row.same_market ||
      snapshot?.version !== 2 || row.ig_handle !== current.handle ||
      snapshot.instagramHandle !== (current.handle ?? "") ||
      snapshot.instagramInputRevision !== current.revision || snapshot.instagramInputState !== current.state) {
    throw new ScanInputConflict();
  }
  if (row.granted !== true) throw new ScanInputConflict();
  if (row.policy_version !== currentScanConsentPolicyVersion()) {
    throw new LiveRescanConsentConflict(row.id);
  }
  return row.id;
}

export async function checkRescanAdmission(client: PoolClient, guard: ScanLocationGuard, row: ReturnType<typeof buildScanJobInsert>) {
  if (row.workspace_id !== guard.workspaceId || row.location_id !== guard.locationId ||
      row.ig_handle !== guard.instagram.handle || row.input_snapshot.instagramHandle !== (guard.instagram.handle ?? "") ||
      row.input_snapshot.instagramInputRevision !== guard.instagram.revision || row.input_snapshot.instagramInputState !== guard.instagram.state) {
    throw new ScanInputConflict();
  }
  if (!await lockLocationInput(client, guard, "rescan")) throw new ScanInputConflict();
  const repo = rescanRepository(client);
  const source = await repo.latestFinishedJob(guard.workspaceId, guard.locationId);
  if (!source || source.id !== row.parent_job_id || source.market !== row.region ||
      source.location_place_id !== row.place_id || source.place_id !== row.place_id || source.instagram.state !== guard.instagram.state ||
      source.instagram.revision !== guard.instagram.revision || source.instagram.handle !== guard.instagram.handle) {
    throw new ScanInputConflict();
  }
  return repo.inFlightJob(guard.workspaceId, guard.locationId);
}

export interface RescanRepository {
 tier(workspaceId: string): Promise<string | null>;
 latestFinishedJob(workspaceId: string, locationId: string): Promise<RescanSourceJob | null>;
 scheduleExists(placeId: string): Promise<boolean>;
 insertSchedule(row: ScheduleInsert): Promise<void>;
 /** F-13: the location's rescan still under way, if any (LOCATION_LIVE_JOB_SQL). */
 inFlightJob(workspaceId: string, locationId: string): Promise<string | null>;
}
/** Authorized rescan persistence only; dispatch remains owned by scan execution. */
export function rescanRepository(client?: Pick<Pool, "query">): RescanRepository {
 const db = () => client ?? getPool();
 return {
  async tier(workspaceId) { return (await db().query<{tier:string|null}>("SELECT tier FROM workspaces WHERE id=$1",[workspaceId])).rows[0]?.tier ?? null; },
  async latestFinishedJob(workspaceId, locationId) {
    const row = (await db().query<Omit<RescanSourceJob, "instagram"> & LocationInstagramRow>(
      `SELECT j.id,j.status,j.place_id,j.created_at::text,j.input_snapshot,j.workspace_id,j.location_id,
              w.market, l.place_id AS location_place_id, ${INSTAGRAM_COLUMNS}
       FROM ${LOCATION_TABLES} JOIN audit_jobs j ON j.location_id=l.id AND j.workspace_id=l.workspace_id
       WHERE l.workspace_id=$1 AND l.id=$2 AND j.status IN ('done','partial')
       ORDER BY j.created_at DESC,j.id DESC LIMIT 1`, [workspaceId, locationId],
    )).rows[0];
    if (!row) return null;
    const { id, status, place_id, created_at, input_snapshot, workspace_id, location_id, market, location_place_id } = row;
    return { id, status, place_id, created_at, input_snapshot, workspace_id, location_id, market, location_place_id, instagram: locationInstagram(row) };
  },
  async inFlightJob(workspaceId, locationId) {
    const result = await db().query<LiveJob>(
      `SELECT ${INSTAGRAM_COLUMNS}, j.id,j.ig_handle,j.input_snapshot,j.parent_job_id,
              j.place_id IS NOT DISTINCT FROM l.place_id AS same_place, j.region=w.market AS same_market,
              consent.granted, consent.policy_version
       FROM ${LOCATION_TABLES}
       LEFT JOIN audit_jobs j ON j.id=(${LOCATION_LIVE_JOB_SQL})
       LEFT JOIN LATERAL (
         SELECT granted,policy_version FROM consent_records
         WHERE job_id=j.id AND consent_type='public_evidence'
         ORDER BY recorded_at DESC, granted ASC, id DESC LIMIT 1
       ) consent ON true
       WHERE l.workspace_id=$1 AND l.id=$2`, [workspaceId, locationId],
    );
    return reusableJob(result.rows[0]);
  },
  async scheduleExists(placeId) { return (await db().query("SELECT id FROM scan_schedules WHERE place_id=$1 LIMIT 1",[placeId])).rows.length>0; },
  async insertSchedule(row) {
   await db().query(`INSERT INTO scan_schedules(place_id,input_snapshot,cadence,anniversary_day,last_job_id,next_run_at,created_by,workspace_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[row.place_id,JSON.stringify(row.input_snapshot),row.cadence,row.anniversary_day,row.last_job_id,row.next_run_at,row.created_by,row.workspace_id]);
  },
 };
}
