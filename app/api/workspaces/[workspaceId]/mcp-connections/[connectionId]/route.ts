import { NextResponse } from "next/server";

import { authorizeWorkspaceRequest } from "@/lib/auth";
import { mcpServerEnabled } from "@/lib/mcp/flag";
import { mcpRepository } from "@/lib/repositories/mcp";
import { ipHashFor, recordNeonEvent } from "@/lib/workspace/audit";

/**
 * DELETE /api/workspaces/[workspaceId]/mcp-connections/[connectionId] → { ok: true }
 *
 * Disconnects one AI app (spec §6). Any member may end their own connection;
 * the owner may end anyone's. Flag off, unknown, already ended or another
 * workspace's connection all answer 404 (no existence oracle). Ending deletes
 * the connection's tokens and pending codes inside `endConnection`.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(req: Request, { params }: { params: Promise<{ workspaceId: string; connectionId: string }> }) {
  if (!mcpServerEnabled()) return NextResponse.json({ error: "not found" }, { status: 404 });
  const { workspaceId, connectionId } = await params;
  if (!UUID_RE.test(workspaceId) || !UUID_RE.test(connectionId)) return NextResponse.json({ error: "not found" }, { status: 404 });

  const auth = await authorizeWorkspaceRequest({ id: workspaceId });
  if (!auth.ok) return NextResponse.json({ error: auth.code }, { status: auth.status });

  const repo = mcpRepository();
  try {
    // Active connections of this workspace only: a foreign or ended id matches nothing.
    const connection = (await repo.listConnections(workspaceId, null)).find((c) => c.id === connectionId);
    if (!connection) return NextResponse.json({ error: "not found" }, { status: 404 });
    const isOwner = auth.membership.role === "owner";
    const isMine = connection.userId === auth.user.id;
    if (!isOwner && !isMine) return NextResponse.json({ error: "forbidden" }, { status: 403 });

    const by = isOwner && !isMine ? "owner" : "member";
    if (await repo.endConnection(connectionId, "disconnected", by)) {
      await recordNeonEvent({
        workspaceId,
        actorType: "user",
        actorId: auth.user.id,
        event: "ai_connection.revoked",
        entityType: "mcp_connection",
        entityId: connectionId,
        locale: connection.locale,
        ipHash: ipHashFor(req) ?? undefined,
        payload: { by, reason: "disconnected", client_name: connection.clientName },
      });
    }
  } catch {
    console.error("[mcp] disconnect failed");
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}
