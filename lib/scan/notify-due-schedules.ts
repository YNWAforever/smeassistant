import "server-only";
import type { PoolClient } from "pg";
import { assertExecutionBudget, BudgetExhausted } from "@/lib/jobs/execution-budget";
import { schedulerRepository, type DueSchedule } from "@/lib/repositories/scheduler";
import { completionId } from "@/lib/workspace/completion-id";
import { localized } from "@/lib/domain";
import { reminderPeriod, type ReminderCalendar } from "@/lib/scheduler/reminder-time";
import { withTransaction } from "@/lib/db/transaction";

export interface NotifyDueSchedulesResult {
  due: number;
  notified: number;
  skipped: number;
  failed: number;
  duplicate: number;
  deferred: boolean;
}

interface DeliveryCounts {
  notified: number;
  skipped: number;
  failed: number;
  duplicate: number;
}

interface Processed {
  counts: DeliveryCounts;
  occurrenceId?: string;
}

interface PendingOccurrence {
  id: string;
  scheduleId: string;
  scheduledAt: string;
  workspaceId: string;
  locationId: string;
}

interface ScopeRow {
  tier: string;
  slug: string | null;
  cadence: string;
  location_valid: boolean;
  place_valid: boolean;
  reminders_consistent: boolean;
}

type CurrentScope =
  | { kind: "unresolved" }
  | { kind: "ineligible"; slug: string | null }
  | { kind: "eligible"; slug: string | null };

interface OccurrenceRow {
  id: string;
  outcome: string;
  workspace_id: string;
  location_id: string;
}

const PAGE = 20;
const TITLE = localized("Your monthly rescan is ready", "您嘅每月重新掃描已就緒", "您的每月重新掃描已就緒");
const BODY = localized(
  "Run it from your workspace whenever you're ready -- nothing happens automatically.",
  "喺您方便嘅時候喺工作區執行 -- 系統唔會自動進行。",
  "在您方便的時候在工作區執行 -- 系統不會自動進行。",
);

function calendarOf(value: string): ReminderCalendar {
  return value === "Asia/Taipei" || value === "Asia/Hong_Kong" ? value : "legacy_utc";
}

function zeroCounts(): DeliveryCounts {
  return { notified: 0, skipped: 0, failed: 0, duplicate: 0 };
}

function budgetExhausted(): boolean {
  try {
    assertExecutionBudget();
    return false;
  } catch (error) {
    if (error instanceof BudgetExhausted) return true;
    throw error;
  }
}

async function currentScope(client: PoolClient, ids: { scheduleId: string; workspaceId: string | null; locationId: string | null }): Promise<CurrentScope> {
  if (!ids.workspaceId || !ids.locationId) return { kind: "unresolved" };
  const facts = (await client.query<ScopeRow>(
    `SELECT w.tier, w.slug, s.cadence,
            (l.id IS NOT NULL) AS location_valid,
            COALESCE(l.place_id = s.place_id AND nullif(btrim(l.place_id), '') IS NOT NULL, false) AS place_valid,
            NOT EXISTS (
              SELECT 1 FROM rescan_reminders r
              WHERE r.schedule_id=s.id
                AND (r.workspace_id IS DISTINCT FROM s.workspace_id OR r.location_id IS DISTINCT FROM l.id)
            ) AND (SELECT count(DISTINCT r.calendar) FROM rescan_reminders r WHERE r.schedule_id=s.id) <= 1 AS reminders_consistent
     FROM scan_schedules s
     JOIN workspaces w ON w.id=s.workspace_id
     LEFT JOIN locations l ON l.id=$3::uuid AND l.workspace_id=w.id
     WHERE s.id=$1 AND s.workspace_id=$2
     FOR SHARE OF s, w`,
    [ids.scheduleId, ids.workspaceId, ids.locationId],
  )).rows[0];
  if (!facts || !facts.location_valid || !facts.place_valid || !facts.reminders_consistent) return { kind: "unresolved" };
  if (facts.tier !== "paid" || facts.cadence !== "monthly") return { kind: "ineligible", slug: facts.slug };
  return { kind: "eligible", slug: facts.slug };
}

async function pauseUnresolved(client: PoolClient, scheduleId: string, workspaceId: string | null): Promise<void> {
  await client.query(
    "UPDATE scan_schedules SET cadence='paused' WHERE id=$1 AND workspace_id IS NOT DISTINCT FROM $2::uuid AND cadence<>'paused'",
    [scheduleId, workspaceId],
  );
}

async function recipients(client: PoolClient, scheduleId: string, workspaceId: string, locationId: string): Promise<string[]> {
  return (await client.query<{ user_id: string }>(
    `SELECT DISTINCT r.user_id FROM rescan_reminders r
     JOIN scan_schedules s ON s.id=r.schedule_id AND s.workspace_id=r.workspace_id AND s.id=$1 AND s.cadence='monthly'
     JOIN locations l ON l.id=r.location_id AND l.workspace_id=r.workspace_id AND l.id=$3
     JOIN workspaces w ON w.id=r.workspace_id AND w.id=$2 AND w.tier='paid'
     JOIN workspace_members m ON m.workspace_id=r.workspace_id AND m.user_id=r.user_id AND m.accepted_at IS NOT NULL
     WHERE r.schedule_id=$1 AND r.workspace_id=$2 AND r.location_id=$3 AND r.enabled
       AND l.place_id=s.place_id AND nullif(btrim(l.place_id), '') IS NOT NULL
       AND (m.role='owner' OR (m.role='manager' AND (m.location_scope IS NULL OR $3::uuid=ANY(m.location_scope))))
     ORDER BY r.user_id`,
    [scheduleId, workspaceId, locationId],
  )).rows.map(row => row.user_id);
}

async function deliver(
  client: PoolClient,
  occurrenceId: string,
  workspaceId: string,
  href: string | null,
  userIds: string[],
): Promise<{ delivered: number; duplicate: number }> {
  let delivered = 0;
  let duplicate = 0;
  for (const userId of userIds) {
    const notificationId = completionId("reminder", occurrenceId, userId);
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO workspace_notifications(id,workspace_id,user_id,kind,title,body,href)
       VALUES ($1,$2,$3,'schedule.due',$4,$5,$6) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [notificationId, workspaceId, userId, TITLE, BODY, href],
    );
    let outcome: "delivered" | "duplicate";
    if (inserted.rowCount === 1 && inserted.rows.length === 1) {
      outcome = "delivered";
      delivered += 1;
    } else {
      const existing = (await client.query<{ workspace_id: string; user_id: string; kind: string }>(
        "SELECT workspace_id,user_id,kind FROM workspace_notifications WHERE id=$1",
        [notificationId],
      )).rows[0];
      if (!existing || existing.workspace_id !== workspaceId || existing.user_id !== userId || existing.kind !== "schedule.due") {
        throw new Error("notification_conflict");
      }
      outcome = "duplicate";
      duplicate += 1;
    }
    await client.query(
      `INSERT INTO reminder_recipient_results(occurrence_id,user_id,outcome,notification_id)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (occurrence_id,user_id) DO UPDATE SET outcome=EXCLUDED.outcome, notification_id=EXCLUDED.notification_id, updated_at=now()`,
      [occurrenceId, userId, outcome, notificationId],
    );
  }
  return { delivered, duplicate };
}

async function settle(client: PoolClient, occurrenceId: string, outcome: "delivered" | "skipped" | "failed", error: string | null): Promise<void> {
  await client.query(
    `UPDATE reminder_occurrences SET outcome=$2, last_error=$3, attempt_count=attempt_count+1,
       completed_at=CASE WHEN $2='failed' THEN NULL ELSE now() END
     WHERE id=$1 AND outcome IN ('pending','failed')`,
    [occurrenceId, outcome, error],
  );
}

async function attemptDelivery(
  client: PoolClient,
  occurrenceId: string,
  workspaceId: string,
  scope: Extract<CurrentScope, { kind: "eligible" }>,
  userIds: string[],
  savepoint: string,
): Promise<DeliveryCounts> {
  const counts = zeroCounts();
  try {
    await client.query(`SAVEPOINT ${savepoint}`);
    const result = await deliver(client, occurrenceId, workspaceId, scope.slug ? `/owner/${scope.slug}` : null, userIds);
    await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    if (result.delivered + result.duplicate === 0) {
      await settle(client, occurrenceId, "skipped", null);
      counts.skipped = 1;
    } else {
      await settle(client, occurrenceId, "delivered", null);
      counts.notified = result.delivered;
      counts.duplicate = result.duplicate;
    }
  } catch {
    await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    await settle(client, occurrenceId, "failed", "notification_failed");
    counts.failed = 1;
  }
  return counts;
}

async function processDue(client: PoolClient, schedule: DueSchedule, nowIso: string): Promise<Processed> {
  const counts = zeroCounts();
  if (!schedule.workspaceId || !schedule.locationId) {
    await pauseUnresolved(client, schedule.id, schedule.workspaceId);
    counts.skipped = 1;
    return { counts };
  }
  const scope = await currentScope(client, { scheduleId: schedule.id, workspaceId: schedule.workspaceId, locationId: schedule.locationId });
  if (scope.kind === "unresolved") {
    await pauseUnresolved(client, schedule.id, schedule.workspaceId);
    counts.skipped = 1;
    return { counts };
  }
  const occurrence = (await client.query<OccurrenceRow>(
    `INSERT INTO reminder_occurrences(schedule_id,scheduled_at,workspace_id,location_id)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (schedule_id,scheduled_at) DO UPDATE SET schedule_id=EXCLUDED.schedule_id
     RETURNING id, outcome, workspace_id, location_id`,
    [schedule.id, schedule.scheduledAt, schedule.workspaceId, schedule.locationId],
  )).rows[0];
  if (!occurrence) throw new Error("reminder_occurrence_missing");
  if (occurrence.workspace_id !== schedule.workspaceId || occurrence.location_id !== schedule.locationId) {
    await pauseUnresolved(client, schedule.id, schedule.workspaceId);
    counts.failed = 1;
    return { counts, occurrenceId: occurrence.id };
  }
  const period = reminderPeriod(schedule.scheduledAt, nowIso, schedule.anniversaryDay, calendarOf(schedule.calendar));
  await client.query(
    "UPDATE reminder_occurrences SET skipped_periods=$2 WHERE id=$1 AND outcome IN ('pending','failed')",
    [occurrence.id, period.skipped],
  );
  await client.query("UPDATE scan_schedules SET next_run_at=$2 WHERE id=$1", [schedule.id, period.next]);
  if (occurrence.outcome === "delivered") {
    counts.duplicate = 1;
    return { counts, occurrenceId: occurrence.id };
  }
  if (occurrence.outcome === "skipped") {
    counts.skipped = 1;
    return { counts, occurrenceId: occurrence.id };
  }
  if (scope.kind === "ineligible") {
    await settle(client, occurrence.id, "skipped", null);
    counts.skipped = 1;
    return { counts, occurrenceId: occurrence.id };
  }
  const userIds = await recipients(client, schedule.id, schedule.workspaceId, schedule.locationId);
  if (!userIds.length) {
    await settle(client, occurrence.id, "skipped", null);
    counts.skipped = 1;
    return { counts, occurrenceId: occurrence.id };
  }
  const delivered = await attemptDelivery(client, occurrence.id, schedule.workspaceId, scope, userIds, "reminder_delivery");
  return { counts: delivered, occurrenceId: occurrence.id };
}

async function retryFailed(client: PoolClient, occurrence: PendingOccurrence): Promise<Processed> {
  const counts = zeroCounts();
  const scope = await currentScope(client, {
    scheduleId: occurrence.scheduleId, workspaceId: occurrence.workspaceId, locationId: occurrence.locationId,
  });
  if (scope.kind === "unresolved") {
    await pauseUnresolved(client, occurrence.scheduleId, occurrence.workspaceId);
    await settle(client, occurrence.id, "skipped", "scope_unresolved");
    counts.skipped = 1;
    return { counts, occurrenceId: occurrence.id };
  }
  if (scope.kind === "ineligible") {
    await settle(client, occurrence.id, "skipped", null);
    counts.skipped = 1;
    return { counts, occurrenceId: occurrence.id };
  }
  const userIds = await recipients(client, occurrence.scheduleId, occurrence.workspaceId, occurrence.locationId);
  if (!userIds.length) {
    await settle(client, occurrence.id, "skipped", null);
    counts.skipped = 1;
    return { counts, occurrenceId: occurrence.id };
  }
  return {
    counts: await attemptDelivery(client, occurrence.id, occurrence.workspaceId, scope, userIds, "reminder_retry"),
    occurrenceId: occurrence.id,
  };
}

export async function notifyDueSchedules(nowIso: string): Promise<NotifyDueSchedulesResult> {
  const totals: NotifyDueSchedulesResult = { due: 0, notified: 0, skipped: 0, failed: 0, duplicate: 0, deferred: false };
  const attempted = new Set<string>();
  for (;;) {
    if (budgetExhausted()) {
      totals.deferred = true;
      break;
    }
    const page = await withTransaction(async client => {
      const due = await schedulerRepository(client).dueSchedules(nowIso, PAGE);
      const counts = { due: 0, ...zeroCounts(), deferred: false };
      for (const schedule of due) {
        if (budgetExhausted()) {
          counts.deferred = true;
          break;
        }
        const result = await processDue(client, schedule, nowIso);
        counts.due += 1;
        counts.notified += result.counts.notified;
        counts.skipped += result.counts.skipped;
        counts.failed += result.counts.failed;
        counts.duplicate += result.counts.duplicate;
        if (result.occurrenceId) attempted.add(result.occurrenceId);
      }
      return counts;
    });
    totals.due += page.due;
    totals.notified += page.notified;
    totals.skipped += page.skipped;
    totals.failed += page.failed;
    totals.duplicate += page.duplicate;
    if (page.deferred) {
      totals.deferred = true;
      break;
    }
    if (page.due < PAGE) break;
  }
  if (!totals.deferred) {
    for (;;) {
      if (budgetExhausted()) {
        totals.deferred = true;
        break;
      }
      const page = await withTransaction(async client => {
        const pending = await schedulerRepository(client).pendingOccurrences(PAGE, [...attempted]);
        const counts = { processed: 0, ...zeroCounts(), deferred: false };
        for (const occurrence of pending) {
          if (budgetExhausted()) {
            counts.deferred = true;
            break;
          }
          attempted.add(occurrence.id);
          const result = await retryFailed(client, occurrence);
          counts.processed += 1;
          counts.notified += result.counts.notified;
          counts.skipped += result.counts.skipped;
          counts.failed += result.counts.failed;
          counts.duplicate += result.counts.duplicate;
        }
        return counts;
      });
      totals.notified += page.notified;
      totals.skipped += page.skipped;
      totals.failed += page.failed;
      totals.duplicate += page.duplicate;
      if (page.deferred) {
        totals.deferred = true;
        break;
      }
      if (page.processed < PAGE) break;
    }
  }
  return totals;
}
