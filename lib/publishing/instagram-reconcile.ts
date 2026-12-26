import "server-only";

import { InstagramGraphError, listRecentMediaPage } from "@/lib/oauth/instagram-graph";
import { withInstagramAccessToken } from "@/lib/publishing/instagram-connection";
import { storedState, type RunInstagramPublishRepository } from "@/lib/publishing/instagram-run-publish";
import type {
  InstagramPublishReceipt,
  PublishDelivery,
  PublishFailureReason,
  PublishState,
} from "@/lib/repositories/publishing";

/**
 * Settles an uncertain Instagram feed publish by reading the account's recent
 * media back; it never publishes, retries or creates a container.
 *
 * The delivery's payload snapshot is the only identity we have: the caption
 * that was approved and the time the publish began. A media item counts as
 * ours when its caption matches the snapshot exactly and its timestamp is not
 * before the delivery began (minus a small clock skew). Exactly one match
 * finishes `published` with `{ media_id, permalink, published_at }`; no match
 * finishes `failed: not_applied`; two or more matches stay `publishing`
 * (ambiguous), so the owner sees "still settling" rather than a guess. A read
 * failure throws; nothing is changed.
 */

export type InstagramReconcileResult = {
  state: PublishState;
  counted: boolean;
  reason?: PublishFailureReason | "ambiguous";
  settledNow: boolean;
};

export type InstagramReconcileDeps = {
  repository: RunInstagramPublishRepository;
  withToken?: typeof withInstagramAccessToken;
  listMediaPage?: typeof listRecentMediaPage;
  now?: () => number;
};

/** Clock skew allowance between our delivery row and Meta's media timestamp. */
export const RECONCILE_MATCH_SKEW_MS = 10 * 60 * 1000;
export const RECONCILE_PAGE_LIMIT = 50;
export const RECONCILE_MAX_PAGES = 5;

export async function reconcileInstagramDelivery(
  delivery: PublishDelivery,
  actorId: string,
  deps: InstagramReconcileDeps,
): Promise<InstagramReconcileResult> {
  const withToken = deps.withToken ?? withInstagramAccessToken;
  const listMediaPage = deps.listMediaPage ?? listRecentMediaPage;
  const now = deps.now ?? Date.now;

  const caption = typeof delivery.payload?.caption === "string" ? delivery.payload.caption : null;
  const beganAt = Date.parse(delivery.createdAt) - RECONCILE_MATCH_SKEW_MS;
  if (!caption) {
    // No snapshot to match against: refuse to guess. Reconcile remains available
    // only for deliveries this pipeline began.
    return { ...(await finishFailed(deps.repository, delivery, actorId, "not_applied")), settledNow: true };
  }

  const observed = await withToken(delivery.workspaceId, async (token, account) => {
    if (account.id !== delivery.targetRef) return { mismatch: true as const };
    const matches: Array<{ id: string; permalink: string | null; timestamp: string }> = [];
    const seen = new Set<string>();
    const latestMatchAt = now() + RECONCILE_MATCH_SKEW_MS;
    let lastTimestamp = Infinity;
    let orderedTimestamps = true;
    let after: string | undefined;
    for (let page = 0; page < RECONCILE_MAX_PAGES; page += 1) {
      const result = await listMediaPage(token, account.id, { limit: RECONCILE_PAGE_LIMIT, ...(after ? { after } : {}) });
      for (const item of result.items) {
        const at = Date.parse(item.timestamp ?? "");
        if (!Number.isFinite(at) || at > lastTimestamp) orderedTimestamps = false;
        if (Number.isFinite(at)) lastTimestamp = at;
        if (item.caption === caption && item.timestamp && at >= beganAt && at <= latestMatchAt) {
          matches.push({ id: item.id, permalink: item.permalink, timestamp: item.timestamp });
        }
      }
      if (matches.length > 1) return { matches, incomplete: false };
      if (!result.nextCursor) return { matches, incomplete: false };
      if (result.nextCursor === after || seen.has(result.nextCursor)) throw new InstagramGraphError("provider_unavailable", null);
      if (orderedTimestamps && lastTimestamp < beganAt) return { matches, incomplete: false };
      seen.add(result.nextCursor);
      after = result.nextCursor;
    }
    return { matches, incomplete: true };
  });
  if ("mismatch" in observed) {
    return { state: "publishing", counted: false, reason: "connection_missing", settledNow: false };
  }
  const { matches } = observed;

  if (matches.length > 1) {
    return { state: "publishing", counted: false, reason: "ambiguous", settledNow: false };
  }
  if (observed.incomplete) return { state: "publishing", counted: false, settledNow: false };
  if (matches.length === 1) {
    const receipt: InstagramPublishReceipt = {
      media_id: matches[0].id,
      permalink: matches[0].permalink,
      published_at: matches[0].timestamp,
    };
    try {
      const finished = await deps.repository.finish({
        deliveryId: delivery.id,
        actorId,
        outcome: "published",
        receipt,
        reason: null,
      });
      return { state: finished.state, counted: finished.counted, settledNow: true };
    } catch {
      return { ...(await storedState(deps.repository, delivery.id)), settledNow: false };
    }
  }

  return { ...(await finishFailed(deps.repository, delivery, actorId, "not_applied")), settledNow: true };
}

async function finishFailed(
  repository: RunInstagramPublishRepository,
  delivery: PublishDelivery,
  actorId: string,
  reason: PublishFailureReason,
): Promise<{ state: PublishState; counted: boolean; reason?: PublishFailureReason }> {
  try {
    const finished = await repository.finish({ deliveryId: delivery.id, actorId, outcome: "failed", receipt: null, reason });
    return { state: finished.state, counted: finished.counted, reason };
  } catch {
    return storedState(repository, delivery.id);
  }
}
