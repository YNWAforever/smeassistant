import "server-only";
import { persistScanDiff } from "@sme-scanner/scan-engine";
import type { Pool } from "pg";
import { getPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { buildTrendDiffDeps } from "@/lib/scan/execution-store";
import { measurementRepository } from "@/lib/repositories/measurements";
import { snapshotComparisonContext, snapshotRepository } from "@/lib/repositories/snapshots";
import { recordMeasurements } from "./measurements";
import { buildSnapshot, type ScanDiffRow, type ComparisonState } from "./snapshots";

export type RepairDatabase = Pick<Pool, "query" | "connect">;
export interface RepairComparisonScope {
  workspaceId: string;
  locationId: string;
  actorId?: string;
}
export interface RepairComparisonOptions {
  db?: RepairDatabase;
  scope: RepairComparisonScope;
}
export interface RepairComparisonOutcome {
  repaired: boolean;
  state: ComparisonState;
  snapshotId: string | null;
}
export interface RepairCursor {
  createdAt: string;
  jobId: string;
}
export interface RepairBatchOptions {
  limit?: number;
  cursor?: RepairCursor | null;
  scope?: { workspaceId: string; allowedLocationIds?: readonly string[] | null };
}
export interface RepairBatchOutcome {
  results: Array<{ jobId: string; outcome: RepairComparisonOutcome }>;
  nextCursor: RepairCursor | null;
  hasMore: boolean;
}

const unchanged = (state: ComparisonState, snapshotId: string | null = null): RepairComparisonOutcome => ({
  repaired: false, state, snapshotId,
});

function incompatible(diff: ScanDiffRow): ComparisonState {
  return { kind: "incompatible", reason: diff.incomparable_reason ?? diff.composite_withheld_reason ?? null };
}

/**
 * Repairs only a missing comparison, snapshot link and eligible measurement from
 * stored evidence. It never runs the completion hook, collectors or mail.
 */
export async function repairMissingComparison(
  jobId: string,
  options: RepairComparisonOptions,
): Promise<RepairComparisonOutcome> {
  const db = options.db ?? getPool();
  const { workspaceId, locationId, actorId } = options.scope;
  return withTransaction(async (client) => {
    await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='1s'");
    if (actorId) {
      const member = await client.query(
        `SELECT 1 FROM workspace_members m
         WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.accepted_at IS NOT NULL
           AND (m.role='owner' OR (m.role='manager' AND (m.location_scope IS NULL OR $3::uuid=ANY(m.location_scope))))
         FOR SHARE OF m`,
        [workspaceId, actorId, locationId],
      );
      if (!member.rows.length) return unchanged({ kind: "failed", reason: "forbidden" });
    }
    const lock = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired", [`comparison-repair:${jobId}`],
    );
    if (!lock.rows[0]?.acquired) return unchanged({ kind: "pending_diff", reason: null });
    const job = (await client.query<{
      id: string; workspace_id: string | null; location_id: string | null; status: string; place_id: string | null;
    }>(
      `SELECT j.id,j.workspace_id,j.location_id,j.status,nullif(btrim(j.place_id),'') AS place_id
       FROM audit_jobs j
       JOIN locations l ON l.id=j.location_id AND l.workspace_id=j.workspace_id
       WHERE j.id=$1 AND j.workspace_id=$2 AND j.location_id=$3
       FOR SHARE OF j,l`,
      [jobId, workspaceId, locationId],
    )).rows[0];
    if (!job?.workspace_id || !job.location_id) return unchanged({ kind: "failed", reason: "scope_mismatch" });
    if (job.status !== "done" && job.status !== "partial") return unchanged({ kind: "failed", reason: "scan_not_complete" });
    if (!job.place_id) return unchanged({ kind: "no_place", reason: null });

    const repo = snapshotRepository(client);
    const existingRow = await repo.forJob(jobId);
    if (!existingRow) return unchanged({ kind: "failed", reason: "snapshot_missing" });
    if (existingRow.workspace_id !== job.workspace_id || existingRow.location_id !== job.location_id) {
      return unchanged({ kind: "failed", reason: "scope_mismatch" });
    }
    const existingDiff = await repo.diff(jobId);
    const initialContext = await snapshotComparisonContext(client, {
      workspaceId: job.workspace_id, locationId: job.location_id, jobId, baseJobId: existingDiff?.base_job_id ?? null,
    });
    if (!initialContext) return unchanged({ kind: "failed", reason: "scope_mismatch" });
    if (!initialContext.placeId) return unchanged({ kind: "no_place", reason: null });

    let diff = existingDiff;
    let diffCreated = false;
    if (diff) {
      if (!initialContext.baseJobId || initialContext.baseJobId !== diff.base_job_id) {
        return unchanged({ kind: "failed", reason: "scope_mismatch" });
      }
      if (diff.comparable && !initialContext.baseSnapshotId) {
        return unchanged({ kind: "pending_base", reason: null });
      }
    } else {
      if (!initialContext.baseJobId) {
        if (initialContext.pendingBase) return unchanged({ kind: "pending_base", reason: null });
        return unchanged({ kind: "first_scan", reason: null });
      }
      if (!initialContext.baseSnapshotId) return unchanged({ kind: "pending_base", reason: null });
      const stored = await persistScanDiff(jobId, buildTrendDiffDeps(client, jobId));
      if (!stored.stored) return unchanged({ kind: "failed", reason: "diff_not_stored" }, existingRow.id);
      diff = await repo.diff(jobId);
      if (!diff) throw new Error("comparison_diff_unavailable");
      diffCreated = true;
    }

    const context = await snapshotComparisonContext(client, {
      workspaceId: job.workspace_id, locationId: job.location_id, jobId, baseJobId: diff.base_job_id,
    });
    if (!context?.placeId || !context.baseJobId || context.baseJobId !== diff.base_job_id) {
      if (diffCreated) throw new Error("comparison_scope_changed");
      return unchanged({ kind: "failed", reason: "scope_mismatch" }, existingRow.id);
    }
    if (diff.comparable && !context.baseSnapshotId) {
      if (diffCreated) throw new Error("comparison_base_unavailable");
      return unchanged({ kind: "pending_base", reason: null }, existingRow.id);
    }

    const alreadyLinked = existingRow.diff_id === diff.id && existingRow.comparable_to ===
      (diff.comparable ? context.baseSnapshotId : null);
    const finalState: ComparisonState = diff.comparable ? { kind: "ready", reason: null } : incompatible(diff);
    if (alreadyLinked) return unchanged(finalState, existingRow.id);

    const snapshot = await buildSnapshot({ ...repo, ensureAudit: async () => {} }, jobId, { persistedOnly: true });
    if (snapshot.diffId !== diff.id || (diff.comparable && snapshot.comparableTo !== context.baseSnapshotId)) {
      throw new Error("comparison_link_unavailable");
    }
    const snapshotChanged = existingRow.diff_id !== snapshot.diffId || existingRow.comparable_to !== snapshot.comparableTo;
    let recorded = 0;
    if (diff.comparable) {
      const measurement = measurementRepository(client);
      const measured = await recordMeasurements({
        ...measurement,
        async actions(head, states) {
          return (await client.query<Awaited<ReturnType<typeof measurement.actions>>[number]>(`
            SELECT a.id,a.workspace_id,a.location_id,a.template_key,a.action_state FROM actions a
            JOIN audit_jobs j ON j.id=$1 AND j.workspace_id=a.workspace_id AND j.location_id=a.location_id
            WHERE a.workspace_id=$2 AND a.location_id=$3 AND a.action_state=ANY($4::text[])
             AND a.created_at<=j.created_at`, [head.jobId, head.workspaceId, head.locationId, states])).rows;
        },
        updateState: async () => {},
      }, { headSnapshot: snapshot, diff });
      recorded = measured.recorded;
    }
    return {
      repaired: Boolean(diffCreated || snapshotChanged || recorded > 0),
      state: diff.comparable && snapshot.comparableTo ? finalState : diff.comparable ? { kind: "pending_base", reason: null } : finalState,
      snapshotId: snapshot.id,
    };
  }, db);
}

/**
 * Bounded, self-draining repair discovery for an authorized worker. The returned
 * cursor can be carried across ticks; persisted missing comparisons are the
 * durable pending state, independent of the completion ledger.
 */
export async function repairPendingComparisons(
  db: RepairDatabase,
  options: RepairBatchOptions = {},
): Promise<RepairBatchOutcome> {
  const limit = Math.min(Math.max(Number.isInteger(options.limit) ? options.limit! : 5, 1), 20);
  const cursor = options.cursor ?? null;
  const scope = options.scope;
  const rows = (await db.query<{
    id: string; workspace_id: string; location_id: string; created_at: string;
  }>(
    `SELECT j.id,j.workspace_id,j.location_id,j.created_at::text AS created_at
     FROM audit_jobs j
     JOIN locations l ON l.id=j.location_id AND l.workspace_id=j.workspace_id
     JOIN scan_snapshots hs ON hs.job_id=j.id AND hs.workspace_id=j.workspace_id AND hs.location_id=j.location_id
     WHERE j.workspace_id IS NOT NULL AND j.status IN ('done','partial')
       AND nullif(btrim(j.place_id),'') IS NOT NULL
       AND ($1::uuid IS NULL OR j.workspace_id=$1::uuid)
       AND ($2::uuid[] IS NULL OR j.location_id=ANY($2::uuid[]))
       AND ($3::timestamptz IS NULL OR (j.created_at,j.id)<($3::timestamptz,$4::uuid))
       AND (
         (hs.diff_id IS NULL AND EXISTS (
           SELECT 1 FROM audit_jobs c
           JOIN scan_snapshots bs ON bs.job_id=c.id AND bs.workspace_id=j.workspace_id AND bs.location_id=j.location_id
           WHERE c.workspace_id=j.workspace_id AND c.location_id=j.location_id AND c.id<>j.id
             AND c.status IN ('done','partial') AND c.created_at<j.created_at
             AND btrim(c.place_id)=btrim(j.place_id)
         ))
         OR (hs.diff_id IS NOT NULL AND hs.comparable_to IS NULL AND EXISTS (
           SELECT 1 FROM scan_diffs d
           JOIN audit_jobs c ON c.id=d.base_job_id AND c.workspace_id=j.workspace_id AND c.location_id=j.location_id
           JOIN scan_snapshots bs ON bs.job_id=c.id AND bs.workspace_id=j.workspace_id AND bs.location_id=j.location_id
           WHERE d.id=hs.diff_id AND d.head_job_id=j.id AND d.comparable
             AND c.status IN ('done','partial') AND c.created_at<j.created_at
             AND btrim(c.place_id)=btrim(j.place_id)
         ))
       )
     ORDER BY j.created_at DESC,j.id DESC LIMIT $5`,
    [scope?.workspaceId ?? null, scope?.allowedLocationIds ? [...scope.allowedLocationIds] : null,
      cursor?.createdAt ?? null, cursor?.jobId ?? null, limit + 1],
  )).rows;
  const page = rows.slice(0, limit);
  const results: RepairBatchOutcome["results"] = [];
  for (const row of page) {
    try {
      const outcome = await repairMissingComparison(row.id, {
        db, scope: { workspaceId: row.workspace_id, locationId: row.location_id },
      });
      results.push({ jobId: row.id, outcome });
    } catch {
      results.push({ jobId: row.id, outcome: unchanged({ kind: "failed", reason: "repair_failed" }) });
    }
  }
  const hasMore = rows.length > limit;
  const last = page.at(-1);
  return {
    results,
    nextCursor: hasMore && last ? { createdAt: last.created_at, jobId: last.id } : null,
    hasMore,
  };
}
