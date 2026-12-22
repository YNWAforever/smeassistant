import { json, notFound, preflight } from "@/lib/mcp/http";
import { mcpServerEnabled } from "@/lib/mcp/flag";
import { mcpAppOrigin } from "@/lib/mcp/origin";

export const runtime = "nodejs";

/** RFC 8414 authorization server metadata, served at /.well-known/oauth-authorization-server via a rewrite. */
export async function GET(): Promise<Response> {
  if (!mcpServerEnabled()) return notFound();
  const origin = mcpAppOrigin();
  if (!origin) return json({ error: "server_misconfigured" }, 503);
  return json({
    issuer: origin,
    authorization_endpoint: `${origin}/en/connect-ai`,
    token_endpoint: `${origin}/api/mcp/oauth/token`,
    registration_endpoint: `${origin}/api/mcp/oauth/register`,
    revocation_endpoint: `${origin}/api/mcp/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["kinnso.read"],
  });
}

export async function OPTIONS(): Promise<Response> {
  return mcpServerEnabled() ? preflight() : notFound();
}
