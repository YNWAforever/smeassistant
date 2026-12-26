import 'server-only';
import type { Pool } from 'pg';
import { getPool } from '../db/client';
import { completionId } from '../workspace/completion-id';
import { rowToSnapshot, type SnapshotRecord, type ScanDiffRow } from '../workspace/snapshots';
import type { MeasurableActionRow, MeasurementInsert, MeasurementFactType } from '../workspace/measurements';
import type { ApplicationRecord, ApplicationVersion } from '../workspace/applications';
import type { MeasurementRow } from '../workspace/queries-pages';
import { applicationRepository, ISO_UTC } from './applications';
import { snapshotRepository } from './snapshots';

const WINDOW_RULE = 'window.v2:';

export function projectMeasurement(row: MeasurementRow): MeasurementRow {
 if (row.metric_key.startsWith(WINDOW_RULE)) return { ...row, metric_key: row.metric_key.slice(WINDOW_RULE.length) };
 if (row.attribution_basis === 'owner_asserted') return { ...row, attribution_basis: 'legacy_owner_asserted' };
 if (row.attribution_basis === 'verified') return { ...row, attribution_basis: 'legacy_verified' };
 return row;
}

const SAME_ENTITY = `JOIN locations loc ON loc.id=h.location_id AND loc.workspace_id=h.workspace_id
 JOIN audit_jobs hj ON hj.id=h.job_id AND hj.workspace_id=h.workspace_id AND hj.location_id=h.location_id
  AND hj.region=h.market AND hj.scoring_version=h.scoring_version AND hj.status IN ('done','partial')
 JOIN audit_jobs bj ON bj.id=b.job_id AND bj.workspace_id=h.workspace_id AND bj.location_id=h.location_id
  AND bj.region=b.market AND bj.scoring_version=b.scoring_version AND bj.status IN ('done','partial')
  AND b.market=h.market AND b.scoring_version=h.scoring_version AND b.job_id<>h.job_id
  AND bj.place_id=hj.place_id AND nullif(btrim(hj.place_id),'') IS NOT NULL
  AND (loc.place_id IS NULL OR loc.place_id=hj.place_id)`;

export interface MeasurementRepository {
 base(head: SnapshotRecord, diff: ScanDiffRow): Promise<SnapshotRecord | null>;
 headJob(head: SnapshotRecord): Promise<{created_at:string | null} | null>;
 actions(head: SnapshotRecord, states: string[]): Promise<MeasurableActionRow[]>;
 existing(head: SnapshotRecord, ids: string[]): Promise<Array<{action_id:string;fact_type:MeasurementFactType}>>;
 exports(head: SnapshotRecord, ids: string[]): Promise<ApplicationVersion[]>;
 /** Live (non-retracted) application evidence; `strongestBasis` applies the timing gate. */
 applications(head: SnapshotRecord, ids: string[]): Promise<ApplicationRecord[]>;
 insert(rows: MeasurementInsert[], head: SnapshotRecord): Promise<number>;
 latest(head: SnapshotRecord): Promise<{id:string} | null>;
 updateState(head: SnapshotRecord, ids: string[], state: 'measured' | 'insufficient_coverage', now: string): Promise<void>;
}
export function measurementRepository(client?: Pick<Pool,'query'>): MeasurementRepository {
 const db=()=>client ?? getPool();
 return {
  async base(head,diff) {
   const valid=await db().query(`SELECT b.id FROM scan_snapshots h
    JOIN scan_diffs d ON d.id=h.diff_id AND d.head_job_id=h.job_id AND d.comparable
    JOIN scan_snapshots b ON b.id=h.comparable_to AND b.job_id=d.base_job_id
    ${SAME_ENTITY}
    WHERE h.id=$1 AND b.id=$2 AND h.workspace_id=$3 AND b.workspace_id=$3
    AND h.location_id IS NOT DISTINCT FROM $4::uuid AND b.location_id IS NOT DISTINCT FROM $4::uuid
    AND h.job_id=$5 AND d.id=$6 AND d.base_job_id=$7 AND d.head_job_id=$5`,
   [head.id,head.comparableTo,head.workspaceId,head.locationId,head.jobId,diff.id,diff.base_job_id]);
   if(!valid.rows[0]) return null;
   const row=await snapshotRepository(db()).byId(valid.rows[0].id); return row ? rowToSnapshot(row) : null;
  },
  async headJob(head) { return (await db().query<{created_at:string | null}>(`SELECT ${ISO_UTC('created_at')} AS created_at FROM audit_jobs WHERE id=$1 AND workspace_id=$2 AND location_id=$3`,[head.jobId,head.workspaceId,head.locationId])).rows[0] ?? null; },
  // action_state comes back so recordMeasurements can tell an action the owner
  // actually worked on from one that merely had a metric on both scans.
  async actions(head,states) { return (await db().query<MeasurableActionRow>('SELECT id,workspace_id,template_key,location_id,action_state FROM actions WHERE workspace_id=$1 AND location_id=$2 AND action_state=ANY($3::text[])',[head.workspaceId,head.locationId,states])).rows; },
  async existing(head,ids) { return (await db().query<{action_id:string;fact_type:MeasurementFactType}>(`SELECT m.action_id,m.fact_type FROM action_measurements m JOIN actions a ON a.id=m.action_id AND a.workspace_id=m.workspace_id
    WHERE m.workspace_id=$1 AND m.after_snapshot_id=$2 AND m.action_id=ANY($3::uuid[]) AND a.location_id=$4`,[head.workspaceId,head.id,ids,head.locationId])).rows; },
  // first_published_at is a 0014 column. Measurement runs with the publish flag
  // off too, so this query needs 0014 applied -- which neon:readiness already
  // requires (the journal must match every migration).
  async exports(head,ids) {
   return (await db().query<ApplicationVersion>(`SELECT v.id, v.workspace_id, a.location_id, v.action_id, v.approval_state,
      ${ISO_UTC('v.approved_at')} AS approved_at, ${ISO_UTC('v.first_exported_at')} AS first_exported_at,
      ${ISO_UTC('v.first_published_at')} AS first_published_at, ${ISO_UTC('d.verified_at')} AS verified_at
    FROM output_versions v JOIN actions a ON a.id=v.action_id AND a.workspace_id=v.workspace_id
    LEFT JOIN deliveries d ON d.version_id=v.id AND d.workspace_id=v.workspace_id
      AND d.mode='publish' AND d.state='published' AND d.verified_at IS NOT NULL
      AND ((d.channel='google_business' AND a.template_key='review-response')
        OR (d.channel='instagram' AND a.template_key IN ('social-post','offer-instagram-post')))
    WHERE v.workspace_id=$1 AND v.action_id=ANY($2::uuid[]) AND a.location_id IS NOT DISTINCT FROM $3::uuid
      AND (v.first_exported_at IS NOT NULL OR v.first_published_at IS NOT NULL OR EXISTS (
        SELECT 1 FROM action_applications p WHERE p.workspace_id=v.workspace_id AND p.action_id=v.action_id
          AND p.output_version_id=v.id AND p.retracted_at IS NULL
      ))`,[head.workspaceId,ids,head.locationId])).rows;
  },
  // The assertion is safe by construction: recordMeasurements returns early on
  // `!head.workspaceId` before any port is called, so this never runs with a
  // null workspace. Scoping is still enforced inside forActions, which joins
  // actions on the same workspace_id rather than trusting the id list.
  async applications(head,ids) { return applicationRepository(db()).forActions(head.workspaceId!, ids); },
  async insert(rows,head) {
   let count=0;
   for(const row of rows) {
    const result=await db().query(`INSERT INTO action_measurements(id,workspace_id,action_id,before_snapshot_id,after_snapshot_id,metric_key,before_value,after_value,delta,fact_type,window_days,attribution_basis)
      -- $14 is appended rather than renumbered on purpose: $12/$13 are the head
      -- job and location bound inside the WHERE EXISTS scope guard below, and
      -- renumbering them would break cross-tenant scoping silently.
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$14
      WHERE EXISTS(SELECT 1 FROM actions a JOIN scan_snapshots h ON h.id=$5 AND h.workspace_id=a.workspace_id
       JOIN scan_snapshots b ON b.id=$4 AND b.workspace_id=h.workspace_id AND b.location_id IS NOT DISTINCT FROM h.location_id
       JOIN scan_diffs d ON d.id=h.diff_id AND d.head_job_id=h.job_id AND d.base_job_id=b.job_id AND d.comparable
       ${SAME_ENTITY}
       WHERE a.id=$3 AND a.workspace_id=$2 AND h.comparable_to=b.id AND h.job_id=$12 AND h.location_id=$13 AND a.location_id=h.location_id)
      ON CONFLICT(id) DO NOTHING RETURNING id`,[completionId('measurement',row.action_id,head.id),row.workspace_id,row.action_id,row.before_snapshot_id,row.after_snapshot_id,WINDOW_RULE + row.metric_key,row.before_value,row.after_value,row.delta,row.fact_type,row.window_days,head.jobId,head.locationId,row.attribution_basis]);
    count+=result.rows.length;
   }
   return count;
  },
  async latest(head) { return (await db().query<{id:string}>('SELECT id FROM scan_snapshots WHERE workspace_id=$1 AND location_id IS NOT DISTINCT FROM $2::uuid ORDER BY observed_at DESC,created_at DESC,id DESC LIMIT 1',[head.workspaceId,head.locationId])).rows[0] ?? null; },
  async updateState(head,ids,state,now) {
   await db().query(`UPDATE actions a SET measurement_state=$4,updated_at=$5
    WHERE a.workspace_id=$1 AND a.id=ANY($3::uuid[]) AND a.location_id=$2
    AND EXISTS(SELECT 1 FROM scan_snapshots h WHERE h.id=$6 AND h.workspace_id=$1 AND h.location_id IS NOT DISTINCT FROM $2::uuid
     AND NOT EXISTS(SELECT 1 FROM scan_snapshots newer WHERE newer.workspace_id=h.workspace_id AND newer.location_id IS NOT DISTINCT FROM h.location_id
      AND (newer.observed_at,newer.created_at,newer.id)>(h.observed_at,h.created_at,h.id)))`,[head.workspaceId,head.locationId,ids,state,now,head.id]);
  },
 };
}
