import { json } from "@/app/api/actions/_shared/mutation";
import { findLocationForPlace, listUnrepliedReviews, type GbpReviewTarget } from "@/lib/oauth/google-reviews";
import { withPilotAccess } from "@/lib/publishing/review-pilot";
import { consumePublishLimits } from "@/lib/publishing/limits";
import { boundReview } from "@/lib/repositories/review-bindings";
import { googleFailureResponse, guardPublishRequest, limitRefusal } from "../guard";

/**
 * GET /api/versions/[versionId]/publish/targets (P4.6 spec §3.1)
 * → 200 { targets: GbpReviewTarget[], preselected: reviewName | null }
 * | 404 not_enabled (flag off, before any SQL) | 409 <eligibility reason> |
 * 409 location_not_managed | 409 connection_missing|connection_expired |
 * 429 (Retry-After) | 502 <reason code> | 503.
 *
 * Owner, or manager in the action's location. Read-only: nothing is stored or
 * logged but a category.
 */
export const runtime = "nodejs";
export const maxDuration = 30;

const LOG = "api/versions/publish/targets";

export async function GET(_req: Request, { params }: { params: Promise<{ versionId: string }> }) {
  const { versionId } = await params;
  const guard = await guardPublishRequest(versionId, LOG, false);
  if (!guard.ok) return guard.response;
  const { subject, transport, connectionId } = guard;

  const refused = limitRefusal(await consumePublishLimits("targets", { workspaceId: subject.workspaceId }));
  if (refused) return refused;

  let targets: GbpReviewTarget[] | null;
  try {
    const binding = await boundReview(versionId);
    if (!binding || binding.workspace_id !== subject.workspaceId || binding.location_id !== subject.locationId ||
        binding.place_id !== subject.placeId || binding.connection_id !== connectionId || binding.expires_at.getTime() <= Date.now()) {
      return json({ error: "unbound_target" }, 409);
    }
    targets = await withPilotAccess(subject.workspaceId, connectionId, async (token) => {
      const location = await findLocationForPlace(token, subject.placeId, transport);
      if (!location) return null;
      const reviews = await listUnrepliedReviews(token, location, transport);
      return reviews.filter(review => review.reviewName === binding.review_name && review.revision === binding.review_revision);
    });
  } catch (error) {
    return googleFailureResponse(error, LOG, versionId);
  }
  if (targets === null) return json({ error: "location_not_managed" }, 409);

  return json({ targets, preselected: null });
}
