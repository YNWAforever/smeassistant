import 'server-only';
import type { Pool } from 'pg';
import { getPool } from '../db/client';
import { withTransaction } from '../db/transaction';
import { lockCampaignVersion } from './campaign-access';
import type { ApplicationRecord, ApplicationSource } from '../workspace/applications';

export interface ApplicationInsert {
  workspace_id: string;
  action_id: string;
  output_version_id: string | null;
  source: ApplicationSource;
  asserted_by: string | null;
  note: string | null;
  evidence: Record<string, unknown> | null;
}

/**
 * Result of an owner-assertion insert attempt. `assertApplied`'s guard runs
 * inside the same transaction as the insert, so by the time it returns, the
 * write already did or didn't happen -- this only explains why not, it never
 * decides whether to write. Distinguishing the two zero-row causes matters
 * because they call for different responses: 'duplicate' is a double-clicked
 * button and should look exactly like the up-front idempotency path (200,
 * pointing at the row that exists); 'closed' is the only case that is
 * actually false to report as anything but a refusal.
 */
export type AssertOutcome =
  | { ok: true; id: string }
  | { ok: false; reason: 'closed' | 'duplicate' | 'version_not_applicable'; existingId?: string };

export interface ApplicationRepository {
  /** Non-retracted rows for these actions, newest first. */
  forActions(workspaceId: string, actionIds: string[]): Promise<ApplicationRecord[]>;
  /** True when the version exists, belongs to this action, and is approved. */
  approvedVersion(workspaceId: string, actionId: string, versionId: string): Promise<boolean>;
  /**
   * The verifier path: records an observation about the world. Deliberately
   * has no closed-action guard (unlike assertApplied) — an owner dismissing
   * an action does not make what a verifier observed untrue, so a closed
   * action can still receive a 'verified' row. Only 'owner_asserted' rows
   * are a workflow act gated on the action being open; see assertApplied.
   *
   * It DOES carry a uniqueness guard, in-statement like assertApplied's: two
   * overlapping cron ticks select the same eligible actions and would both
   * append a 'verified' row for the same action. Returns null for the loser.
   * This deduplicates the ROW, not the fetch -- both ticks still fetch the
   * site; the 24-hour stamp is what bounds that.
   */
  insert(row: ApplicationInsert): Promise<{ id: string } | null>;
  /**
   * Insert + complete the action in one transaction. A zero-row insert is
   * diagnosed, still inside the transaction, to tell a duplicate submit
   * (a live owner_asserted row already exists for the same
   * output_version_id, including the null/checklist case) from a genuinely
   * closed action — see AssertOutcome.
   */
  assertApplied(row: ApplicationInsert, nowIso: string): Promise<AssertOutcome>;
  /**
   * Stamps EVERY live (non-retracted) owner_asserted row for this action —
   * not just the newest — and reopens the action if its open slot is free.
   * "I did not apply this"
   * must leave no standing owner claim; leaving an older live row would let
   * strongestBasis keep returning 'owner_asserted' after the owner withdrew
   * it, which is the exact overclaiming this table exists to prevent.
   * 'verified' rows are untouched: an owner withdrawing their own claim does
   * not invalidate an independent check. Returns the count of rows stamped
   * (0 when there was nothing live to retract).
   */
  retract(workspaceId: string, actionId: string, actorId: string, nowIso: string): Promise<{ retracted: number }>;
}

const CLOSED_STATES = ['dismissed', 'cancelled', 'expired'];

/**
 * Renders a timestamptz as strict UTC ISO 8601. `to_char` of NULL is NULL, so
 * a never-retracted row still reports `retracted_at: null` rather than a
 * string, which the ApplicationRecord contract and every caller rely on.
 */
export const ISO_UTC = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * Resolves the connection the transactional methods should use. Throws
 * rather than silently falling back to the ambient pool when a query-only
 * client was injected: a silent fallback would mean an injected test/scoped
 * client is ignored and a real write lands on the ambient database, which is
 * far worse than a loud, immediate failure.
 */
function transactor(client?: Pick<Pool, 'query'> & Partial<Pick<Pool, 'connect'>>): Pick<Pool, 'connect'> {
  if (!client) return getPool();
  if (typeof client.connect !== 'function') {
    throw new Error('applicationRepository: a query-only client cannot run assertApplied/retract; inject a Pool');
  }
  return client as Pick<Pool, 'connect'>;
}

export function applicationRepository(client?: Pick<Pool, 'query'> & Partial<Pick<Pool, 'connect'>>): ApplicationRepository {
  const db = () => client ?? getPool();
  return {
    async forActions(workspaceId, actionIds) {
      if (!actionIds.length) return [];
      // Timestamps are rendered as strict UTC ISO 8601 rather than left to
      // `::text`: that rendering depends on the session's DateStyle, and only
      // the strict ISO subset is spec-guaranteed to Date.parse. strongestBasis
      // parses asserted_at to decide whether evidence precedes a scan, and a
      // misparse there does not throw -- it silently changes which evidence
      // counts, the exact failure this table exists to prevent.
      return (await db().query<ApplicationRecord>(
        `SELECT p.id, p.workspace_id, a.location_id, p.action_id, p.output_version_id, p.source,
                ${ISO_UTC('p.asserted_at')} AS asserted_at,
                ${ISO_UTC('p.retracted_at')} AS retracted_at
         FROM action_applications p JOIN actions a ON a.id = p.action_id AND a.workspace_id = p.workspace_id
         WHERE p.workspace_id = $1 AND p.action_id = ANY($2::uuid[]) AND p.retracted_at IS NULL
           AND (p.output_version_id IS NULL OR EXISTS (
             SELECT 1 FROM output_versions v
             WHERE v.id = p.output_version_id AND v.workspace_id = p.workspace_id AND v.action_id = p.action_id
           ))
         ORDER BY p.asserted_at DESC`,
        [workspaceId, actionIds],
      )).rows;
    },
    async approvedVersion(workspaceId, actionId, versionId) {
      return (await db().query(
        `SELECT 1 FROM output_versions
         WHERE id = $1 AND workspace_id = $2 AND action_id = $3 AND approval_state = 'approved'`,
        [versionId, workspaceId, actionId],
      )).rows.length > 0;
    },
    async insert(row) {
      return (await db().query<{ id: string }>(
        `INSERT INTO action_applications(workspace_id, action_id, output_version_id, source, asserted_by, note, evidence)
         SELECT $1, $2, $3, $4, $5, $6, $7
         WHERE EXISTS(SELECT 1 FROM actions WHERE id = $2 AND workspace_id = $1)
         AND ($3::uuid IS NULL OR EXISTS (
           SELECT 1 FROM output_versions WHERE id = $3 AND workspace_id = $1 AND action_id = $2 AND approval_state = 'approved'
         ))
         AND NOT EXISTS (
           SELECT 1 FROM action_applications
           WHERE workspace_id = $1 AND action_id = $2 AND source = $4
             AND retracted_at IS NULL
             AND output_version_id IS NOT DISTINCT FROM $3
         )
         RETURNING id`,
        [row.workspace_id, row.action_id, row.output_version_id, row.source, row.asserted_by, row.note, row.evidence],
      )).rows[0] ?? null;
    },
    async assertApplied(row, nowIso) {
      // withTransaction runs everything on one checked-out client (BEGIN/COMMIT/ROLLBACK
      // on the same connection), unlike issuing BEGIN on the pool directly.
      return withTransaction(async (conn) => {
        // create_output_version takes this same lock before reading/inserting
        // the head. Acquire it before any statement whose snapshot decides
        // whether the action still has work, including a concurrent new draft.
        await conn.query('SELECT id FROM actions WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [row.workspace_id, row.action_id]);
        // The route's early approval check can race another approval while
        // this transaction waits for the action lock. Revalidate the exact
        // immutable version under that lock before writing an assertion.
        const version = (await conn.query<{ campaign: boolean }>(
          `SELECT meta ? 'campaign_run_id' AS campaign FROM output_versions
           WHERE workspace_id=$1 AND action_id=$2 AND ($3::uuid IS NULL OR (id=$3 AND approval_state='approved'))
           ORDER BY version_no DESC LIMIT 1`,
          [row.workspace_id, row.action_id, row.output_version_id],
        )).rows[0];
        // A checklist assertion remains valid for ordinary tasks. A campaign
        // cannot be reported by omitting the exact approved version.
        if (row.output_version_id && !version) return { ok: false, reason: 'version_not_applicable' };
        if (version?.campaign && (!row.output_version_id || !await lockCampaignVersion(conn, {
          workspaceId: row.workspace_id, actionId: row.action_id, versionId: row.output_version_id,
        }, row.asserted_by))) return { ok: false, reason: 'version_not_applicable' };
        const inserted = await conn.query<{ id: string }>(
          `INSERT INTO action_applications(workspace_id, action_id, output_version_id, source, asserted_by, note, evidence)
           SELECT $1, $2, $3, $4, $5, $6, $7
           WHERE EXISTS(SELECT 1 FROM actions WHERE id = $2 AND workspace_id = $1 AND action_state <> ALL($8::text[]))
           AND NOT EXISTS (
             SELECT 1 FROM action_applications
             WHERE workspace_id = $1 AND action_id = $2 AND source = 'owner_asserted'
               AND retracted_at IS NULL
               AND output_version_id IS NOT DISTINCT FROM $3
           )
           RETURNING id`,
          [row.workspace_id, row.action_id, row.output_version_id, row.source, row.asserted_by, row.note, row.evidence, CLOSED_STATES],
        );
        if (inserted.rows[0]) {
          await conn.query(
            // An older copied version can be reported posted while a newer
            // draft still waits for a decision. Record the exact assertion
            // without completing that remaining work.
            `UPDATE actions SET
              action_state = CASE WHEN EXISTS (
                SELECT 1 FROM output_versions applied JOIN output_versions newer
                  ON newer.workspace_id=applied.workspace_id AND newer.action_id=applied.action_id
                WHERE applied.workspace_id=$1 AND applied.action_id=$2 AND applied.id=$4::uuid
                  AND newer.version_no>applied.version_no AND newer.approval_state IN ('draft','changes_requested')
              ) THEN 'in_progress' ELSE 'completed' END,
              completed_at = CASE WHEN EXISTS (
                SELECT 1 FROM output_versions applied JOIN output_versions newer
                  ON newer.workspace_id=applied.workspace_id AND newer.action_id=applied.action_id
                WHERE applied.workspace_id=$1 AND applied.action_id=$2 AND applied.id=$4::uuid
                  AND newer.version_no>applied.version_no AND newer.approval_state IN ('draft','changes_requested')
              ) THEN NULL ELSE $3::timestamptz END, updated_at = $3
             WHERE id = $2 AND workspace_id = $1`,
            [row.workspace_id, row.action_id, nowIso, row.output_version_id],
          );
          return { ok: true, id: inserted.rows[0].id };
        }
        // Zero rows: the insert's WHERE refused for one of two reasons that
        // look identical from the caller's side of that query. Diagnose which,
        // still inside this transaction -- there is no window to lose here,
        // the write already didn't happen; this only explains why.
        const diagnosis = await conn.query<{ duplicate_id: string | null; action_open: boolean }>(
          `SELECT
             (SELECT id FROM action_applications
               WHERE workspace_id = $1 AND action_id = $2 AND source = 'owner_asserted'
                 AND retracted_at IS NULL AND output_version_id IS NOT DISTINCT FROM $3
               ORDER BY asserted_at DESC, id DESC LIMIT 1) AS duplicate_id,
             EXISTS(SELECT 1 FROM actions
               WHERE id = $2 AND workspace_id = $1 AND action_state <> ALL($4::text[])) AS action_open`,
          [row.workspace_id, row.action_id, row.output_version_id, CLOSED_STATES],
        );
        const { duplicate_id, action_open } = diagnosis.rows[0] ?? { duplicate_id: null, action_open: false };
        if (duplicate_id) return { ok: false, reason: 'duplicate', existingId: duplicate_id };
        // action_open === true here would mean neither guard clause explains
        // the empty insert. The insert and this diagnostic are two separate
        // statements, and under READ COMMITTED each takes its own snapshot,
        // so a concurrent commit landing in the gap between them (e.g. the
        // action closing after the insert's snapshot but before this one)
        // can make this look inconsistent without anything being wrong --
        // this is a narrow non-atomic window, not a guarantee violation.
        // 'closed' is the safe default either way.
        void action_open;
        return { ok: false, reason: 'closed' };
      }, transactor(client));
    },
    async retract(workspaceId, actionId, actorId, nowIso) {
      return withTransaction(async (conn) => {
        // Serialize with promotion creation, offer first. A separate statement
        // below sees a successor that committed while this lock was waiting.
        await conn.query(
          `SELECT o.id FROM offers o JOIN actions a ON a.workspace_id=o.workspace_id AND a.offer_id=o.id
           WHERE a.workspace_id=$1 AND a.id=$2 FOR UPDATE OF o`,
          [workspaceId, actionId],
        );
        // Retraction is task-wide. Authorize every affected campaign origin
        // before withdrawing any claim, serialized with reports and reminders.
        // Approval may hold KEY SHARE on the action while it waits for the
        // offer. We change no key, so serialize other writers without blocking it.
        await conn.query('SELECT id FROM actions WHERE workspace_id=$1 AND id=$2 FOR NO KEY UPDATE', [workspaceId, actionId]);
        // Separate the origin lookup so legacy tasks have no dependency on Studio tables.
        const origins = await conn.query<{ id: string }>(
          `SELECT DISTINCT v.id FROM action_applications p JOIN actions a ON a.workspace_id=p.workspace_id AND a.id=p.action_id
           JOIN output_versions v ON v.workspace_id=a.workspace_id AND v.action_id=a.id AND v.id=p.output_version_id
           WHERE p.workspace_id=$1 AND p.action_id=$2 AND p.source='owner_asserted' AND p.retracted_at IS NULL
             AND v.meta ? 'campaign_run_id' ORDER BY v.id`,
          [workspaceId, actionId],
        );
        for (const { id } of origins.rows) {
          if (!await lockCampaignVersion(conn, { workspaceId, actionId, versionId: id }, actorId)) return { retracted: 0 };
        }
        const stamped = await conn.query(
          `UPDATE action_applications SET retracted_at = $4, retracted_by = $3
           WHERE workspace_id = $1 AND action_id = $2 AND source = 'owner_asserted' AND retracted_at IS NULL
           RETURNING id`,
          [workspaceId, actionId, actorId, nowIso],
        );
        if (!stamped.rows.length) return { retracted: 0 };
        // Keep the withdrawal even when another open action owns the slot.
        // Match the partial unique index and legacy mixed-case offer keys.
        await conn.query(
          `UPDATE actions a SET action_state = 'in_progress', completed_at = NULL, updated_at = $3
           WHERE a.id = $2 AND a.workspace_id = $1 AND NOT EXISTS (
             SELECT 1 FROM actions other WHERE other.id <> a.id
               AND other.action_state NOT IN ('completed','dismissed','cancelled','expired')
               AND (other.dedupe_key = a.dedupe_key OR
                 (a.offer_id IS NOT NULL AND other.offer_id = a.offer_id AND other.template_key = a.template_key))
           )`,
          [workspaceId, actionId, nowIso],
        );
        return { retracted: stamped.rows.length };
      }, transactor(client));
    },
  };
}
