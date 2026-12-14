import type { McpClient } from "@/lib/repositories/mcp";

import { mcpAppOrigin } from "./origin";
import { MCP_RESOURCE_PATH } from "./oauth";

/** The one scope the read-only Kinnso MCP server grants. */
export const MCP_SCOPE = "kinnso.read";

export type AuthorizeParams = {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  /** Always the canonical resource URL, even when the client omitted it. */
  resource: string;
};

export type AuthorizeError = "unsupported_response_type" | "invalid_request" | "invalid_scope" | "invalid_target";

export type AuthorizeValidation =
  | { ok: true; params: AuthorizeParams }
  /** redirectable=false: the client or redirect_uri is untrusted, so show an error and never redirect. */
  | { ok: false; redirectable: false; error: "invalid_client" | "invalid_redirect_uri" }
  | { ok: false; redirectable: true; error: AuthorizeError; redirectUri: string; state: string };

type Query = Record<string, string | string[] | undefined> | URLSearchParams;

function read(query: Query, key: string): string | undefined {
  if (query instanceof URLSearchParams) return query.get(key) ?? undefined;
  const v = query[key];
  return Array.isArray(v) ? v[0] : v;
}

/** Shared by the consent page and the authorize route, so the route never trusts the page. */
export function validateAuthorizeRequest(query: Query, client: McpClient | null): AuthorizeValidation {
  const clientId = read(query, "client_id") ?? "";
  const redirectUri = read(query, "redirect_uri") ?? "";
  if (!client || client.id !== clientId) return { ok: false, redirectable: false, error: "invalid_client" };
  if (!client.redirectUris.includes(redirectUri)) return { ok: false, redirectable: false, error: "invalid_redirect_uri" };

  const state = read(query, "state") ?? "";
  const fail = (error: AuthorizeError): AuthorizeValidation => ({ ok: false, redirectable: true, error, redirectUri, state });

  if (read(query, "response_type") !== "code") return fail("unsupported_response_type");
  const codeChallenge = read(query, "code_challenge") ?? "";
  if (!codeChallenge || read(query, "code_challenge_method") !== "S256") return fail("invalid_request");
  const scope = read(query, "scope");
  if (scope !== undefined && scope !== MCP_SCOPE) return fail("invalid_scope");

  const origin = mcpAppOrigin();
  if (!origin) return fail("invalid_request");
  const canonical = `${origin}${MCP_RESOURCE_PATH}`;
  const resource = read(query, "resource");
  if (resource !== undefined && resource !== "" && resource !== canonical) return fail("invalid_target");

  return { ok: true, params: { clientId, redirectUri, state, codeChallenge, resource: canonical } };
}

/** redirect_uri with the given parameters added, keeping any query it already carries. */
export function redirectWith(redirectUri: string, params: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== "") url.searchParams.set(k, v);
  return url.toString();
}
