/**
 * When the weekly task email is allowed to go out, expressed in the pilot's
 * report timezone (Asia/Hong_Kong, a fixed +08:00 with no DST). Hong Kong and
 * Taiwan shops share that offset, so one schedule serves both markets and the
 * ISO week label reported here is the same label the send-time payload carries
 * and the pilot report reads.
 *
 * Pure: no clock, no env, no database. The caller supplies "now".
 */

const OFFSET_MS = 8 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Monday 09:00 in the report timezone: the one moment a week's batch is enqueued. */
export const WEEKLY_SEND_WEEKDAY = 1;
export const WEEKLY_SEND_HOUR = 9;

function inReportZone(now: Date): Date {
  return new Date(now.getTime() + OFFSET_MS);
}

/**
 * ISO-8601 week label ("2026-W47") for the local calendar date. Computed on the
 * shifted instant so a UTC timestamp late on Sunday still belongs to the Hong
 * Kong week the owner is actually living in.
 */
export function weeklyWeekLabel(now: Date): string {
  const local = inReportZone(now);
  const date = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
  const weekday = date.getUTCDay() || 7;
  // ISO weeks belong to the year of their Thursday.
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((date.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/**
 * The instant this week's email stops being useful: the next Monday 00:00 in
 * the report timezone. A row that has not sent by then is finished `expired`
 * by the sender, so nobody is invited to a task in a week that has passed.
 */
export function weeklyExpiresAt(now: Date): Date {
  const local = inReportZone(now);
  const weekday = local.getUTCDay() || 7; // Monday = 1 … Sunday = 7
  const startOfLocalDay = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const startOfWeek = startOfLocalDay - (weekday - 1) * 86_400_000;
  return new Date(startOfWeek + WEEK_MS - OFFSET_MS);
}

/**
 * True only during the Monday 09:00 hour in the report timezone. The external
 * cron ticks every five minutes, so this window opens exactly once a week and a
 * retried or duplicated tick inside it is harmless: the outbox's per-owner-per-
 * week uniqueness makes the second insert a no-op.
 */
export function weeklySendDue(now: Date): boolean {
  const local = inReportZone(now);
  return (local.getUTCDay() || 7) === WEEKLY_SEND_WEEKDAY && local.getUTCHours() === WEEKLY_SEND_HOUR;
}
