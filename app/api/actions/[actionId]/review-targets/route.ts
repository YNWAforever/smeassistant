import { authorizeActionMutation, json } from "@/app/api/actions/_shared/mutation";
import { findLocationForPlace, listUnrepliedReviews } from "@/lib/oauth/google-reviews";
import { withPilotAccess } from "@/lib/publishing/review-pilot";
import { issueReviewSelection } from "@/lib/publishing/review-selection";
import { replyPilotAvailable, replyPilotFetch } from "@/lib/publishing/reply-pilot-transport";
import { reviewChoiceContext } from "@/lib/repositories/review-bindings";

export async function GET(request: Request, { params }: { params: Promise<{ actionId: string }> }) {
  const transport = replyPilotFetch();
  if (!replyPilotAvailable() || !transport) return json({ error: "not_enabled" }, 404);
  const { actionId } = await params;
  const auth = await authorizeActionMutation(request, actionId, "action_mutation");
  if (!auth.ok) return auth.response;
  try {
    const scope = await reviewChoiceContext(auth.scope, auth.user.id);
    if (!scope) return json({ error: "connection_missing" }, 409);
    const targets = await withPilotAccess(scope.workspaceId, scope.connectionId, async token => {
      const location = await findLocationForPlace(token, scope.placeId, transport);
      if (!location) return null;
      return await listUnrepliedReviews(token, location, transport);
    });
    if (!targets) return json({ error: "location_not_managed" }, 409);
    return json({ targets: targets.flatMap(review => {
      if (!review.revision) return [];
      const reference = issueReviewSelection(scope, { reviewName: review.reviewName, revision: review.revision });
      return [{ reference, rating: review.starRating, date: review.createTime, excerpt: review.excerpt }];
    }) });
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
