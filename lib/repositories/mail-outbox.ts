import "server-only";
import type { Pool, PoolClient } from "pg";
import { LEASE_MINUTES, MAIL_KIND_RULES, type HoldReason, type MailKind, type RecipientFacts, type ScanMailKind } from "../mail/decide";
import { WEEKLY_ACTION_ELIGIBILITY_SQL, WEEKLY_WORKSPACE_ELIGIBILITY_SQL } from "../mail/weekly-task-sql";

type Locale = "en" | "zh-HK" | "zh-TW";

/**
 * The workspace gate for a kind, as SQL (`TRUE` when the kind has none). The
 * weekly task email is the member's own choice, so 0029 gives it no workspace
 * toggle; every scan kind still reads its `notify_*` column.
 */
function kindAllowedSql(kind: MailKind): string {
  const toggle = MAIL_KIND_RULES[kind].workspaceToggle;
  return toggle === null ? "TRUE" : `w.${toggle}`;
}

function memberColumn(kind: MailKind): string {
  return MAIL_KIND_RULES[kind].memberOptIn;
}

// PostgreSQL greatest ignores NULL, so legacy assignments take effect at enrolment.
const EFFECTIVE_PILOT_ASSIGNMENT_SQL = "greatest(e.enrolled_at, e.email_arm_assigned_at) <= statement_timestamp()";

/** An effective, active control assignment holds weekly mail across the owner's shops. */
const EXPERIMENT_HELD_SQL = `EXISTS (
  SELECT 1 FROM owner_pilot_enrollments e
  WHERE e.owner_user_id = $2 AND e.status = 'active' AND e.email_arm = 'control'
    AND ${EFFECTIVE_PILOT_ASSIGNMENT_SQL}
)`;

// Weekly pilot mail is held after an assigned owner withdraws. A new active
// assignment can restore eligibility once it takes effect.
const WEEKLY_PILOT_ALLOWED_SQL = `(
  NOT EXISTS (
    SELECT 1 FROM owner_pilot_enrollments e
     WHERE e.owner_user_id = $2 AND e.status = 'withdrawn' AND e.email_arm IN ('weekly_email', 'control')
       AND ${EFFECTIVE_PILOT_ASSIGNMENT_SQL}
  ) OR EXISTS (
    SELECT 1 FROM owner_pilot_enrollments e
     WHERE e.owner_user_id = $2 AND e.status = 'active' AND e.email_arm IN ('weekly_email', 'control')
       AND ${EFFECTIVE_PILOT_ASSIGNMENT_SQL}
  )
)`;

export interface OutboxInsert {
  id: string;
  workspace_id: string;
  user_id: string;
  /** Null for the weekly task email; the 0029 shape check forbids null for scan kinds. */
  job_id: string | null;
  kind: MailKind;
  to_address: string | null;
  locale: Locale;
  state: "queued" | "held";
  hold_reason: HoldReason | null;
  payload: Record<string, unknown>;
  /** ISO week label for weekly_task rows; null for scan mail. */
  dedupe_key?: string | null;
  /** Weekly rows expire with their week. */
  expires_at?: Date | null;
}

/** The full outbox row a claim hands to the sender. `lease_token` is non-null: claimDue always sets a fresh one. */
export interface ClaimedRow {
  id: string;
  workspace_id: string;
  user_id: string;
  job_id: string | null;
  kind: MailKind;
  to_address: string | null;
  locale: Locale;
  state: string;
  hold_reason: HoldReason | null;
  payload: Record<string, unknown>;
  dedupe_key: string | null;
  expires_at: Date | null;
  attempts: number;
  lease_token: string;
  lease_until: Date;
  next_attempt_at: Date;
  created_at: Date;
}

export type FinishOutcome =
  | { state: "sent"; providerMessageId: string; toAddress: string }
  | { state: "retry"; nextAttemptAt: Date; error: string }
  | { state: "dead"; error: string }
  | { state: "held"; reason: HoldReason }
  | { state: "expired" };

export interface MemberMailSwitchUpdate {
  rescanComplete?: boolean;
  regressionAlert?: boolean;
  /** Phase 21: the member's own weekly task email opt-in. */
  weeklyTask?: boolean;
  locale: Locale | null;
}

export interface MemberMailSwitches {
  rescanComplete: boolean;
  regressionAlert: boolean;
  weeklyTask: boolean;
  locale: Locale | null;
  /** `app_users.email` for this member's `user_id` -- the address mail is actually sent to (never `workspace_members.email`, the invite address). */
  address: string | null;
}

export interface OperatorMailCounts {
  /** All-time count of `dead` rows -- not time-scoped, matching the other operator "open" counts. */
  deadTotal: number;
  /** `queued` rows created in the last 24 hours (DB clock). */
  queued24h: number;
  /** Currently `held` rows created in the last 24 hours (DB clock), grouped by reason. */
  held24h: Record<HoldReason, number>;
}

export interface MailDeadRow {
  id: string;
  workspace_id: string;
  kind: MailKind;
  attempts: number;
  last_error: string | null;
  created_at: Date;
}

// Queued rows identify the task by its link. Read the link shape the picker
// writes so existing rows work without a payload change.
function weeklyTaskReference(path: unknown) {
  if (typeof path !== "string") return null;
  const match = /^\/owner\/([^/?#\\]+)\/actions\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})(?:\?location=([^&#]+))?$/.exec(path);
  if (!match || match[0] !== path) return null;
  const [, workspaceSlug, actionId, encodedLocation] = match;
  try {
    const locationSlug = encodedLocation === undefined ? null : decodeURIComponent(encodedLocation);
    if (locationSlug !== null && encodeURIComponent(locationSlug) !== encodedLocation) return null;
    return { workspaceSlug, actionId, locationSlug };
  } catch {
    return null;
  }
}

const EMPTY_HELD_COUNTS: Record<HoldReason, number> = {
  mail_unapproved: 0,
  kind_disabled: 0,
  opted_out: 0,
  no_address: 0,
  not_allowlisted: 0,
  not_member: 0,
  experiment_control: 0,
};

/**
 * One member's current mail facts for a kind. A send-time weekly read also
 * checks the action named by the original queued link. Changing the message
 * across retries would break the provider's idempotency check.
 */
async function readMemberFacts(client: Pool | PoolClient, userId: string, workspaceId: string, kind: MailKind, queuedWeeklyRow?: ClaimedRow): Promise<RecipientFacts> {
  const task = queuedWeeklyRow ? weeklyTaskReference(queuedWeeklyRow.payload?.taskPath) : null;
  const taskAllowed = task ? `EXISTS (
    SELECT 1 FROM actions a
      LEFT JOIN locations l ON l.id = a.location_id AND l.workspace_id = a.workspace_id
     WHERE a.id = $3 AND a.workspace_id = w.id
       AND w.slug = $4
       AND (a.location_id IS NULL OR l.id IS NOT NULL)
       AND l.slug IS NOT DISTINCT FROM $5
       AND ${WEEKLY_WORKSPACE_ELIGIBILITY_SQL}
        AND ${WEEKLY_ACTION_ELIGIBILITY_SQL}
  )` : queuedWeeklyRow ? "FALSE" : kindAllowedSql(kind);
  const weekly = kind === "weekly_task";
  const kindAllowed = weekly ? `(${taskAllowed}) AND ${WEEKLY_PILOT_ALLOWED_SQL}` : taskAllowed;
  const result = await client.query<{
    accepted: boolean;
    kind_allowed: boolean;
    opted_in: boolean;
    address: string | null;
    experiment_held: boolean;
  }>(
    `SELECT (m.accepted_at IS NOT NULL) AS accepted,
            ${kindAllowed} AS kind_allowed,
            coalesce(m.${memberColumn(kind)}, false) AS opted_in,
            u.email AS address,
            ${weekly ? EXPERIMENT_HELD_SQL : "FALSE"} AS experiment_held
     FROM workspaces w
     LEFT JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $2 AND m.accepted_at IS NOT NULL
     LEFT JOIN app_users u ON u.id = $2
     WHERE w.id = $1`,
    task ? [workspaceId, userId, task.actionId, task.workspaceSlug, task.locationSlug] : [workspaceId, userId],
  );
  const r = result.rows[0];
  if (!r) return { accepted: false, kindAllowed: false, optedIn: false, address: null };
  return {
    accepted: r.accepted,
    kindAllowed: r.kind_allowed,
    optedIn: r.opted_in,
    address: r.address,
    experimentHeld: r.experiment_held,
  };
}

/**
 * The mail outbox (docs/superpowers/specs/2026-09-27-mail-outbox-design.md
 * §§4,7): enqueue-time recipient facts, the leased skip-locked claim the
 * delivery tick uses, and the per-member switches the settings routes read
 * and write. `client` is required rather than defaulted to `getPool()`
 * (unlike most lib/repositories factories) because `recipients`/`insert` are
 * meant to run on the same PoolClient as the completion transaction that
 * writes the in-app notification, while the delivery tick and API routes
 * pass the plain Pool.
 */
export function mailOutboxRepository(client: Pool | PoolClient) {
  return {
    /**
     * Every accepted member with a linked user, for one workspace and mail
     * kind. `facts.accepted` is always true here -- a row already filtered to
     * `accepted_at IS NOT NULL` -- because this is the enqueue-time read;
     * `not_member` only becomes reachable through `sendFacts`, which re-reads
     * membership at send time.
     */
    async recipients(
      workspaceId: string,
      kind: ScanMailKind,
    ): Promise<Array<{ userId: string; facts: RecipientFacts; locale: Locale | null }>> {
      const notifySql = kindAllowedSql(kind);
      const memberCol = memberColumn(kind);
      const result = await client.query<{
        user_id: string;
        kind_allowed: boolean;
        opted_in: boolean;
        address: string | null;
        locale: Locale | null;
      }>(
        `SELECT m.user_id, ${notifySql} AS kind_allowed, m.${memberCol} AS opted_in, u.email AS address, m.mail_locale AS locale
         FROM workspace_members m
         JOIN workspaces w ON w.id = m.workspace_id
         JOIN app_users u ON u.id = m.user_id
         WHERE m.workspace_id = $1 AND m.accepted_at IS NOT NULL AND m.user_id IS NOT NULL`,
        [workspaceId],
      );
      return result.rows.map((row) => ({
        userId: row.user_id,
        facts: { accepted: true, kindAllowed: row.kind_allowed, optedIn: row.opted_in, address: row.address },
        locale: row.locale,
      }));
    },

    /**
     * `on conflict do nothing` (no target): the deterministic id (completionId
     * in the enqueue caller) means a re-run completion, or a duplicate delivery
     * of the same enqueue call, inserts nothing extra and never resurrects or
     * resets a row that has since moved on (Review Focus 3). Phase 21 adds a
     * second uniqueness rule -- one weekly email per owner per week -- and the
     * untargeted form covers both without the caller having to know which one
     * fired.
     */
    async insert(rows: OutboxInsert[]): Promise<number> {
      if (!rows.length) return 0;
      const result = await client.query<{ id: string }>(
        `INSERT INTO mail_outbox(id,workspace_id,user_id,job_id,kind,to_address,locale,state,hold_reason,payload,dedupe_key,expires_at)
         SELECT x.id,x.workspace_id,x.user_id,x.job_id,x.kind,x.to_address,x.locale,x.state,x.hold_reason,x.payload,x.dedupe_key,x.expires_at
         FROM jsonb_to_recordset($1::jsonb) AS x(
           id uuid, workspace_id uuid, user_id uuid, job_id uuid, kind text,
           to_address text, locale text, state text, hold_reason text, payload jsonb,
           dedupe_key text, expires_at timestamptz)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [JSON.stringify(rows)],
      );
      return result.rows.length;
    },

    /**
     * One statement claims up to `limit` due rows -- queued/retry ready to
     * run, or a `sending` row whose lease expired (a crashed send, reclaimed
     * with a fresh token; Review Focus 4) -- locking them `FOR UPDATE SKIP
     * LOCKED` so concurrent tick invocations partition the due set instead of
     * racing for the same rows.
     */
    async claimDue(now: Date, limit: number): Promise<ClaimedRow[]> {
      const result = await client.query<ClaimedRow>(
        `WITH due AS (
           SELECT id FROM mail_outbox
           WHERE (state IN ('queued','retry') AND next_attempt_at <= $1)
              OR (state = 'sending' AND lease_until < $1)
           ORDER BY next_attempt_at
           LIMIT $2
           FOR UPDATE SKIP LOCKED
         )
         UPDATE mail_outbox m
         SET state = 'sending',
             lease_token = gen_random_uuid(),
             lease_until = $1::timestamptz + ($3 * interval '1 minute'),
             attempts = attempts + 1,
             updated_at = $1
         FROM due
         WHERE m.id = due.id
         RETURNING m.id, m.workspace_id, m.user_id, m.job_id, m.kind, m.to_address, m.locale,
                   m.state, m.hold_reason, m.payload, m.dedupe_key, m.expires_at, m.attempts,
                   m.lease_token, m.lease_until, m.next_attempt_at, m.created_at`,
        [now, limit, LEASE_MINUTES],
      );
      return result.rows;
    },

    /** A known unattempted claim stopped by the deadline is not a failed provider attempt. */
    async deferUnattempted(id: string, leaseToken: string): Promise<boolean> {
      const result = await client.query("UPDATE mail_outbox SET state='retry',attempts=GREATEST(attempts-1,0),lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2 AND state='sending' RETURNING id",[id,leaseToken]);
      return result.rows.length>0;
    },

    /**
     * Current membership/gate/switch/address (and, for the weekly kind, the
     * pilot arm) for one member, re-read just before sending. Also the
     * enqueue-time read for the weekly task email, which has no scan job to
     * hang the decision on.
     */
    async memberFacts(userId: string, workspaceId: string, kind: MailKind): Promise<RecipientFacts> {
      return readMemberFacts(client, userId, workspaceId, kind);
    },

    /** Current membership/gate/switch/address for a claimed row, re-read just before sending. */
    async sendFacts(row: ClaimedRow): Promise<RecipientFacts> {
      return readMemberFacts(client, row.user_id, row.workspace_id, row.kind, row.kind === "weekly_task" ? row : undefined);
    },

    /**
     * Finishes a claimed row, guarded by `id + lease_token + state='sending'`:
     * a send whose lease was reclaimed after expiry (Review Focus 4) holds a
     * stale token, so this changes nothing and returns false -- the new
     * holder's row (and its own eventual `finish`) is untouched.
     */
    async finish(id: string, leaseToken: string, outcome: FinishOutcome): Promise<boolean> {
      const guard = "WHERE id = $1 AND lease_token = $2 AND state = 'sending'";
      const clearLease = "lease_token = NULL, lease_until = NULL, updated_at = now()";
      let result;
      switch (outcome.state) {
        case "sent":
          result = await client.query(
            `UPDATE mail_outbox SET ${clearLease}, state='sent', provider_message_id=$3, to_address=$4, sent_at=now() ${guard} RETURNING id`,
            [id, leaseToken, outcome.providerMessageId, outcome.toAddress],
          );
          break;
        case "retry":
          result = await client.query(
            `UPDATE mail_outbox SET ${clearLease}, state='retry', next_attempt_at=$3, last_error=$4 ${guard} RETURNING id`,
            [id, leaseToken, outcome.nextAttemptAt, outcome.error],
          );
          break;
        case "dead":
          result = await client.query(`UPDATE mail_outbox SET ${clearLease}, state='dead', last_error=$3 ${guard} RETURNING id`, [
            id,
            leaseToken,
            outcome.error,
          ]);
          break;
        case "held":
          result = await client.query(`UPDATE mail_outbox SET ${clearLease}, state='held', hold_reason=$3, to_address=NULL ${guard} RETURNING id`, [
            id,
            leaseToken,
            outcome.reason,
          ]);
          break;
        case "expired":
          result = await client.query(`UPDATE mail_outbox SET ${clearLease}, state='expired' ${guard} RETURNING id`, [id, leaseToken]);
          break;
      }
      return result.rows.length > 0;
    },

    /**
     * Flips the member's switch off (only for an accepted member -- a
     * removed/pending member changes nothing and reports `member: false`)
     * and holds that member's still-actionable rows of this kind. Written as
     * one data-modifying CTE rather than two statements wrapped in
     * BEGIN/COMMIT: a single statement is atomic on whatever executor it
     * runs on -- a bare `Pool` (no ambient transaction), a `PoolClient`
     * checked out but never BEGINed, or a `PoolClient` already inside a
     * caller's own transaction -- with no branching on which one this is.
     *
     * `h`'s `EXISTS (SELECT 1 FROM m)` gates the hold on `m` having actually
     * matched a row: CTEs in one WITH clause all read the pre-statement
     * snapshot, so `h` cannot see `m`'s write directly, only whether `m`
     * produced a row at all. When `m` matches nothing (no accepted member),
     * `h` updates nothing either, and the final SELECT's count is 0 --
     * `member: false`, and the outbox is untouched.
     */
    async optOut(userId: string, workspaceId: string, kind: MailKind): Promise<{ member: boolean }> {
      const memberCol = memberColumn(kind);
      const result = await client.query<{ members: number }>(
        `WITH m AS (
           UPDATE workspace_members SET ${memberCol}=false
           WHERE workspace_id=$1 AND user_id=$2 AND accepted_at IS NOT NULL
           RETURNING user_id
         ), h AS (
           UPDATE mail_outbox SET state='held', hold_reason='opted_out', to_address=NULL, lease_token=NULL, lease_until=NULL, updated_at=now()
           WHERE workspace_id=$1 AND user_id=$2 AND kind=$3 AND state IN ('queued','retry')
             AND EXISTS (SELECT 1 FROM m)
           RETURNING id
         )
         SELECT (SELECT count(*)::int FROM m) AS members`,
        [workspaceId, userId, kind],
      );
      return { member: (result.rows[0]?.members ?? 0) > 0 };
    },

    /** Updates only the provided switches; `locale` is always written (null clears it back to the market default). */
    async setMemberSwitches(workspaceId: string, userId: string, updates: MemberMailSwitchUpdate): Promise<void> {
      await client.query(
        `UPDATE workspace_members
         SET mail_rescan_complete = COALESCE($3, mail_rescan_complete),
             mail_regression_alert = COALESCE($4, mail_regression_alert),
             mail_locale = $5,
             mail_weekly_task = COALESCE($6, mail_weekly_task)
         WHERE workspace_id=$1 AND user_id=$2 AND accepted_at IS NOT NULL`,
        [workspaceId, userId, updates.rescanComplete ?? null, updates.regressionAlert ?? null, updates.locale, updates.weeklyTask ?? null],
      );
    },

    /**
     * Null when the caller has no accepted membership in this workspace.
     * `address` is joined from `app_users.email` -- the same source
     * `recipients`/`sendFacts` resolve mail to -- never `workspace_members.
     * email` (the invite address, which can differ from the address the
     * member actually signs in and receives mail with).
     */
    async memberSwitches(workspaceId: string, userId: string): Promise<MemberMailSwitches | null> {
      const result = await client.query<{ mail_rescan_complete: boolean; mail_regression_alert: boolean; mail_weekly_task: boolean; mail_locale: Locale | null; address: string | null }>(
        `SELECT m.mail_rescan_complete, m.mail_regression_alert, m.mail_weekly_task, m.mail_locale, u.email AS address
         FROM workspace_members m
         LEFT JOIN app_users u ON u.id = m.user_id
         WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.accepted_at IS NOT NULL`,
        [workspaceId, userId],
      );
      const row = result.rows[0];
      if (!row) return null;
      return { rescanComplete: row.mail_rescan_complete, regressionAlert: row.mail_regression_alert, weeklyTask: row.mail_weekly_task, locale: row.mail_locale, address: row.address };
    },

    /**
     * Ops health strip (lib/repositories/failures.ts::health()): `deadTotal`
     * is every dead row, unscoped by time -- matching the other "open" counts
     * that read like a current backlog, not a rolling window. `queued24h`/
     * `held24h` are the last 24 hours, computed with Postgres's own `now()`
     * rather than a JS `Date` passed in as a parameter, so this stays aligned
     * with the rest of that function's windows regardless of any clock skew
     * between the app server and the database.
     */
    async operatorCounts(): Promise<OperatorMailCounts> {
      const counts = (
        await client.query<{ dead_total: number; queued_24h: number }>(
          `SELECT
             (SELECT count(*) FROM mail_outbox WHERE state='dead')::int AS dead_total,
             (SELECT count(*) FROM mail_outbox WHERE state='queued' AND created_at > now() - interval '24 hours')::int AS queued_24h`,
        )
      ).rows[0];
      const heldRows = (
        await client.query<{ hold_reason: HoldReason; n: number }>(
          `SELECT hold_reason, count(*)::int AS n FROM mail_outbox
           WHERE state='held' AND created_at > now() - interval '24 hours'
           GROUP BY hold_reason`,
        )
      ).rows;
      const held24h: Record<HoldReason, number> = { ...EMPTY_HELD_COUNTS };
      for (const row of heldRows) held24h[row.hold_reason] = row.n;
      return { deadTotal: counts.dead_total, queued24h: counts.queued_24h, held24h };
    },

    /** Dead rows for the operator failure list. Never selects `to_address` or `payload` -- no address ever leaves this query. */
    async deadRows(limit: number): Promise<MailDeadRow[]> {
      const result = await client.query<MailDeadRow>(
        `SELECT id, workspace_id, kind, attempts, last_error, created_at
         FROM mail_outbox WHERE state='dead' ORDER BY updated_at DESC LIMIT $1`,
        [limit],
      );
      return result.rows;
    },
  };
}

export type MailOutboxRepository = ReturnType<typeof mailOutboxRepository>;
