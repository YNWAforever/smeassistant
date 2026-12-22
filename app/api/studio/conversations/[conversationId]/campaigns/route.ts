import { authorizeWorkspaceRequest } from "@/lib/auth";
import { authorizationOrUnavailable } from "@/lib/security/authorization-boundary";
import { studioRepository } from "@/lib/repositories/studio";
import { readCampaignStates } from "@/lib/repositories/studio-campaign-state";
import { canAccessStudioLocation } from "@/lib/studio/active-scope";
import { studioCampaignEnabled } from "@/lib/studio/flag";
import { STUDIO_MESSAGE_PAGE } from "@/lib/studio/types";
import { authFailure, optionalUuid, studioDisabledResponse, studioError, studioJson } from "../../../_shared/studio-route";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ conversationId: string }> }) {
  const query = new URL(request.url).searchParams;
  const workspaceId = optionalUuid(query.get("workspaceId"));
  if (!workspaceId || !studioCampaignEnabled(workspaceId)) return studioDisabledResponse();
  const conversationId = optionalUuid((await params).conversationId);
  const ids = query.getAll("requestId").map(value => optionalUuid(value));
  if (!conversationId || !ids.length || ids.length > STUDIO_MESSAGE_PAGE ||
      !ids.every((id): id is string => !!id)) return studioError("invalid_input");

  const auth = await authorizationOrUnavailable(() => authorizeWorkspaceRequest({ id: workspaceId }));
  if (!auth) return studioError("unavailable");
  if (!auth.ok) return authFailure(auth);
  try {
    const actorId = auth.membership.userId;
    const chat = await studioRepository().getConversation({ workspaceId, conversationId, actorId });
    if (!chat || chat.workspace_id !== workspaceId || chat.id !== conversationId ||
        !canAccessStudioLocation(auth.membership, chat.location_id)) return studioError("not_found");
    const campaigns = await readCampaignStates(
      { workspaceId, conversationId, locationId: chat.location_id }, actorId, [...new Set(ids)],
    );
    return studioJson({ campaigns });
  } catch {
    return studioError("unavailable");
  }
}
