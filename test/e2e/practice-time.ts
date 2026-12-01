/**
 * Session timestamps for the local practice.
 *
 * The worksheet records one handoff time in `Asia/Hong_Kong`, and the check
 * accepts exactly `YYYY-MM-DD HH:mm HKT`. Printing that same shape when the
 * browser is ready means the operator copies a value the check already
 * accepts, instead of retyping a time from a stopwatch. Hong Kong has had no
 * daylight saving since 1979, so a fixed +08:00 is correct.
 */
const HKT_OFFSET_MS = 8 * 60 * 60 * 1000;

export function formatHkt(date: Date): string {
  const local = new Date(date.getTime() + HKT_OFFSET_MS);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())} `
    + `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())} HKT`;
}

/** The `YYYY-MM-DD HH:mm` part, for a window that already names the zone once. */
export function formatHktClock(date: Date): string {
  return formatHkt(date).replace(/ HKT$/, "");
}

/** Shown when the browser is ready, so the operator copies a value the check accepts. */
export function sessionReadyLine(handoffAt: Date): string {
  return `Session ready at ${formatHkt(handoffAt)}. Record the handover time in Session header → Date and handoff time.`;
}

/** Shown at teardown; the task timings still come from the stopwatch. */
export function sessionWindowLine(handoffAt: Date, endedAt: Date): string {
  return `Session window: ${formatHktClock(handoffAt)} to ${formatHkt(endedAt)}. Record the end time and reason in Session footer → Session ended, then run pilot:local --worksheet-check on the record.`;
}
