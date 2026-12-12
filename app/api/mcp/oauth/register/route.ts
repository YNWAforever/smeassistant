import { json, notFound, preflight } from "@/lib/mcp/http";
import { mcpServerEnabled } from "@/lib/mcp/flag";
import { validateRedirectUris } from "@/lib/mcp/oauth";
import { mcpRepository } from "@/lib/repositories/mcp";
import { enforceRateLimit, rateLimitedResponse, rateLimitUnavailableResponse } from "@/lib/security/rate-limit";
import { requestFingerprint } from "@/lib/security/request-fingerprint";

export const runtime = "nodejs";

const invalid = (error: "invalid_client_metadata" | "invalid_redirect_uri", description: string) =>
  json({ error, error_description: description }, 400);

/** RFC 7591 dynamic client registration for public (PKCE-only) clients. */
export async function POST(req: Request): Promise<Response> {
  if (!mcpServerEnabled()) return notFound();

  const decision = await enforceRateLimit({ req, scope: "mcp_register", failClosed: true });
  if (decision.unavailable) return rateLimitUnavailableResponse();
  if (!decision.allowed) return rateLimitedResponse(decision.retryAfterSeconds);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return invalid("invalid_client_metadata", "The request body must be JSON.");
  }
  const meta = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const name = typeof meta.client_name === "string" ? meta.client_name.trim() : "";
  if (name.length < 1 || name.length > 100) return invalid("invalid_client_metadata", "client_name is required (1 to 100 characters).");
  const redirects = validateRedirectUris(meta.redirect_uris);
  if (!redirects.ok) return invalid("invalid_redirect_uri", "redirect_uris must be 1 to 5 https URLs (or http loopback) without fragments or credentials.");

  let registrationIpHash: string | null = null;
  try {
    registrationIpHash = requestFingerprint(req);
  } catch {
    registrationIpHash = null;
  }
  const client = await mcpRepository().createClient({ clientName: name, redirectUris: redirects.uris, registrationIpHash });
  return json(
    { client_id: client.id, client_name: client.clientName, redirect_uris: client.redirectUris, token_endpoint_auth_method: "none" },
    201,
    { "cache-control": "no-store" },
  );
}

export async function OPTIONS(): Promise<Response> {
  return mcpServerEnabled() ? preflight() : notFound();
}
