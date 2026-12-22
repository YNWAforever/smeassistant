import { matchesExpectedActor } from "@/lib/workspace/expected-actor";
import { authorizeWorkspaceRequest } from "@/lib/auth";
import { canAccessStudioLocation } from "@/lib/studio/active-scope";
import { StudioLocationNotFoundError, studioRepository, toStudioConversation } from "@/lib/repositories/studio";
import { authorizationOrUnavailable } from "@/lib/security/authorization-boundary";
import { conversationStudioEnabled, studioCampaignEnabled } from "@/lib/studio/flag";
import { STUDIO_CONVERSATION_PAGE, STUDIO_TITLE_MAX } from "@/lib/studio/types";
import {
  authFailure,
  optionalUuid,
  studioDisabledResponse,
  studioError,
  studioJson,
} from "../_shared/studio-route";

/**
 * GET  /api/studio/conversations?workspaceId=&locationId=  — the rail.
 * POST /api/studio/conversations { workspaceId, locationId?, title? } — new chat.
 *
 * Both authorise first (member floor), then filter by the caller's own rows (the
 * repository enforces `workspace_id` AND `created_by`), and never reveal whether
 * another member's or workspace's conversation exists.
 */
export const dynamic = "force-dynamic";

function logFailure(category: string): void {
  console.error("[api/studio/conversations] failed", { category });
}

/** Revalidate a returning tab without fetching or disclosing either member's chats. */
export async function HEAD(request: Request): Promise<Response> {
  const empty = (status: number, campaignEnabled?: boolean) => new Response(null, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...(campaignEnabled === undefined ? {} : { "X-Sme-Campaign-Enabled": String(campaignEnabled) }),
    },
  });
  if (!conversationStudioEnabled()) return empty(404);
  const workspaceId = optionalUuid(new URL(request.url).searchParams.get("workspaceId"));
  if (!workspaceId) return empty(400);
  const auth = await authorizationOrUnavailable(() => authorizeWorkspaceRequest({ id: workspaceId }));
  if (!auth) return empty(503);
  if (!auth.ok) return empty(auth.status);
  if (!matchesExpectedActor(request, auth.user.id, true)) return empty(403);
  return empty(204, studioCampaignEnabled(auth.membership.workspaceId));
}

export async function GET(request: Request): Promise<Response> {
  if (!conversationStudioEnabled()) return studioDisabledResponse();

  const url = new URL(request.url);
  const workspaceId = optionalUuid(url.searchParams.get("workspaceId"));
  const locationId = optionalUuid(url.searchParams.get("locationId"));
  if (!workspaceId || locationId === null) return studioError("invalid_input");
  // `q` is a title search across the caller's full history, not just the newest
  // rail page. It is trimmed, capped and treated as a literal substring by the
  // repository (no SQL wildcards), so it can only narrow the caller's own rows.
  const rawQuery = url.searchParams.get("q");
  const query = rawQuery === null ? null : rawQuery.trim();
  if (query !== null && query.length > STUDIO_TITLE_MAX) return studioError("invalid_input");

  const auth = await authorizationOrUnavailable(() => authorizeWorkspaceRequest({ id: workspaceId }));
  if (!auth) return studioError("unavailable");
  if (!auth.ok) return authFailure(auth);
  if (locationId && !canAccessStudioLocation(auth.membership, locationId)) return studioError("not_found");
  // A scoped manager's permitted ids are passed into SQL (before LIMIT) so a
  // page of foreign rows cannot crowd out permitted search matches; the post-read
  // filter stays as the final defence for workspace-wide rows.
  const locationIds = auth.membership.role === "manager" ? auth.membership.locationScope : null;

  try {
    const rows = await studioRepository().listConversations({
      workspaceId: auth.membership.workspaceId,
      actorId: auth.membership.userId,
      locationId: locationId ?? null,
      locationIds,
      query: query !== null && query.length > 0 ? query : null,
      limit: STUDIO_CONVERSATION_PAGE,
    });
    const visible = rows.filter(row => row.workspace_id === auth.membership.workspaceId &&
      canAccessStudioLocation(auth.membership, row.location_id) &&
      (!locationId || row.location_id === null || row.location_id === locationId));
    return studioJson({ conversations: visible.map(toStudioConversation) });
  } catch {
    logFailure("conversation_list_failed");
    return studioError("unavailable");
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!conversationStudioEnabled()) return studioDisabledResponse();

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return studioError("invalid_input");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return studioError("invalid_input");
  const body = payload as Record<string, unknown>;

  const workspaceId = optionalUuid(body.workspaceId);
  const locationId = optionalUuid(body.locationId);
  if (!workspaceId || locationId === null) return studioError("invalid_input");
  let title: string | undefined;
  if (body.title !== undefined && body.title !== null) {
    if (typeof body.title !== "string") return studioError("invalid_input");
    title = body.title.trim();
    if (title.length > STUDIO_TITLE_MAX) return studioError("invalid_input");
  }

  const auth = await authorizationOrUnavailable(() => authorizeWorkspaceRequest({ id: workspaceId }));
  if (!auth) return studioError("unavailable");
  if (!auth.ok) return authFailure(auth);
  if (!matchesExpectedActor(request, auth.user.id)) return studioError("forbidden");
  if (!canAccessStudioLocation(auth.membership, locationId ?? null)) return studioError("not_found");

  try {
    const row = await studioRepository().createConversation({
      workspaceId: auth.membership.workspaceId,
      actorId: auth.membership.userId,
      locationId: locationId ?? null,
      ...(title !== undefined ? { title } : {}),
    });
    // The page shows the context rail immediately, so the created conversation
    // is returned with its workspace-scoped state (session, not cache).
    return studioJson({ conversation: toStudioConversation(row) }, 201);
  } catch (error) {
    if (error instanceof StudioLocationNotFoundError) return studioError("not_found");
    logFailure("conversation_create_failed");
    return studioError("unavailable");
  }
}
