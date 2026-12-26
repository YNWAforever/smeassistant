import type { NotifyDueSchedulesResult } from "./notify-due-schedules";
import type { DispatchAttemptResult, DispatchOutcome, PersistedDispatchOutcome } from "./dispatch-process";

export const RECLAIM_TRANSPORT_OUTCOMES = ["completed", "deferred", "unknown", "configuration"] as const;
export const RECLAIM_PERSISTED_OUTCOMES = ["completed", "failed", "leased", "claimable", "exhausted", "missing", "unknown"] as const;
const RECONCILED_OUTCOMES = ["completed", "busy", "skipped", "retry", "deferred"] as const;
const SAFE_STEPS = new Set([
  "notify_due_schedules", "reclaim_abandoned_scans", "reclaim_configuration", "reclaim_dispatch", "reclaim_unknown",
  "close_exhausted_scans", "reconcile_stuck_completions", "verify_website_actions", "deliver_mail",
]);

export interface ReclaimSummary {
  transport: Record<DispatchOutcome, number>;
  persisted: Record<PersistedDispatchOutcome, number>;
}

export interface VerifiedSummary {
  locationsChecked: number;
  actionsConsidered: number;
  actionsVerified: number;
  actionsFailed: number;
  deferred?: true;
}

export interface MailSummary {
  sent: number;
  retried: number;
  held: number;
  dead: number;
  expired: number;
  paused: boolean;
  deferred: boolean;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function safeCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER);
}

export function normalizeNotifySummary(value: unknown): NotifyDueSchedulesResult {
  const source = record(value);
  return {
    due: safeCount(source.due),
    notified: safeCount(source.notified),
    skipped: safeCount(source.skipped),
    failed: safeCount(source.failed),
    duplicate: safeCount(source.duplicate),
    deferred: source.deferred === true,
  };
}

export function emptyReclaimSummary(): ReclaimSummary {
  return {
    transport: { completed: 0, deferred: 0, unknown: 0, configuration: 0 },
    persisted: { completed: 0, failed: 0, leased: 0, claimable: 0, exhausted: 0, missing: 0, unknown: 0 },
  };
}

export function recordReclaimAttempt(summary: ReclaimSummary, attempt: DispatchAttemptResult): void {
  if (RECLAIM_TRANSPORT_OUTCOMES.includes(attempt.transport)) summary.transport[attempt.transport] += 1;
  if (RECLAIM_PERSISTED_OUTCOMES.includes(attempt.persisted)) summary.persisted[attempt.persisted] += 1;
}

export function normalizeReconciled(value: unknown): Record<string, number> {
  const source = record(value);
  const result: Record<string, number> = {};
  for (const status of RECONCILED_OUTCOMES) {
    const count = safeCount(source[status]);
    if (count > 0) result[status] = count;
  }
  return result;
}

export function normalizeVerifiedSummary(value: unknown): VerifiedSummary {
  const source = record(value);
  return {
    locationsChecked: safeCount(source.locationsChecked),
    actionsConsidered: safeCount(source.actionsConsidered),
    actionsVerified: safeCount(source.actionsVerified),
    actionsFailed: safeCount(source.actionsFailed),
    ...(source.deferred === true ? { deferred: true as const } : {}),
  };
}

export function normalizeMailSummary(value: unknown): MailSummary | null {
  if (value === null || value === undefined) return null;
  const source = record(value);
  return {
    sent: safeCount(source.sent),
    retried: safeCount(source.retried),
    held: safeCount(source.held),
    dead: safeCount(source.dead),
    expired: safeCount(source.expired),
    paused: source.paused === true,
    deferred: source.deferred === true,
  };
}

export function safeSteps(steps: readonly string[]): string[] {
  return [...new Set(steps.filter(step => SAFE_STEPS.has(step)))];
}
