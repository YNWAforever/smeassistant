import "server-only";

import {
  InstagramGraphError,
  getAccountInsights,
  getMediaInsights,
  listRecentMedia,
  type InstagramInsightPoint,
  type InstagramRecentMedia,
} from "@/lib/oauth/instagram-graph";
import { INSTAGRAM_INSIGHTS_SCOPES, withInstagramAccessToken, InstagramConnectionError } from "@/lib/publishing/instagram-connection";
import {
  instagramInsightsRepository,
  isInstagramInsightsConnectionChanged,
  type InstagramInsightInsert,
  type InstagramInsightScope,
} from "@/lib/repositories/instagram-insights";

/**
 * The on-demand Instagram insights pull (Phase 20 P20.3; audit findings 6/7).
 *
 * Reads the connected account's last 7 days of daily account metrics and the
 * newest five media items' lifetime metrics, then stores one row per metric per
 * window/media. A metric Meta did not return (or refused) becomes a row with
 * `value: null` and an explicit reason, never a zero.
 *
 * Window semantics (0026): Meta's daily account points carry an `end_time` and
 * describe the 24 hours ending at it, so a dated row stores
 * `[end_time - 24h, end_time]`. Lifetime media values describe the item since
 * publication and have no clock window: both ends stay NULL. A daily point
 * without a usable `end_time` cannot be attributed to a window and is stored
 * unavailable (`provider_error`) rather than guessed.
 *
 * Atomicity: the whole pull is one transaction in the repository. A late
 * failure writes no observations at all. The generation the pull started under
 * must still be the workspace's active Instagram connection when the batch
 * commits; otherwise the repository refuses it and this function returns
 * `connection_changed` (a reconnect happened), so a stale account's numbers can
 * never appear under the replacement connection.
 */
export const INSTAGRAM_ACCOUNT_METRICS = ["impressions", "reach", "profile_views"] as const;
export const INSTAGRAM_MEDIA_METRICS = ["impressions", "reach", "likes", "comments", "shares", "saved"] as const;
export const INSTAGRAM_INSIGHT_WINDOW_DAYS = 7;
export const INSTAGRAM_INSIGHTS_RECENT_MEDIA = 5;
/** Retention chosen in the plan (§9 decision 6): observations older than a year are removed on the next pull. */
export const INSTAGRAM_INSIGHTS_RETENTION_DAYS = 365;
/** Shared Graph-call budget inside the 60 s route, leaving room for storage/audit. */
export const INSTAGRAM_INSIGHTS_OPERATION_BUDGET_MS = 40_000;

const DAY_MS = 24 * 60 * 60 * 1000;

export type InstagramInsightsUnavailableReason = "missing_permission" | "not_supported" | "provider_error" | "no_data";

export type PullInstagramInsightsResult =
  | {
      ok: true;
      accountRef: string;
      inserted: number;
      unavailable: number;
      observedAt: string;
      mediaScanned: number;
      /** Why the media list itself could not be read, when it could not. */
      mediaUnavailable: InstagramInsightsUnavailableReason | null;
    }
  | { ok: false; reason: "connection_missing" | "connection_expired" | "connection_changed" };

type GraphDeps = {
  getAccountInsights?: typeof getAccountInsights;
  getMediaInsights?: typeof getMediaInsights;
  listRecentMedia?: typeof listRecentMedia;
};

export type PullInstagramInsightsDeps = {
  repository?: {
    insertMany(workspaceId: string, rows: InstagramInsightInsert[]): Promise<number>;
    deleteOlderThan?(workspaceId: string, cutoffIso: string): Promise<number>;
  };
  graph?: GraphDeps;
  withToken?: typeof withInstagramAccessToken;
  now?: () => number;
};

/** A Graph refusal as the owner-facing unavailable reason; never the raw message. */
function unavailableReason(error: unknown): InstagramInsightsUnavailableReason {
  if (error instanceof InstagramGraphError) {
    if (error.code === "forbidden") return "missing_permission";
    if (error.code === "invalid_request" || error.code === "not_found") return "not_supported";
  }
  return "provider_error";
}

const unavailableRow = (
  connectionId: string,
  accountRef: string,
  scope: InstagramInsightScope,
  mediaRef: string | null,
  metric: string,
  reason: InstagramInsightsUnavailableReason,
): InstagramInsightInsert => ({
  connectionId,
  accountRef,
  scope,
  mediaRef,
  metric,
  periodStart: null,
  periodEnd: null,
  value: null,
  unavailableReason: reason,
});

/**
 * The 24-hour window ending at Meta's reported `end_time`, in canonical UTC
 * ISO. Null when the provider gave no usable instant: a dated value without a
 * window is not a fact we can store.
 */
function dailyWindow(endTime: string | null): { periodStart: string; periodEnd: string } | null {
  if (!endTime) return null;
  const end = Date.parse(endTime);
  if (!Number.isFinite(end)) return null;
  return { periodStart: new Date(end - DAY_MS).toISOString(), periodEnd: new Date(end).toISOString() };
}

/**
 * One row per returned point. Daily points get their 24-hour window; lifetime
 * points stay undated (both ends NULL, the migration's "both absent" branch).
 * A null value is stored as unavailable `no_data`, keeping its window when the
 * provider supplied one.
 */
function pointRows(
  connectionId: string,
  accountRef: string,
  scope: InstagramInsightScope,
  mediaRef: string | null,
  metric: string,
  points: InstagramInsightPoint[],
  window: "day" | "lifetime",
): InstagramInsightInsert[] {
  if (points.length === 0) return [unavailableRow(connectionId, accountRef, scope, mediaRef, metric, "no_data")];
  const rows: InstagramInsightInsert[] = [];
  for (const point of points) {
    let periodStart: string | null = null;
    let periodEnd: string | null = null;
    if (window === "day") {
      const dated = dailyWindow(point.endTime);
      if (!dated) {
        // No window means no honest way to show this daily value.
        rows.push(unavailableRow(connectionId, accountRef, scope, mediaRef, metric, "provider_error"));
        continue;
      }
      periodStart = dated.periodStart;
      periodEnd = dated.periodEnd;
    }
    rows.push({
      connectionId,
      accountRef,
      scope,
      mediaRef,
      metric,
      periodStart,
      periodEnd,
      value: point.value,
      unavailableReason: point.value === null ? "no_data" : null,
    });
  }
  return rows;
}

export async function pullInstagramInsights(
  input: { workspaceId: string },
  deps: PullInstagramInsightsDeps = {},
): Promise<PullInstagramInsightsResult> {
  const repository = deps.repository ?? instagramInsightsRepository();
  const graph = {
    getAccountInsights: deps.graph?.getAccountInsights ?? getAccountInsights,
    getMediaInsights: deps.graph?.getMediaInsights ?? getMediaInsights,
    listRecentMedia: deps.graph?.listRecentMedia ?? listRecentMedia,
  };
  const withToken = deps.withToken ?? withInstagramAccessToken;
  const now = deps.now ?? Date.now;
  const deadline = now() + INSTAGRAM_INSIGHTS_OPERATION_BUDGET_MS;
  const remainingTimeout = (): number => {
    const remaining = deadline - now();
    if (!Number.isFinite(remaining) || remaining <= 0) throw new InstagramGraphError("provider_unavailable", null);
    return Math.max(1, Math.min(10_000, Math.floor(remaining)));
  };

  try {
    return await withToken(
      input.workspaceId,
      async (accessToken, account, generation): Promise<PullInstagramInsightsResult> => {
        const observedAt = new Date(now()).toISOString();
        const rows: InstagramInsightInsert[] = [];

        // Account metrics: daily points over the last week.
        try {
          const points = await graph.getAccountInsights(accessToken, account.id, {
            metrics: INSTAGRAM_ACCOUNT_METRICS,
            period: "day",
            since: Math.floor(now() / 1000) - INSTAGRAM_INSIGHT_WINDOW_DAYS * 24 * 60 * 60,
            until: Math.floor(now() / 1000),
          }, { timeoutMs: remainingTimeout() });
          for (const metric of INSTAGRAM_ACCOUNT_METRICS) {
            rows.push(...pointRows(generation.id, account.id, "account", null, metric, points.filter((point) => point.metric === metric), "day"));
          }
        } catch (error) {
          if (error instanceof InstagramGraphError && error.code === "unauthorized") throw error;
          const reason = unavailableReason(error);
          for (const metric of INSTAGRAM_ACCOUNT_METRICS) rows.push(unavailableRow(generation.id, account.id, "account", null, metric, reason));
        }

        // Per-media metrics: the newest few items; one row per metric per item.
        let mediaScanned = 0;
        let mediaUnavailable: InstagramInsightsUnavailableReason | null = null;
        let media: InstagramRecentMedia[] = [];
        try {
          media = await graph.listRecentMedia(accessToken, account.id, { limit: INSTAGRAM_INSIGHTS_RECENT_MEDIA, timeoutMs: remainingTimeout() });
          mediaScanned = media.length;
        } catch (error) {
          if (error instanceof InstagramGraphError && error.code === "unauthorized") throw error;
          mediaUnavailable = unavailableReason(error);
        }
        for (const item of media) {
          try {
            const points = await graph.getMediaInsights(accessToken, item.id, INSTAGRAM_MEDIA_METRICS, { timeoutMs: remainingTimeout() });
            for (const metric of INSTAGRAM_MEDIA_METRICS) {
              rows.push(...pointRows(generation.id, account.id, "media", item.id, metric, points.filter((point) => point.metric === metric), "lifetime"));
            }
          } catch (error) {
            if (error instanceof InstagramGraphError && error.code === "unauthorized") throw error;
            const reason = unavailableReason(error);
            for (const metric of INSTAGRAM_MEDIA_METRICS) rows.push(unavailableRow(generation.id, account.id, "media", item.id, metric, reason));
          }
        }

        let inserted: number;
        try {
          inserted = await repository.insertMany(input.workspaceId, rows);
        } catch (error) {
          if (isInstagramInsightsConnectionChanged(error)) return { ok: false, reason: "connection_changed" };
          throw error;
        }

        // Retention (P20.4): no scheduler, so each pull prunes this workspace's
        // observations older than the decided 12 months. A failed prune never
        // fails the pull; the stored observations stay readable.
        try {
          const cutoff = new Date(now() - INSTAGRAM_INSIGHTS_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
          await repository.deleteOlderThan?.(input.workspaceId, cutoff);
        } catch {
          console.error("[instagram-insights] retention prune failed", { category: "instagram_insights_retention_failed" });
        }
        return {
          ok: true,
          accountRef: account.id,
          inserted,
          unavailable: rows.filter((row) => row.value === null).length,
          observedAt,
          mediaScanned,
          mediaUnavailable,
        };
      },
      { requiredScopes: INSTAGRAM_INSIGHTS_SCOPES },
    );
  } catch (error) {
    if (error instanceof InstagramConnectionError) return { ok: false, reason: error.code };
    throw error;
  }
}
