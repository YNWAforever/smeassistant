import "server-only";
import type { Pool, PoolClient } from "pg";

import { resolveText, type LocalizedText } from "@/lib/domain";

import type { Locale, WeeklyTaskChoice } from "@/lib/mail/enqueue-weekly-task";
import { WEEKLY_ACTION_ELIGIBILITY_SQL, WEEKLY_WORKSPACE_ELIGIBILITY_SQL } from "@/lib/mail/weekly-task-sql";

/**
 * Phase 21 read side: which owners asked for the weekly task email, and which
 * single task their week's email should name.
 *
 * The task picker mirrors what the member can act on today: an open action
 * within their location scope in a real workspace where they opted in. It
 * prefers a recommended action, then follows the existing priority order.
 */
export interface WeeklyOptIn {
  userId: string;
  /** Locale from the member's switch panel, or null to fall back to the market default. */
  locale: Locale | null;
}

export interface WeeklyCandidate {
  choice: WeeklyTaskChoice;
  locale: Locale;
}

const MARKET_LOCALE = { hk: "zh-HK", tw: "zh-TW" } as const;
type Market = keyof typeof MARKET_LOCALE;

function localeFor(locale: Locale | null, market: string | null): Locale {
  if (locale) return locale;
  return MARKET_LOCALE[(market === "tw" ? "tw" : "hk") as Market];
}

/**
 * Exported so the P25 slice-A plan review measures the same statement the job
 * runs, instead of a copy that can drift.
 */
export const WEEKLY_OPT_INS_SQL = `SELECT DISTINCT ON (m.user_id) m.user_id, m.mail_locale AS locale
           FROM workspace_members m
           JOIN workspaces w ON w.id = m.workspace_id
          WHERE m.mail_weekly_task
            AND m.accepted_at IS NOT NULL
            AND m.user_id IS NOT NULL
            AND ${WEEKLY_WORKSPACE_ELIGIBILITY_SQL}
            AND NOT EXISTS (
              SELECT 1 FROM mail_outbox o
               WHERE o.user_id = m.user_id AND o.kind = 'weekly_task' AND o.dedupe_key = $1
            )
            AND EXISTS (
              SELECT 1 FROM actions a WHERE a.workspace_id = m.workspace_id AND ${WEEKLY_ACTION_ELIGIBILITY_SQL}
            )
          ORDER BY m.user_id, m.accepted_at DESC, m.id DESC
          LIMIT $2`;

export const WEEKLY_CANDIDATE_SQL = `SELECT a.id AS action_id, a.workspace_id, a.title, w.slug AS workspace_slug,
                w.business_name, l.slug AS location_slug, m.mail_locale AS locale, w.market
           FROM actions a
           JOIN workspaces w ON w.id = a.workspace_id
           JOIN workspace_members m
             ON m.workspace_id = a.workspace_id AND m.user_id = $1 AND m.accepted_at IS NOT NULL
           LEFT JOIN locations l ON l.id = a.location_id AND l.workspace_id = a.workspace_id
          WHERE m.mail_weekly_task
            AND ${WEEKLY_WORKSPACE_ELIGIBILITY_SQL}
            AND ${WEEKLY_ACTION_ELIGIBILITY_SQL}
          ORDER BY (a.action_state = 'recommended') DESC, a.priority_score DESC, a.updated_at DESC, a.id
          LIMIT 1`;

export function weeklyTaskRepository(client: Pool | PoolClient) {
  return {
    /**
     * One row per owner with an eligible task and no outbox decision this week.
     * A later tick starts with the remaining owners.
     */
    async optIns(week: string, limit: number): Promise<WeeklyOptIn[]> {
      const result = await client.query<{ user_id: string; locale: Locale | null }>(WEEKLY_OPT_INS_SQL, [week, limit]);
      return result.rows.map(row => ({ userId: row.user_id, locale: row.locale }));
    },

    /** The highest-priority eligible action in a workspace where this member opted in. */
    async pickFor(userId: string): Promise<WeeklyCandidate | null> {
      const result = await client.query<{
        action_id: string;
        workspace_id: string;
        title: LocalizedText;
        workspace_slug: string;
        business_name: string | null;
        location_slug: string | null;
        locale: Locale | null;
        market: string | null;
      }>(WEEKLY_CANDIDATE_SQL, [userId]);
      const row = result.rows[0];
      if (!row) return null;
      const locale = localeFor(row.locale, row.market);
      const locationQuery = row.location_slug ? `?location=${encodeURIComponent(row.location_slug)}` : "";
      return {
        locale,
        choice: {
          workspaceId: row.workspace_id,
          businessName: row.business_name ?? row.workspace_slug,
          actionId: row.action_id,
          taskTitle: resolveText(row.title, locale),
          taskPath: `/owner/${row.workspace_slug}/actions/${row.action_id}${locationQuery}`,
        },
      };
    },
  };
}

export type WeeklyTaskRepository = ReturnType<typeof weeklyTaskRepository>;
