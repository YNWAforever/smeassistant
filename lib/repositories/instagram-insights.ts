import "server-only";
import type { Pool } from "pg";

import { getPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { parseInstagramAccountRef } from "./instagram-connection";

/**
 * Storage for the Instagram insights the owner pulls on demand (Phase 20
 * P20.3, fenced by 0026). Rows are platform-reported observations: one metric
 * over one window (account scope) or one media item (media scope). A metric
 * Meta could not return is stored with `value: null` and an explicit
 * `unavailable_reason`, so readers never turn "unavailable" into zero.
 *
 * Every row carries the connection generation that produced it
 * (`connection_id` = the `oauth_connections` row). This is what keeps one
 * workspace's Results page honest across a reconnect: a pull commits its whole
 * batch in one transaction while holding a share lock on its generation row, so
 * either it lands before the reconnect or it is refused; reads require the
 *_active_ generation; cleanup deletes only revoked generations' observations
 * and therefore can be retried without touching the replacement account's
 * fresh rows.
 *
 * The table is append-only by application policy: each pull writes a new
 * observation set and `listLatest` takes the newest row per
 * (scope, media_ref, metric). Reads are always scoped by workspace_id AND the
 * active connection generation.
 */
export type InstagramInsightScope = "account" | "media";

export type InstagramInsightInsert = {
  /** The connection generation whose credential produced this observation. */
  connectionId: string;
  accountRef: string;
  scope: InstagramInsightScope;
  mediaRef: string | null;
  metric: string;
  periodStart: string | null;
  periodEnd: string | null;
  value: number | null;
  unavailableReason: string | null;
};

export type InstagramInsightRow = InstagramInsightInsert & {
  id: string;
  workspaceId: string;
  observedAt: string;
};

/** The generation a reader is allowed to see: the workspace's active connection. */
export type InstagramInsightGeneration = { accountRef: string; connectionId: string };

/** Stable code for "the connection generation that started this pull is gone". */
export const INSTAGRAM_INSIGHTS_CONNECTION_CHANGED = "instagram_insights_connection_changed";

/**
 * A pull that started under one connection generation finished after a
 * reconnect or disconnect revoked it. Nothing was written; the caller reports a
 * refusal rather than mixing two accounts or leaking a stale account's numbers.
 */
export class InstagramInsightsConnectionChangedError extends Error {
  constructor() {
    super(INSTAGRAM_INSIGHTS_CONNECTION_CHANGED);
    this.name = "InstagramInsightsConnectionChangedError";
  }
}

export function isInstagramInsightsConnectionChanged(error: unknown): boolean {
  return error instanceof InstagramInsightsConnectionChangedError
    || (error instanceof Error && error.name === "InstagramInsightsConnectionChangedError");
}

type Executor = Pick<Pool, "query">;
type RepositoryExecutor = Executor & Pick<Pool, "connect">;

const num = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function instagramInsightsRepository(pool?: RepositoryExecutor) {
  const database = (): RepositoryExecutor => pool ?? getPool();
  return {
    /**
     * Writes one pull's observations as a single transaction.
     *
     * The batch only lands while its connection generation is still the
     * workspace's active Instagram connection. Lock the workspace first, as
     * replaceConnection does, then the active connection so a reconnect either waits
     * for this commit (and then cleans the old generation's rows) or wins the
     * race and this write is refused with `InstagramInsightsConnectionChangedError`.
     * A failure part-way through the inserts rolls every row back.
     */
    async insertMany(workspaceId: string, rows: InstagramInsightInsert[]): Promise<number> {
      if (rows.length === 0) return 0;
      const connectionId = rows[0].connectionId;
      const accountRef = rows[0].accountRef;
      if (rows.some((row) => row.connectionId !== connectionId)) {
        throw new Error("instagram_insights_mixed_connection_generations");
      }
      if (rows.some((row) => row.accountRef !== accountRef)) {
        throw new Error("instagram_insights_mixed_accounts");
      }
      return withTransaction(async (client) => {
        await client.query("SELECT id FROM public.workspaces WHERE id = $1 FOR KEY SHARE", [workspaceId]);
        const active = await client.query<{ id: string; account_ref: string | null }>(
          `SELECT id, account_ref FROM public.oauth_connections
             WHERE id = $2 AND workspace_id = $1 AND provider = 'instagram' AND status = 'active'
             FOR SHARE`,
          [workspaceId, connectionId],
        );
        // The generation must still be the active credential AND still describe
        // the same account the Graph response was read for: a reconnect to
        // another account between the token read and this transaction must not
        // let the pull write rows under the new generation.
        const activeAccount = parseInstagramAccountRef(active.rows[0]?.account_ref ?? null);
        if (active.rows.length === 0 || activeAccount?.id !== accountRef) throw new InstagramInsightsConnectionChangedError();
        for (const row of rows) {
          await client.query(
            `INSERT INTO public.instagram_insights
               (workspace_id, connection_id, account_ref, scope, media_ref, metric, period_start, period_end, value, unavailable_reason)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              workspaceId,
              row.connectionId,
              row.accountRef,
              row.scope,
              row.mediaRef,
              row.metric,
              row.periodStart,
              row.periodEnd,
              row.value,
              row.unavailableReason,
            ],
          );
        }
        return rows.length;
      }, database());
    },

    /**
     * The newest observation per (scope, media_ref, metric) for one workspace
     * inside one connection generation. The generation is required and the
     * statement re-checks that it is still the workspace's active Instagram
     * connection in the same SQL: a reconnect that commits between the panel's
     * connection read and this SELECT can therefore never return the withdrawn
     * account's rows. Rows from before 0026 (no generation) are never returned.
     *
     * A pull writes several dated points for one metric in one transaction, so
     * all its rows share `observed_at`. Newest observation wins first: a later
     * pull that records the metric as unavailable (period_end NULL) must
     * supersede an older measured day rather than being hidden behind it. Only
     * within the same pull does `period_end DESC` pick the latest stored day
     * (tie-broken by id), never by UUID chance.
     */
    async listLatest(workspaceId: string, generation: InstagramInsightGeneration): Promise<InstagramInsightRow[]> {
      const rows = (
        await database().query<{
          id: string;
          workspace_id: string;
          connection_id: string;
          account_ref: string;
          scope: string;
          media_ref: string | null;
          metric: string;
          period_start: string | null;
          period_end: string | null;
          value: string | null;
          unavailable_reason: string | null;
          observed_at: string;
        }>(
          `SELECT id, workspace_id, connection_id, account_ref, scope, media_ref, metric,
                  period_start::text AS period_start, period_end::text AS period_end,
                  value::text AS value, unavailable_reason, observed_at::text AS observed_at
             FROM (
               SELECT DISTINCT ON (scope, media_ref, metric) *
                 FROM public.instagram_insights
                WHERE workspace_id = $1 AND connection_id = $2 AND account_ref = $3
                  AND EXISTS (
                    SELECT 1 FROM public.oauth_connections AS active
                     WHERE active.id = public.instagram_insights.connection_id
                       AND active.workspace_id = $1
                       AND active.provider = 'instagram'
                       AND active.status = 'active'
                  )
                ORDER BY scope, media_ref, metric, observed_at DESC, period_end DESC NULLS LAST, id DESC
             ) latest
            ORDER BY scope, media_ref, metric`,
          [workspaceId, generation.connectionId, generation.accountRef],
        )
      ).rows;
      return rows.map((row) => ({
        id: row.id,
        workspaceId: row.workspace_id,
        connectionId: row.connection_id,
        accountRef: row.account_ref,
        scope: row.scope === "media" ? "media" : "account",
        mediaRef: row.media_ref,
        metric: row.metric,
        periodStart: row.period_start,
        periodEnd: row.period_end,
        value: num(row.value),
        unavailableReason: row.unavailable_reason,
        observedAt: row.observed_at,
      }));
    },

    /**
     * Deletes observations that belong to revoked/expired Instagram
     * connections of one workspace, plus pre-0026 rows that carry no generation
     * at all. It can never delete the active generation's rows, so it is safe
     * to run on disconnect (after revoking) and to retry on every reconnect
     * while a concurrent reconnect may be installing a replacement: the
     * replacement's fresh rows are active and out of scope. A failed delete
     * leaves rows that reads already hide and the next call tries again.
     * Returns how many rows were removed (0 is a successful "nothing to clean").
     */
    async deleteStale(workspaceId: string): Promise<number> {
      const result = await database().query<{ id: string }>(
        `DELETE FROM public.instagram_insights
           WHERE workspace_id = $1
             AND (
               connection_id IS NULL
               OR connection_id IN (
                 SELECT id FROM public.oauth_connections
                  WHERE workspace_id = $1 AND provider = 'instagram' AND status <> 'active'
               )
             )
           RETURNING id`,
        [workspaceId],
      );
      return result.rows.length;
    },

    /** Retention: removes observations older than the cutoff for one workspace. Returns rows removed. */
    async deleteOlderThan(workspaceId: string, cutoffIso: string): Promise<number> {
      const result = await database().query<{ id: string }>(
        "DELETE FROM public.instagram_insights WHERE workspace_id = $1 AND observed_at < $2::timestamptz RETURNING id",
        [workspaceId, cutoffIso],
      );
      return result.rows.length;
    },
  };
}
