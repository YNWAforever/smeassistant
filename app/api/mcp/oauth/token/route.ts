import { json, noStore, notFound, preflight } from "@/lib/mcp/http";
import { mcpServerEnabled } from "@/lib/mcp/flag";
import { exchangeCode, refresh } from "@/lib/mcp/oauth";
import { mcpRepository } from "@/lib/repositories/mcp";
import { enforceRateLimit, rateLimitedResponse, rateLimitUnavailableResponse } from "@/lib/security/rate-limit";
import { recordNeonEvent } from "@/lib/workspace/audit";

export const runtime = "nodejs";

const bad = (error: string, description: string) => json({ error, error_description: description }, 400, noStore);

/** RFC 6749 token endpoint (form-encoded): authorization_code with PKCE, and rotating refresh_token. */
export async function POST(req: Request): Promise<Response> {
  if (!mcpServerEnabled()) return notFound();

  const form = new URLSearchParams(await req.text());
  const clientKey = form.get("client_id") ?? "";
  // Keyed on client and source IP: several AI apps can share one egress address.
  const decision = await enforceRateLimit({ req, scope: "mcp_token", identifiers: [clientKey], failClosed: true });
  if (decision.unavailable) return rateLimitUnavailableResponse();
  if (!decision.allowed) return rateLimitedResponse(decision.retryAfterSeconds);

  const get = (key: string) => form.get(key) ?? "";
  const grant = get("grant_type");
  const clientId = get("client_id");
  const repo = mcpRepository();

  let result;
  if (grant === "authorization_code") {
    const code = get("code");
    const redirectUri = get("redirect_uri");
    const codeVerifier = get("code_verifier");
    if (!code || !clientId || !redirectUri || !codeVerifier) {
      return bad("invalid_request", "code, client_id, redirect_uri and code_verifier are required.");
    }
    result = await exchangeCode(repo, { code, clientId, redirectUri, codeVerifier, resource: form.get("resource") ?? undefined });
  } else if (grant === "refresh_token") {
    const refreshToken = get("refresh_token");
    if (!refreshToken || !clientId) return bad("invalid_request", "refresh_token and client_id are required.");
    result = await refresh(repo, { refreshToken, clientId }, recordNeonEvent);
  } else {
    return bad("unsupported_grant_type", "grant_type must be authorization_code or refresh_token.");
  }
  return "access_token" in result ? json(result, 200, noStore) : json(result, 400, noStore);
}

export async function OPTIONS(): Promise<Response> {
  return mcpServerEnabled() ? preflight() : notFound();
}
