import "server-only";
import type { Pool, PoolClient } from "pg";
import { tierAllows } from "@/lib/commercial/contract";
import { getPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { buildScheduleInsert, type SchedulableJob } from "@/lib/scheduler/create-schedule";
import { nextReminder, reminderDay, type ReminderCalendar } from "@/lib/scheduler/reminder-time";
import { insertAuditEvent } from "./claims";

interface Scope {
  workspaceId: string;
  locationId: string;
  userId: string;
}

interface Change {
  enabled: boolean;
  expectedRevision: number;
}

export type ReminderResult =
  | { ok: true; enabled: boolean; revision: number; nextDueAt: string | null; runnerAvailable: false }
  | { ok: false; reason: "forbidden" | "tier_required" | "no_finished_scan" | "no_place_id" |
      "snapshot_not_v2" | "location_conflict" | "revision_conflict" };

interface Schedule {
  id: string;
  anniversary_day: number;
  next_run_at: Date;
  cadence: string;
  verified: boolean;
  calendar: ReminderCalendar | null;
}

async function lockedSchedule(client: PoolClient, scope: Scope, place: string) {
  return (await client.query<Schedule>(`SELECT s.id, s.anniversary_day, s.next_run_at, s.cadence,
      s.workspace_id=$2 AND s.input_snapshot->>'placeId'=s.place_id AND s.input_snapshot->'version'='2'::jsonb
      AND EXISTS (SELECT 1 FROM audit_jobs j WHERE j.id=s.last_job_id AND j.workspace_id=$2
        AND j.location_id=$3 AND j.place_id=s.place_id AND j.status IN ('done','partial'))
      AND NOT EXISTS (SELECT 1 FROM rescan_reminders r WHERE r.schedule_id=s.id
        AND (r.workspace_id<>$2 OR r.location_id<>$3)) AS verified,
      (SELECT calendar FROM rescan_reminders r WHERE r.schedule_id=s.id ORDER BY user_id LIMIT 1) AS calendar
    FROM scan_schedules s WHERE s.place_id=$1 FOR UPDATE OF s`, [place, scope.workspaceId, scope.locationId])).rows[0];
}

function state(enabled: boolean, revision: number, schedule?: Schedule): ReminderResult {
  return { ok: true, enabled, revision, nextDueAt: enabled && schedule ? schedule.next_run_at.toISOString() : null,
    runnerAvailable: false };
}

export async function rescanReminder(scope: Scope, change?: Change, now = new Date(), pool: Pool = getPool()): Promise<ReminderResult> {
  return withTransaction(async (client): Promise<ReminderResult> => {
    const { workspaceId, locationId, userId } = scope;
    const keys = [workspaceId, locationId, userId];
    const branch = (await client.query<{ tier: string; market: string; place_id: string | null }>(
      `SELECT w.tier,w.market,l.place_id FROM workspaces w
       JOIN locations l ON l.workspace_id=w.id AND l.id=$2
       JOIN workspace_members m ON m.workspace_id=w.id AND m.user_id=$3 AND m.accepted_at IS NOT NULL
       WHERE w.id=$1 AND (m.role='owner' OR (m.role='manager' AND (m.location_scope IS NULL OR l.id=ANY(m.location_scope))))
       FOR UPDATE OF l FOR SHARE OF w,m`, keys)).rows[0];
    if (!branch) return { ok: false, reason: "forbidden" };
    if (!tierAllows(branch.tier, "rescans")) return { ok: false, reason: "tier_required" };
    const latest = (await client.query<SchedulableJob & { region: string }>(
      `SELECT id,status,place_id,created_at::text,input_snapshot,region FROM audit_jobs
       WHERE workspace_id=$1 AND location_id=$2 AND status IN ('done','partial')
       ORDER BY created_at DESC,id DESC LIMIT 1 FOR SHARE`, [workspaceId, locationId])).rows[0];
    if (!latest) return { ok: false, reason: "no_finished_scan" };
    const built = buildScheduleInsert({ job: latest, staffUserId: userId, workspaceId, nowIso: now.toISOString() });
    if (!built.ok) return { ok: false, reason: built.reason === "job_not_finished" ? "no_finished_scan" : built.reason };
    const { place_id: place, input_snapshot: input } = built.insert;
    if (!branch.place_id || !latest.place_id) return { ok: false, reason: "no_place_id" };
    if (place !== branch.place_id || place !== latest.place_id || !["hk", "tw"].includes(branch.market) ||
        latest.region !== branch.market || input.market !== branch.market.toUpperCase()) return { ok: false, reason: "location_conflict" };

    let schedule = await lockedSchedule(client, scope, place);
    if (schedule && !schedule.verified) return { ok: false, reason: "location_conflict" };
    const saved = (await client.query<{ enabled: boolean; revision: number; schedule_id: string }>(
      `SELECT enabled,revision,schedule_id FROM rescan_reminders
       WHERE workspace_id=$1 AND location_id=$2 AND user_id=$3 FOR UPDATE`, keys)).rows[0];
    if (saved && saved.schedule_id !== schedule?.id) return { ok: false, reason: "location_conflict" };
    const revision = saved?.revision ?? 0;
    const optedIn = saved?.enabled === true;
    const enabled = optedIn && schedule?.cadence === "monthly";
    if (!change || (change.enabled === optedIn && change.enabled === enabled)) return state(enabled, revision, schedule);
    if (change.expectedRevision !== revision) return { ok: false, reason: "revision_conflict" };

    const calendar = schedule ? schedule.calendar ?? "legacy_utc" : branch.market === "tw" ? "Asia/Taipei" : "Asia/Hong_Kong";
    if (!schedule) {
      const day = reminderDay(latest.created_at, calendar);
      const due = nextReminder(now.toISOString(), day, calendar);
      schedule = (await client.query<Schedule>(`INSERT INTO scan_schedules
        (workspace_id,created_by,place_id,input_snapshot,anniversary_day,last_job_id,next_run_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (place_id) DO NOTHING RETURNING id,next_run_at,anniversary_day,cadence`,
      [workspaceId, userId, place, input, day, latest.id, due])).rows[0];
      if (!schedule) return { ok: false, reason: "location_conflict" };
    }
    if (change.enabled && schedule.cadence === "paused" && schedule.next_run_at <= now) {
      schedule.next_run_at = new Date(nextReminder(now.toISOString(), schedule.anniversary_day, calendar));
    }
    const updated = await client.query(`INSERT INTO rescan_reminders
      (workspace_id,location_id,user_id,schedule_id,calendar,enabled,changed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (location_id,user_id) DO UPDATE SET enabled=EXCLUDED.enabled,revision=rescan_reminders.revision+1,
        changed_at=EXCLUDED.changed_at WHERE rescan_reminders.schedule_id=$4 AND rescan_reminders.workspace_id=$1
        AND rescan_reminders.revision=$8 RETURNING revision`,
    [...keys, schedule.id, calendar, change.enabled, now, revision]);
    if (updated.rowCount !== 1) throw new Error("reminder_write_conflict");
    await client.query(`UPDATE scan_schedules SET next_run_at=$2, cadence=CASE WHEN EXISTS (
      SELECT 1 FROM rescan_reminders WHERE schedule_id=$1 AND enabled) THEN 'monthly' ELSE 'paused' END WHERE id=$1`,
    [schedule.id, schedule.next_run_at]);
    await insertAuditEvent({
      workspace_id: workspaceId, location_id: locationId, actor_id: userId, actor_type: "user",
      event: "integration.updated", entity_type: "scan_schedule", entity_id: schedule.id,
      payload: { integration: "rescan_reminder", enabled: change.enabled, revision: revision + 1 },
    }, client);
    return state(change.enabled, revision + 1, schedule);
  }, pool);
}
