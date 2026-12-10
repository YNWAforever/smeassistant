import { authorizeWorkspaceRequest, inLocationScope } from "@/lib/auth";
import { getPool } from "@/lib/db/client";
import { studioRepository } from "@/lib/repositories/studio";
import { authorizationOrUnavailable } from "@/lib/security/authorization-boundary";
import { enforceRateLimit, rateLimitedResponse } from "@/lib/security/rate-limit";
import { conversationStudioEnabled } from "@/lib/studio/flag";
import { requestStudioTurnCancel } from "@/lib/studio/turn-cancel";
import { authFailure, optionalUuid, studioDisabledResponse, studioError, studioJson } from "../../../../_shared/studio-route";

/**
 * POST /api/studio/conversations/[conversationId]/messages/cancel — Stop.
 *
 * Body `{ workspaceId, turnId }`. Checked like the messages route: flag →
 * body → membership → rate limit → conversation access (404 when missing or
 * foreign, 403 for a read-only member) → location scope. Then it signals the
 * running turn (see `lib/studio/turn-cancel.ts`) and waits briefly for it to
 * let go of the conversation's turn lock:
 *   200 `{ status: "ended" }`   no turn holds the lock now; read the thread.
 *   202 `{ status: "pending" }` signalled, still closing; check again later.
 *
 * The turn acts only on a signal that names its own conversation and the
 * person who started it, so this route can never stop a teammate's reply. It
 * changes no data itself: the turn records what was stopped, in its own audit
 * row, and spends nothing further on the model.
 */
export const maxDuration = 15;
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ conversationId: string }> },
): Promise<Response> {
  if (!conversationStudioEnabled()) return studioDisabledResponse();

  const { conversationId: rawId } = await params;
  const conversationId = optionalUuid(rawId);
  if (!conversationId) return studioError("invalid_input");

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return studioError("invalid_input");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return studioError("invalid_input");
  const body = payload as Record<string, unknown>;
  const workspaceId = optionalUuid(body.workspaceId);
  const turnId = optionalUuid(body.turnId);
  if (!workspaceId || !turnId) return studioError("invalid_input");

  const auth = await authorizationOrUnavailable(() => authorizeWorkspaceRequest({ id: workspaceId }));
  if (!auth) return studioError("unavailable");
  if (!auth.ok) return authFailure(auth);
  const membership = auth.membership;

  const decision = await enforceRateLimit({ req: request, scope: "studio_cancel", identifiers: [membership.userId], failClosed: true });
  if (!decision.allowed) return rateLimitedResponse(decision.retryAfterSeconds);

  try {
    const conversation = await studioRepository().getConversation({ workspaceId: membership.workspaceId, actorId: membership.userId, conversationId });
    if (!conversation || conversation.workspace_id !== membership.workspaceId) return studioError("not_found");
    if (conversation.location_id && !inLocationScope(membership, conversation.location_id)) return studioError("not_found");
    // A read-only member cannot start a turn, so there is none of theirs to stop.
    if (conversation.access_role === "viewer") return studioError("forbidden");

    const pool = getPool();
    const status = await requestStudioTurnCancel(
      { conversationId, actorId: membership.userId, turnId },
      { db: { query: (sql, values) => pool.query(sql, values) } },
    );
    // Content-free: no identifiers, only the outcome.
    console.log("[api/studio/messages/cancel] requested", { status });
    return studioJson({ status }, status === "ended" ? 200 : 202);
  } catch {
    console.error("[api/studio/messages/cancel] failed", { category: "cancel_failed" });
    return studioError("unavailable");
  }
}
