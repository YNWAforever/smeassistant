import { NextResponse } from "next/server";

/** Shared HTTP helpers for the OAuth and discovery routes. Wide-open CORS, no credentials: some browser-based MCP clients need it. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization",
} as const;

export const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404 });

export function preflight(): Response {
  return new Response(null, { status: 204, headers: { ...CORS, "access-control-max-age": "86400" } });
}

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return NextResponse.json(body, { status, headers: { ...CORS, ...extra } });
}

/** CORS for /api/mcp: the MCP request headers browsers must be allowed to send, and the ones they must be allowed to read. */
const MCP_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization, accept, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version, www-authenticate, retry-after",
} as const;

export function mcpPreflight(): Response {
  return new Response(null, { status: 204, headers: { ...MCP_CORS, "access-control-max-age": "86400" } });
}

/** Adds the /api/mcp CORS headers to any response, including ones built by the SDK transport. */
export function withMcpCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [name, value] of Object.entries(MCP_CORS)) headers.set(name, value);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export const noStore = { "cache-control": "no-store" } as const;
