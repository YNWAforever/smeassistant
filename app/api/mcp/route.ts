import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { authorizeMcpRequest } from "@/lib/mcp/authorize";
import { mcpServerEnabled } from "@/lib/mcp/flag";
import { json, noStore, notFound } from "@/lib/mcp/http";
import { mcpAppOrigin } from "@/lib/mcp/origin";
import { buildMcpServer } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function unauthorized(req: Request): Response {
  const origin = mcpAppOrigin();
  const presented = (req.headers.get("authorization") ?? "").trim() !== "";
  const challenge = [
    origin ? `resource_metadata="${origin}/.well-known/oauth-protected-resource"` : null,
    presented ? 'error="invalid_token"' : null,
  ].filter(Boolean).join(", ");
  return json({ error: "invalid_token" }, 401, { ...noStore, "www-authenticate": `Bearer${challenge ? ` ${challenge}` : ""}` });
}

/** Stateless Streamable HTTP MCP endpoint (spec §5): authorise, then a fresh server and transport per request. */
export async function POST(req: Request): Promise<Response> {
  if (!mcpServerEnabled()) return notFound();

  const auth = await authorizeMcpRequest(req);
  if (!auth.ok) {
    if (auth.status === 404) return notFound();
    if (auth.status === 401) return unauthorized(req);
    if (auth.status === 429) {
      return json({ error: auth.code }, 429, { ...noStore, "retry-after": String(auth.retryAfterSeconds ?? 60) });
    }
    return json({ error: auth.code }, auth.status, noStore);
  }

  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  const server = buildMcpServer(auth);
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    // The JSON response is fully built by now; release the per-request server.
    await server.close().catch(() => undefined);
  }
}

const methodNotAllowed = () => (mcpServerEnabled() ? json({ error: "method_not_allowed" }, 405, { allow: "POST" }) : notFound());

// Stateless: no SSE stream to open (GET) and no session to end (DELETE).
export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
