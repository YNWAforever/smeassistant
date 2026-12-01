import type { MailOutboxRow, ActionRunRow, RunHealth } from "./run-health";
import { MAIL_WEDGED_AFTER_MS, summariseRunHealth } from "./run-health";

/**
 * Postgres turns timestamps into strings unless a parser is installed. The CLI
 * passes `pg`'s own parser; this keeps the conversion in one place so the pure
 * summary can stay date-typed.
 */
export function parseOutboxRow(row: { state: string; attempts: number; kind: string; updated_at: string; last_error: string | null }): MailOutboxRow {
  return {
    state: row.state,
    attempts: Number(row.attempts),
    kind: row.kind,
    updatedAt: new Date(row.updated_at),
    lastError: row.last_error,
  };
}

export function parseRunRow(row: { state: string; started_at: string | null; created_at: string }): ActionRunRow {
  return {
    state: row.state,
    startedAt: row.started_at ? new Date(row.started_at) : null,
    createdAt: new Date(row.created_at),
  };
}

/** Nothing in these queries writes; the caller runs them inside a read-only snapshot. */
export const OUTBOX_QUERY = `
  select state, attempts, kind, updated_at, last_error
  from public.mail_outbox
  where state in ('dead', 'retry') or (state in ('queued', 'sending') and updated_at < now() - $1::interval)
  order by updated_at asc
  limit 500`;

export const RUNS_QUERY = `
  select state, started_at, created_at
  from public."action_runs"
  where state in ('queued', 'running') and created_at < now() - $1::interval
  order by created_at asc
  limit 500`;

export const MAIL_WEDGED_INTERVAL = `${Math.round(MAIL_WEDGED_AFTER_MS / 60_000)} minutes`;

export { summariseRunHealth, MAIL_WEDGED_AFTER_MS };
export type { MailOutboxRow, ActionRunRow, RunHealth };
