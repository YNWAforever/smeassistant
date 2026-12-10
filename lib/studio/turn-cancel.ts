import type { ExecutionBudget } from "@/lib/jobs/execution-budget";
import { STUDIO_TURN_LOCK_NAMESPACE } from "./turn-lock";

/**
 * Stop for a running Ask Kinnso turn, across serverless instances.
 *
 * The turn that holds the conversation's advisory lock also LISTENs on a
 * channel named after its own turn id, on the same private session connection
 * (`turn-session.ts`). The cancel route, on any instance, sends `pg_notify` to
 * that channel through the ordinary application pool. PostgreSQL delivers the
 * notification to the listening session, the turn aborts its provider stream
 * and settles, and its `finally` path releases the lock as usual.
 *
 * Why LISTEN/NOTIFY and not a polled cancel row:
 *  - It is instant: the turn spends most of its life awaiting the provider
 *    stream, which a poll loop could only interrupt at its next tick.
 *  - It costs no queries while nobody presses Stop, and needs no table,
 *    migration or retention job.
 *  - The listening connection is already the lock-owning, session-affine one;
 *    if it dies the turn's writes are fenced anyway, so a lost notification
 *    never leaves a half-cancelled turn writing.
 *  - The client only sends a cancel after the response headers arrive, and the
 *    route LISTENs before it returns them, so a cancel can never reach a turn
 *    that is not listening yet.
 */

/** A validated UUID only: the channel is an SQL identifier in LISTEN. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function studioTurnCancelChannel(turnId: string): string {
  const id = turnId.toLowerCase();
  if (!UUID_RE.test(id)) throw new Error("studio_turn_id_invalid");
  return `kinnso_turn_${id.replace(/-/g, "")}`;
}

/**
 * The payload names the conversation and the person who asked. The listener
 * acts only when both match its own turn, so knowing a turn id is not enough
 * to stop someone else's reply, or a reply in another workspace.
 */
export function studioTurnCancelPayload(target: { conversationId: string; actorId: string }): string {
  return JSON.stringify({ conversationId: target.conversationId.toLowerCase(), actorId: target.actorId });
}

export function matchesStudioTurnCancel(payload: string | undefined, target: { conversationId: string; actorId: string }): boolean {
  if (!payload) return false;
  try {
    const value = JSON.parse(payload) as unknown;
    if (!value || typeof value !== "object") return false;
    const record = value as Record<string, unknown>;
    return record.conversationId === target.conversationId.toLowerCase() && record.actorId === target.actorId;
  } catch {
    return false;
  }
}

/**
 * The turn's work budget, ended early by Stop. Provider calls already abort on
 * a budget signal, so this one composition stops the classifier, the answer
 * stream and a live draft alike. Cleanup keeps the original reserve, so usage
 * already incurred is still settled and recorded.
 */
export function cancellableBudget(budget: ExecutionBudget, cancel: AbortSignal): ExecutionBudget {
  const signal = AbortSignal.any([budget.signal, cancel]);
  return {
    signal,
    remainingMs: () => (cancel.aborted ? 0 : budget.remainingMs()),
    ...(budget.cleanupRemainingMs ? { cleanupRemainingMs: () => budget.cleanupRemainingMs!() } : {}),
    ...(budget.statementLimitMs !== undefined ? { statementLimitMs: budget.statementLimitMs } : {}),
  };
}

export interface StudioCancelQuery {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
}

/** How long the cancel route waits for the turn to let go of its lock. */
export const STUDIO_CANCEL_WAIT_MS = 4_000;
export const STUDIO_CANCEL_POLL_MS = 200;

/**
 * `ended`: no turn holds this conversation's lock any more (it stopped, or had
 * already finished); the thread now shows what was saved. `pending`: the
 * signal was sent but the turn is still closing; the client checks again.
 *
 * pg_locks is readable by every role. A two-key advisory lock is listed with
 * classid = key 1 and objid = key 2 (as their unsigned bit patterns) and
 * objsubid = 2.
 */
const LOCK_HELD_SQL = `SELECT EXISTS (
  SELECT 1 FROM pg_catalog.pg_locks
  WHERE locktype = 'advisory' AND granted AND objsubid = 2
    AND database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database())
    AND classid = ($1::int)::oid AND objid = (pg_catalog.hashtext($2)::int)::oid
) AS held`;

export async function requestStudioTurnCancel(
  target: { conversationId: string; actorId: string; turnId: string },
  deps: { db: StudioCancelQuery; waitMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number },
): Promise<"ended" | "pending"> {
  const channel = studioTurnCancelChannel(target.turnId);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const now = deps.now ?? (() => performance.now());
  const waitMs = deps.waitMs ?? STUDIO_CANCEL_WAIT_MS;
  const pollMs = deps.pollMs ?? STUDIO_CANCEL_POLL_MS;
  // pg_notify takes the channel as a value, never as SQL text.
  await deps.db.query("SELECT pg_catalog.pg_notify($1, $2)", [channel, studioTurnCancelPayload(target)]);
  const started = now();
  for (;;) {
    const held = (await deps.db.query(LOCK_HELD_SQL, [STUDIO_TURN_LOCK_NAMESPACE, target.conversationId])).rows[0]?.held === true;
    if (!held) return "ended";
    if (now() - started >= waitMs) return "pending";
    await sleep(pollMs);
  }
}
