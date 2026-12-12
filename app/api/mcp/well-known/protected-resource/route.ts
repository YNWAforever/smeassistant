import { json, notFound, preflight } from "@/lib/mcp/http";
import { mcpServerEnabled } from "@/lib/mcp/flag";
import { mcpAppOrigin } from "@/lib/mcp/origin";
import { MCP_RESOURCE_PATH } from "@/lib/mcp/oauth";

export const runtime = "nodejs";

/** RFC 9728 protected resource metadata, served at /.well-known/oauth-protected-resource via a rewrite. */
export async function GET(): Promise<Response> {
  if (!mcpServerEnabled()) return notFound();
  const origin = mcpAppOrigin();
  if (!origin) return json({ error: "server_misconfigured" }, 503);
  return json({
    resource: `${origin}${MCP_RESOURCE_PATH}`,
    authorization_servers: [origin],
    scopes_supported: ["kinnso.read"],
  });
}

export async function OPTIONS(): Promise<Response> {
  return mcpServerEnabled() ? preflight() : notFound();
}
