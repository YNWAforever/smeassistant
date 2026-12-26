import 'server-only';
import type { Pool } from 'pg';
import { getPool } from '../db/client';
import { completionId } from '../workspace/completion-id';
import { branchDiff, INSTAGRAM_PAIR_SQL, type BranchDiff } from './location-scan-input';
import type { ScanSnapshotRow, ScanDiffRow, SnapshotJobRow, SnapshotRecord } from '../workspace/snapshots';
export type SnapshotInsert = Omit<ScanSnapshotRow, 'id' | 'created_at'>;
export interface SnapshotRepository {
 /** Rejects a workspace-linked job whose non-null location belongs elsewhere. */
 job(id: string): Promise<SnapshotJobRow | null>;
 findings(jobId: string): Promise<Array<{ finding_key: string; evidence: Record<string, unknown> | null }>>;
 aeo(jobId: string): Promise<Array<{ surface: string; cited: boolean; rank: number | null }>>;
 forJob(jobId: string): Promise<ScanSnapshotRow | null>;
 byId(id: string): Promise<ScanSnapshotRow | null>;
 diff(jobId: string): Promise<ScanDiffRow | null>;
 save(row: SnapshotInsert): Promise<ScanSnapshotRow>;
 ensureAudit(snapshot: SnapshotRecord): Promise<void>;
}
export interface SnapshotComparisonContext {
 status: string;
 placeId: string | null;
 baseJobId: string | null;
 baseSnapshotId: string | null;
 linkedBaseJobId: string | null;
 pendingBase?: boolean;
}
const SNAPSHOT_COLUMNS = 'id,job_id,workspace_id,location_id,market,observed_at::text,scoring_version,overall_score,coverage,module_states,metrics,website_checks,comparable_to,diff_id,created_at::text';
const JOB_COLUMNS = 'id,workspace_id,location_id,place_id,region,status,completed_at::text,created_at::text,scoring_version,overall_score,score_coverage,module_results,module_scores,raw_data,input_snapshot,website_url';
const DIFF_COLUMNS = 'd.id,d.base_job_id,d.head_job_id,d.comparable,d.incomparable_reason,d.composite_withheld_reason,d.intersection_modules,d.composite_base,d.composite_head,d.composite_delta,d.resolved_findings,d.regressed_findings,d.decayed_findings,d.lost_coverage,d.gained_coverage,d.created_at::text';
/** Pass the completion transaction client here; never opens a second connection when supplied. */
export function snapshotRepository(client?: Pick<Pool, 'query'>): SnapshotRepository {
 const db = () => client ?? getPool();
 return {
  async job(id) {
   const row = (await db().query<SnapshotJobRow & { location_owned: boolean }>(`SELECT ${JOB_COLUMNS},
    (workspace_id IS NULL OR location_id IS NULL OR EXISTS(SELECT 1 FROM locations l WHERE l.id=audit_jobs.location_id AND l.workspace_id=audit_jobs.workspace_id)) AS location_owned
    FROM audit_jobs WHERE id=$1`, [id])).rows[0];
   if (!row) return null;
   if (!row.location_owned) throw new Error('snapshot_scope_mismatch');
   return row;
  },
  async findings(jobId) { return (await db().query('SELECT finding_key,evidence FROM audit_findings WHERE job_id=$1', [jobId])).rows; },
  async aeo(jobId) { return (await db().query('SELECT surface,cited,rank FROM aeo_surface_snapshots WHERE job_id=$1', [jobId])).rows; },
  async forJob(jobId) { return (await db().query<ScanSnapshotRow>(`SELECT ${SNAPSHOT_COLUMNS} FROM scan_snapshots WHERE job_id=$1`, [jobId])).rows[0] ?? null; },
  async byId(id) { return (await db().query<ScanSnapshotRow>(`SELECT ${SNAPSHOT_COLUMNS} FROM scan_snapshots WHERE id=$1`, [id])).rows[0] ?? null; },
  async diff(jobId) {
   return branchDiff((await db().query<BranchDiff>(`SELECT ${DIFF_COLUMNS}, ${INSTAGRAM_PAIR_SQL} FROM scan_diffs d
    JOIN audit_jobs h ON h.id=d.head_job_id AND h.status IN ('done','partial')
    LEFT JOIN locations l ON l.id=h.location_id AND l.workspace_id=h.workspace_id
    JOIN audit_jobs b ON b.id=d.base_job_id AND b.workspace_id=h.workspace_id
      AND b.location_id IS NOT DISTINCT FROM h.location_id AND b.status IN ('done','partial')
    WHERE d.head_job_id=$1 AND h.workspace_id IS NOT NULL
      AND (h.location_id IS NULL OR l.id IS NOT NULL)
      AND (h.place_id IS NULL OR btrim(b.place_id)=btrim(h.place_id))
    ORDER BY d.created_at DESC,d.id DESC LIMIT 1`, [jobId])).rows[0]);
  },
  async save(row) {
   const result = await db().query<ScanSnapshotRow>(`INSERT INTO scan_snapshots(job_id,workspace_id,location_id,market,observed_at,scoring_version,overall_score,coverage,module_states,metrics,website_checks,comparable_to,diff_id)
    SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
    WHERE EXISTS(SELECT 1 FROM audit_jobs WHERE id=$1 AND workspace_id=$2 AND location_id IS NOT DISTINCT FROM $3::uuid)
    AND ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM locations WHERE id=$3 AND workspace_id=$2))
    AND ($12::uuid IS NULL OR EXISTS(SELECT 1 FROM scan_snapshots b
      JOIN scan_diffs d ON d.id=$13 AND d.base_job_id=b.job_id AND d.head_job_id=$1 AND d.comparable
      JOIN audit_jobs h ON h.id=d.head_job_id AND h.workspace_id=$2 AND h.location_id IS NOT DISTINCT FROM $3::uuid
        AND h.status IN ('done','partial')
      JOIN audit_jobs j ON j.id=b.job_id AND j.workspace_id=$2 AND j.location_id IS NOT DISTINCT FROM $3::uuid
        AND j.status IN ('done','partial')
        AND (h.place_id IS NULL OR (j.created_at<h.created_at AND btrim(j.place_id)=btrim(h.place_id)))
      WHERE b.id=$12 AND b.workspace_id=$2 AND b.location_id IS NOT DISTINCT FROM $3::uuid))
    AND ($13::uuid IS NULL OR EXISTS(SELECT 1 FROM scan_diffs d
      JOIN audit_jobs h ON h.id=d.head_job_id AND h.workspace_id=$2 AND h.location_id IS NOT DISTINCT FROM $3::uuid
      JOIN audit_jobs b ON b.id=d.base_job_id AND b.workspace_id=$2 AND b.location_id IS NOT DISTINCT FROM $3::uuid
      WHERE d.id=$13 AND d.head_job_id=$1 AND h.status IN ('done','partial') AND b.status IN ('done','partial')
        AND (h.place_id IS NULL OR (b.created_at<h.created_at AND btrim(b.place_id)=btrim(h.place_id)))))
    ON CONFLICT(job_id) DO UPDATE SET comparable_to=EXCLUDED.comparable_to,diff_id=EXCLUDED.diff_id
    WHERE scan_snapshots.workspace_id=EXCLUDED.workspace_id AND scan_snapshots.location_id IS NOT DISTINCT FROM EXCLUDED.location_id
    RETURNING ${SNAPSHOT_COLUMNS}`,
   [row.job_id,row.workspace_id,row.location_id,row.market,row.observed_at,row.scoring_version,row.overall_score,row.coverage,JSON.stringify(row.module_states),JSON.stringify(row.metrics),row.website_checks == null ? null : JSON.stringify(row.website_checks),row.comparable_to,row.diff_id]);
   if (!result.rows[0]) throw new Error('snapshot_scope_mismatch');
   return result.rows[0];
  },
  async ensureAudit(snapshot) {
   await db().query(`INSERT INTO audit_events(idempotency_key,workspace_id,location_id,actor_type,actor_id,event,entity_type,entity_id,payload)
    SELECT $1,$2,$3,'scanner',NULL,'snapshot.created','scan_snapshot',$4,$5
    WHERE NOT EXISTS(SELECT 1 FROM audit_events WHERE event='snapshot.created' AND entity_id=$4 AND workspace_id=$2)
    ON CONFLICT(idempotency_key) DO NOTHING`,
   [completionId('snapshot.created',snapshot.id),snapshot.workspaceId,snapshot.locationId,snapshot.id,JSON.stringify({ locale:null,coverage:snapshot.coverage,overall_score:snapshot.overallScore,job_id:snapshot.jobId })]);
  },
 };
}

/** Verified, scoped facts for Results state classification and late comparison repair. */
export async function snapshotComparisonContext(
 client: Pick<Pool,'query'>,
 input: { workspaceId: string; locationId: string; jobId: string; baseJobId?: string | null },
): Promise<SnapshotComparisonContext | null> {
 const row=(await client.query<{status:string;place_id:string|null;base_job_id:string|null;base_snapshot_id:string|null;linked_base_job_id:string|null;pending_base:boolean}>(`SELECT h.status, nullif(btrim(h.place_id),'') AS place_id,
   candidate.id AS base_job_id, candidate_snapshot.id AS base_snapshot_id, linked_job.id AS linked_base_job_id,
   candidate.id IS NULL AND EXISTS (
    SELECT 1 FROM audit_jobs pending WHERE pending.workspace_id=h.workspace_id AND pending.location_id=h.location_id
     AND pending.place_id=h.place_id AND pending.created_at<h.created_at
     AND pending.status IN ('queued','collecting','scoring','persisting')
   ) AS pending_base
  FROM audit_jobs h
  JOIN locations l ON l.id=h.location_id AND l.workspace_id=h.workspace_id
  JOIN scan_snapshots hs ON hs.job_id=h.id AND hs.workspace_id=h.workspace_id AND hs.location_id=h.location_id
  LEFT JOIN LATERAL (
   SELECT c.id FROM audit_jobs c
   WHERE c.workspace_id=h.workspace_id AND c.location_id=h.location_id
    AND c.status IN ('done','partial') AND c.created_at<h.created_at AND c.id<>h.id
    AND nullif(btrim(h.place_id),'') IS NOT NULL AND btrim(c.place_id)=btrim(h.place_id)
    AND ($4::uuid IS NULL OR c.id=$4::uuid)
   ORDER BY c.created_at DESC, c.id DESC LIMIT 1
  ) candidate ON true
  LEFT JOIN scan_snapshots candidate_snapshot ON candidate_snapshot.job_id=candidate.id
   AND candidate_snapshot.workspace_id=h.workspace_id AND candidate_snapshot.location_id=h.location_id
  LEFT JOIN scan_snapshots linked ON linked.id=hs.comparable_to
   AND linked.workspace_id=h.workspace_id AND linked.location_id=h.location_id
  LEFT JOIN audit_jobs linked_job ON linked_job.id=linked.job_id
   AND linked_job.workspace_id=h.workspace_id AND linked_job.location_id=h.location_id
   AND linked_job.status IN ('done','partial') AND btrim(linked_job.place_id)=btrim(h.place_id)
  WHERE h.id=$1 AND h.workspace_id=$2 AND h.location_id=$3 AND h.status IN ('done','partial')
  LIMIT 1`,[input.jobId,input.workspaceId,input.locationId,input.baseJobId ?? null])).rows[0];
 if(!row) return null;
 return {status:row.status,placeId:row.place_id,baseJobId:row.base_job_id,baseSnapshotId:row.base_snapshot_id,
  linkedBaseJobId:row.linked_base_job_id,...(row.pending_base ? {pendingBase:true} : {})};
}
