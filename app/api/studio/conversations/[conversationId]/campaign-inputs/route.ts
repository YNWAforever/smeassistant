import { authorizeWorkspaceRequest } from "@/lib/auth";
import { artifactRepository } from "@/lib/repositories/artifacts";
import { studioRepository } from "@/lib/repositories/studio";
import { workspaceReadRepository } from "@/lib/repositories/workspace-read";
import { authorizationOrUnavailable } from "@/lib/security/authorization-boundary";
import { canAccessStudioLocation, resolveStudioScope } from "@/lib/studio/active-scope";
import { loadStudioCampaignInputs } from "@/lib/studio/campaign-inputs";
import { studioCampaignEnabled } from "@/lib/studio/flag";
import { authFailure, optionalUuid, parseStudioLocale, studioDisabledResponse, studioError, studioJson } from "../../../_shared/studio-route";

export const dynamic = "force-dynamic";

/** A locally bound brief can predate the first campaign marker. Only the
 * current writable conversation authorizes this read of scoped offer choices. */
export async function GET(request: Request, { params }: { params: Promise<{ conversationId: string }> }) {
  const query = new URL(request.url).searchParams;
  const workspaceId = optionalUuid(query.get("workspaceId"));
  if (!workspaceId || !studioCampaignEnabled(workspaceId)) return studioDisabledResponse();
  const conversationId = optionalUuid((await params).conversationId);
  const locale = parseStudioLocale(request);
  if (!conversationId || !locale || query.getAll("workspaceId").length !== 1) return studioError("invalid_input");
  const auth = await authorizationOrUnavailable(() => authorizeWorkspaceRequest({ id: workspaceId }));
  if (!auth) return studioError("unavailable");
  if (!auth.ok) return authFailure(auth);
  const { membership } = auth;
  if (membership.workspaceId !== workspaceId || !["owner", "manager"].includes(membership.role)) return studioError("forbidden");
  const { userId } = membership;
  try {
    const conversation = await studioRepository().getConversation({ workspaceId, actorId: userId, conversationId });
    if (!conversation || conversation.id !== conversationId || conversation.workspace_id !== workspaceId ||
        !canAccessStudioLocation(membership, conversation.location_id)) return studioError("not_found");
    if (conversation.status !== "active" || (conversation.created_by !== userId && conversation.access_role !== "editor")) {
      return studioError("forbidden");
    }
    // Use read-only queries. Loading the whole workspace context can create a usage row.
    const repo = workspaceReadRepository();
    const locations = conversation.location_id === null ? [] : await repo.locations([workspaceId]);
    const scope = resolveStudioScope({
      membership, conversation, requestedChatId: conversationId, requestedLocationSlug: "all",
      locations: locations.filter(row => row.workspace_id === workspaceId),
    });
    if (!scope?.writable) return studioError("forbidden");
    const [[workspace], brand] = await Promise.all([
      repo.workspaces([workspaceId]), artifactRepository().assistantBrand(workspaceId),
    ]);
    const market = workspace?.market?.toLowerCase();
    if (workspace?.id !== workspaceId || (market !== "hk" && market !== "tw")) return studioError("unavailable");
    const inputs = await loadStudioCampaignInputs({ membership, scope, locale, market, voice: brand?.voice });
    if (!inputs) return studioError("forbidden");
    return studioJson({ workspaceId, userId, conversationId, locationId: scope.locationId, inputs });
  } catch {
    return studioError("unavailable");
  }
}
