import { authorizeVersionMutation, json } from "@/app/api/actions/_shared/mutation";
import { currentPilotReview } from "@/lib/publishing/review-pilot";
import { replyPilotAvailable } from "@/lib/publishing/reply-pilot-transport";
import { boundReview } from "@/lib/repositories/review-bindings";

export async function GET(request: Request, { params }: { params: Promise<{ versionId: string }> }) {
  if (!replyPilotAvailable()) return json({ error: "not_enabled" }, 404);
  const { versionId } = await params;
  const auth = await authorizeVersionMutation(request, versionId, "action_mutation");
  if (!auth.ok) return auth.response;
  try {
    const binding = await boundReview(versionId);
    if (!auth.scope.managedReviewReply || !binding?.connection_id || binding.workspace_id !== auth.scope.workspaceId ||
      binding.location_id !== auth.scope.locationId || binding.expires_at.getTime() <= Date.now()) {
      return json({ error: "review_binding_changed" }, 409);
    }
    const review = await currentPilotReview({
      workspaceId: binding.workspace_id, connectionId: binding.connection_id, placeId: binding.place_id,
      reviewName: binding.review_name, reviewRevision: binding.review_revision,
    });
    if (!review) return json({ error: "review_binding_changed" }, 409);
    return json({ target: { rating: review.rating ?? null, date: review.date ?? null, excerpt: review.excerpt ?? "" } });
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
