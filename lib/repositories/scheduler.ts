import "server-only";
import type { Pool } from "pg";
import { getPool } from "../db/client";
import { CLAIMABLE_JOB_CONDITION_SQL, DEAD_LETTERED_JOB_CONDITION_SQL } from "../scan/claimable";

export interface DueSchedule {
  id: string;
  workspaceId: string | null;
  anniversaryDay: number;
  tier: string | null;
  notifyMonthlyDigest: boolean | null;
  scheduledAt: string;
  calendar: "legacy_utc" | "Asia/Hong_Kong" | "Asia/Taipei";
  locationId: string | null;
  placeId: string;
}

export interface SchedulerRepository {
  dueSchedules(nowIso: string, limit?: number): Promise<DueSchedule[]>;
  pendingOccurrences(limit: number, excludeIds?: string[]): Promise<Array<{ id: string; scheduleId: string; scheduledAt: string; workspaceId: string; locationId: string }>>;
  advanceSchedule(scheduleId: string, nextRunAtIso: string): Promise<void>;
  claimableJobIds(limit: number): Promise<string[]>;
  jobDispatchState(jobId: string): Promise<JobDispatchState | null>;
}

export interface JobDispatchState {
  status: string;
  attemptCount: number;
  claimable: boolean;
  deadLettered: boolean;
}

/**
 * Backs `app/api/cron/dispatch` (Phase 3 item P3.1). Schedules and jobs only;
 * writing the actual notification row is `lib/workspace/notify.ts`'s job, not
 * this repository's.
 */
export function schedulerRepository(client?: Pick<Pool, "query">): SchedulerRepository {
  const db = () => client ?? getPool();
  return {
    // FOR UPDATE OF s SKIP LOCKED only closes the concurrent-tick race
    // (two overlapping cron ticks double-notifying the same schedule) when
    // the caller runs this and the matching advanceSchedule() in one shared
    // transaction -- the lock is released the moment this call's own
    // transaction ends, not held across separate calls.
    async dueSchedules(nowIso, limit = 20) {
      try {
        return (
          await db().query<DueSchedule>(
            `SELECT s.id, s.workspace_id AS "workspaceId", s.anniversary_day AS "anniversaryDay",
                    s.next_run_at::text AS "scheduledAt", s.place_id AS "placeId",
                    w.tier, w.notify_monthly_digest AS "notifyMonthlyDigest",
                    COALESCE((SELECT r.calendar FROM rescan_reminders r WHERE r.schedule_id=s.id ORDER BY r.user_id LIMIT 1), 'legacy_utc') AS calendar,
                    (SELECT r.location_id FROM rescan_reminders r WHERE r.schedule_id=s.id ORDER BY r.user_id LIMIT 1) AS "locationId"
             FROM scan_schedules s
             LEFT JOIN workspaces w ON w.id = s.workspace_id
             WHERE s.cadence = 'monthly' AND s.next_run_at <= $1
               AND EXISTS (SELECT 1 FROM rescan_reminders r WHERE r.schedule_id=s.id AND r.enabled)
             ORDER BY s.next_run_at, s.id
             LIMIT $2
             FOR UPDATE OF s SKIP LOCKED`,
            [nowIso, limit],
          )
        ).rows;
      } catch {
        throw new Error("due_schedules_lookup_failed");
      }
    },
    async pendingOccurrences(limit, excludeIds = []) {
      return (await db().query<{ id: string; scheduleId: string; scheduledAt: string; workspaceId: string; locationId: string }>(
        `SELECT id, schedule_id AS "scheduleId", scheduled_at::text AS "scheduledAt",
                workspace_id AS "workspaceId", location_id AS "locationId"
         FROM reminder_occurrences WHERE outcome='failed' AND NOT (id=ANY($2::uuid[]))
         ORDER BY created_at, id LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit, excludeIds])).rows;
    },
    async advanceSchedule(scheduleId, nextRunAtIso) {
      try {
        await db().query("UPDATE scan_schedules SET next_run_at=$2 WHERE id=$1", [scheduleId, nextRunAtIso]);
      } catch {
        throw new Error("schedule_advance_failed");
      }
    },
    // First attempts before retries, then oldest first (id breaks ties). A
    // retry refused on the spend budget stays claimable (P3.5a), so without an
    // order the same refusals could fill every batch and starve admitted jobs.
    async claimableJobIds(limit) {
      try {
        return (
          await db().query<{ id: string }>(
            `SELECT id FROM audit_jobs WHERE ${CLAIMABLE_JOB_CONDITION_SQL} ORDER BY attempt_count, created_at, id LIMIT $1`,
            [limit],
          )
        ).rows.map((row) => row.id);
      } catch {
        throw new Error("claimable_jobs_lookup_failed");
      }
    },
    async jobDispatchState(jobId) {
      try {
        return (await db().query<JobDispatchState>(
          `SELECT status, attempt_count AS "attemptCount",
                  (${CLAIMABLE_JOB_CONDITION_SQL}) AS claimable,
                  (${DEAD_LETTERED_JOB_CONDITION_SQL}) AS "deadLettered"
           FROM audit_jobs WHERE id=$1`,
          [jobId],
        )).rows[0] ?? null;
      } catch {
        throw new Error("job_dispatch_state_failed");
      }
    },
  };
}
