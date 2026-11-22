import "server-only";
import type { Pool, PoolClient } from "pg";

import { resolveText, type LocalizedText } from "@/lib/domain";

import type { Locale, WeeklyTaskChoice } from "@/lib/mail/enqueue-weekly-task";

/**
 * Phase 21 read side: which owners asked for the weekly task email, and which
 * single task their week's email should name.
 *
 * The task picker deliberately mirrors what the owner can act on today: an open
 * action, in a shop they belong to, inside their location scope, not already
 * delivered, in a real (non-demo, non-internal) workspace. It prefers a
 * `recommended` action over one that still needs facts, then the existing
 * priority order -- so the email never invents a task or promotes a dead one.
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

export function weeklyTaskRepository(client: Pool | PoolClient) {
  return {
    /**
     * Owners with the weekly switch on. One row per owner even when they belong
     * to several workspaces: the email is theirs, not a workspace's.
     */
    async optIns(limit: number): Promise<WeeklyOptIn[]> {
      const result = await client.query<{ user_id: string; locale: Locale | null }>(
        `SELECT DISTINCT ON (m.user_id) m.user_id, m.mail_locale AS locale
           FROM workspace_members m
           JOIN workspaces w ON w.id = m.workspace_id
          WHERE m.mail_weekly_task
            AND m.accepted_at IS NOT NULL
            AND m.user_id IS NOT NULL
            AND NOT w.is_demo AND NOT w.is_internal
          ORDER BY m.user_id, m.accepted_at DESC, m.id DESC
          LIMIT $1`,
        [limit],
      );
      return result.rows.map(row => ({ userId: row.user_id, locale: row.locale }));
    },

    /**
     * The one action this owner's email should name, or null when their shops
     * have nothing open. A counted delivery on the action's version removes it
     * from consideration, so the same task is never asked for twice.
     */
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
      }>(
        `SELECT a.id AS action_id, a.workspace_id, a.title, w.slug AS workspace_slug,
                w.business_name, l.slug AS location_slug, m.mail_locale AS locale, w.market
           FROM actions a
           JOIN workspaces w ON w.id = a.workspace_id
           JOIN workspace_members m
             ON m.workspace_id = a.workspace_id AND m.user_id = $1 AND m.accepted_at IS NOT NULL
           LEFT JOIN locations l ON l.id = a.location_id
          WHERE a.action_state IN ('recommended', 'needs_input')
            AND NOT w.is_demo AND NOT w.is_internal
            AND w.slug IS NOT NULL
            AND (m.location_scope IS NULL OR a.location_id = ANY (m.location_scope))
            AND NOT EXISTS (
              SELECT 1 FROM deliveries d
                JOIN output_versions v ON v.id = d.version_id
               WHERE v.action_id = a.id AND d.counted
            )
          ORDER BY (a.action_state = 'recommended') DESC, a.priority_score DESC, a.updated_at DESC, a.id
          LIMIT 1`,
        [userId],
      );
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
