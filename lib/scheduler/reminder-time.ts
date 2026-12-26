import { anniversaryDayFrom, nextRunAfter } from "./next-run";

export type ReminderCalendar = "Asia/Hong_Kong" | "Asia/Taipei" | "legacy_utc";

function offset(calendar: ReminderCalendar) {
  return calendar === "legacy_utc" ? 0 : 8 * 60 * 60 * 1000;
}

function localTime(iso: string, calendar: ReminderCalendar) {
  return new Date(Date.parse(iso) + offset(calendar));
}

export function reminderDay(iso: string, calendar: ReminderCalendar) {
  return anniversaryDayFrom(localTime(iso, calendar).toISOString());
}

export function nextReminder(now: string, anniversaryDay: number, calendar: ReminderCalendar) {
  const nextLocal = nextRunAfter(localTime(now, calendar).toISOString(), anniversaryDay);
  return new Date(Date.parse(nextLocal) - offset(calendar)).toISOString();
}

export function reminderPeriod(scheduled: string, now: string, anniversaryDay: number, calendar: ReminderCalendar) {
  const due = localTime(scheduled, calendar);
  const next = nextReminder(now, anniversaryDay, calendar);
  const end = localTime(next, calendar);
  const months = (end.getUTCFullYear() - due.getUTCFullYear()) * 12 + end.getUTCMonth() - due.getUTCMonth();
  return { next, skipped: Math.max(0, months - 1) };
}
