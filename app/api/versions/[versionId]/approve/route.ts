import { notificationRepository } from "@/lib/repositories/notifications";
import {
  authorizeVersionMutation,
  json,
  optionalComment,
  readJson,
} from "@/app/api/actions/_shared/mutation";
import { localized } from "@/lib/domain";
import {
  notifyWithRepository,
  homeHrefWithRepository,
} from "@/lib/workspace/notify";
import { approveVersion, VersionError } from "@/lib/workspace/versions";
import { checkCampaignApproval } from "@/lib/workspace/campaign-approval";
import { replyPilotAvailable } from "@/lib/publishing/reply-pilot-transport";
import { currentPilotReview } from "@/lib/publishing/review-pilot";
import { approveBoundReview, boundReview, ReviewBindingError } from "@/lib/repositories/review-bindings";

/**
 * POST /api/versions/[versionId]/approve { comment? } → 200 { state:'approved',
 * delivery_state:'export_ready', idempotent } | 409 version_closed. Approval
 * is of this exact version (guardrail 5); the RPC supersedes siblings and
 * writes version.approved itself. A repeat approve is reported, not refused.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ versionId: string }> },
) {
  const { versionId } = await params;
  const auth = await authorizeVersionMutation(
    req,
    versionId,
    "action_mutation",
  );
  if (!auth.ok) return auth.response;

  const comment = optionalComment(await readJson(req));
  try {
    if (auth.scope.campaign) {
      const refusal = await checkCampaignApproval({ ...auth.scope, actorId: auth.user.id });
      if (refusal) return json({ error: refusal }, refusal === "version_not_found" ? 404 : 409);
    }
    const binding = auth.scope.managedReviewReply ? await boundReview(versionId) : null;
    if (auth.scope.managedReviewReply) {
      if (!replyPilotAvailable() || !binding?.connection_id) return json({ error: "review_binding_changed" }, 409);
      const current = await currentPilotReview({
        workspaceId: auth.scope.workspaceId, connectionId: binding.connection_id,
        placeId: binding.place_id, reviewName: binding.review_name, reviewRevision: binding.review_revision,
      });
      if (!current || current.replyComment) return json({ error: "review_binding_changed" }, 409);
    }
    const result = binding
      ? await approveBoundReview({ versionId, actorId: auth.user.id, scope: auth.scope, binding, comment })
      : await approveVersion(auth.repository, { versionId, actorId: auth.user.id, comment });
    // In-app notice (Phase 6 item 4), first approval only; never throws.
    if (result.kind !== "already-approved") {
      const home = await homeHrefWithRepository(
        notificationRepository(),
        auth.scope.workspaceId,
      );
      await notifyWithRepository(notificationRepository(), {
        workspaceId: auth.scope.workspaceId,
        kind: "version.approved",
        title: localized(
          `Version ${result.versionNo} confirmed`,
          `第 ${result.versionNo} 版已確認`,
        ),
        body: localized(
          "It's ready to copy or download.",
          "可以複製或者下載。",
          "可以複製或下載。",
        ),
        href: home ? `${home}/actions/${auth.scope.actionId}` : null,
      });
    }
    return json({
      state: "approved",
      delivery_state: "export_ready",
      idempotent: result.kind === "already-approved",
      versionNo: result.versionNo,
    });
  } catch (error) {
    if (error instanceof ReviewBindingError) return json({ error: error.code }, 409);
    if (error instanceof VersionError)
      return json(
        { error: error.code },
        error.code === "version_not_found" ? 404 : 409,
      );
    console.error("[api/versions/approve] failed", {
      category: "version_approve_failed",
    });
    return json({ error: "unavailable" }, 503);
  }
}
