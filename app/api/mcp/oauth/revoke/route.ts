import { notFound } from "@/lib/mcp/http";
import { mcpServerEnabled } from "@/lib/mcp/flag";
import { hashSecret } from "@/lib/mcp/oauth";
import { mcpRepository } from "@/lib/repositories/mcp";

export const runtime = "nodejs";

/**
 * RFC 7009 revocation. A token that belongs to the calling client ends its whole
 * connection (so a revoked refresh token can never later look like a replay).
 * Always answers 200 with an empty body, whether or not anything was found.
 */
export async function POST(req: Request): Promise<Response> {
  if (!mcpServerEnabled()) return notFound();

  const form = new URLSearchParams(await req.text());
  const token = form.get("token") ?? "";
  const clientId = form.get("client_id") ?? "";
  if (token && clientId) {
    const repo = mcpRepository();
    const hash = hashSecret(token);
    const found = (await repo.findActiveToken(hash, "access")) ?? (await repo.findActiveToken(hash, "refresh"));
    if (found && found.clientId === clientId) await repo.endConnection(found.connectionId, "disconnected", "member");
  }
  return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
}
