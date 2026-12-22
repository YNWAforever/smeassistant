import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { authorizeMcpRequest, chargeToolCall } from "@/lib/mcp/authorize";
import { mcpServerEnabled } from "@/lib/mcp/flag";
import { json, mcpPreflight, noStore, notFound, withMcpCors } from "@/lib/mcp/http";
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

const rpcError = (status: number, code: number, message: string): Response =>
  json({ jsonrpc: "2.0", error: { code, message }, id: null }, status, noStore);

/** Stateless Streamable HTTP MCP endpoint (spec §5): authorise, then a fresh server and transport per request. */
export async function POST(req: Request): Promise<Response> {
  if (!mcpServerEnabled()) return notFound();
  return withMcpCors(await handle(req));
}

/** Browser-based MCP clients send a preflight before the authenticated JSON POST. */
export async function OPTIONS(): Promise<Response> {
  return mcpServerEnabled() ? mcpPreflight() : notFound();
}

async function handle(req: Request): Promise<Response> {
  const auth = await authorizeMcpRequest(req);
  if (!auth.ok) {
    if (auth.status === 404) return notFound();
    if (auth.status === 401) return unauthorized(req);
    return json({ error: auth.code }, auth.status, noStore);
  }

  // Read the body here: batches are refused, and only a tools/call message spends a rate-limit unit.
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(await req.text());
  } catch {
    return rpcError(400, -32700, "Parse error");
  }
  if (Array.isArray(parsedBody)) return rpcError(400, -32600, "Batch requests are not supported");

  // Only a tool call spends a read unit; initialize, tools/list and notifications are free.
  const method = parsedBody && typeof parsedBody === "object" ? (parsedBody as { method?: unknown }).method : undefined;
  if (method === "tools/call") {
    const charge = await chargeToolCall(auth.connection.id);
    if (!charge.allowed) {
      return json({ error: "rate_limited" }, 429, { ...noStore, "retry-after": String(charge.retryAfterSeconds) });
    }
  }

  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  const server = buildMcpServer(auth);
  await server.connect(transport);
  try {
    return await transport.handleRequest(req, { parsedBody });
  } finally {
    // The JSON response is fully built by now; release the per-request server.
    await server.close().catch(() => undefined);
  }
}

const methodNotAllowed = () => (mcpServerEnabled() ? withMcpCors(json({ error: "method_not_allowed" }, 405, { ...noStore, allow: "POST, OPTIONS" })) : notFound());

// Stateless: no SSE stream to open (GET) and no session to end (DELETE).
export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
