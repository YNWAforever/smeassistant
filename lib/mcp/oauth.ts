import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { McpEndedBy, McpEndedReason, McpRepository } from "@/lib/repositories/mcp";
import type { AuditEventInput } from "@/lib/workspace/audit";

/** OAuth core for the Kinnso MCP server: secrets, redirect checks, PKCE, code exchange and refresh rotation. No HTTP here. */
export const MCP_RESOURCE_PATH = "/api/mcp";

const CODE_TTL_MS = 60_000;
const ACCESS_TTL_S = 3600;
const REFRESH_TTL_MS = 30 * 24 * 3600_000;
const MAX_REDIRECT_URIS = 5;

export type OAuthRepository = Pick<
  McpRepository,
  | "insertCode"
  | "consumeCode"
  | "getConnection"
  | "insertToken"
  | "findActiveToken"
  | "findRevokedRefresh"
  | "rotateRefresh"
  | "endConnection"
  | "getClient"
  | "deleteExpired"
>;

/** Audit writer (recordNeonEvent in production), injected so tests can assert what is recorded. */
export type AuditRecorder = (input: AuditEventInput) => Promise<void>;

export type TokenResult = {
  access_token: string;
  token_type: "Bearer";
  expires_in: 3600;
  refresh_token: string;
  scope: "kinnso.read";
};

export type OAuthError = {
  error: "invalid_grant" | "invalid_request" | "invalid_client";
  error_description: string;
};

export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** 32 random bytes, base64url. Stored only as hashSecret(). */
export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function validateRedirectUris(
  uris: unknown,
): { ok: true; uris: string[] } | { ok: false; error: "invalid_redirect_uri" } {
  const fail = { ok: false, error: "invalid_redirect_uri" } as const;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > MAX_REDIRECT_URIS) return fail;
  for (const u of uris) {
    if (typeof u !== "string") return fail;
    let url: URL;
    try {
      url = new URL(u);
    } catch {
      return fail;
    }
    if (url.hash || url.username || url.password) return fail;
    const loopback = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
    if (url.protocol !== "https:" && !loopback) return fail;
  }
  return { ok: true, uris: uris as string[] };
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (verifier.length < 43 || verifier.length > 128 || !/^[A-Za-z0-9._~-]+$/.test(verifier)) return false;
  const expected = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const given = Buffer.from(challenge);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export async function issueCode(
  repo: OAuthRepository,
  input: { connectionId: string; redirectUri: string; codeChallenge: string; resource: string; now?: Date },
): Promise<string> {
  const now = input.now ?? new Date();
  const code = newSecret();
  await repo.insertCode({
    codeHash: hashSecret(code),
    connectionId: input.connectionId,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    resource: input.resource,
    expiresAt: new Date(now.getTime() + CODE_TTL_MS),
  });
  await repo.deleteExpired();
  return code;
}

/**
 * Ends an active connection and, only when this call ended it, records one `ai_connection.revoked` event
 * against the connection's workspace and member. A lookup or audit failure after the end is logged, never
 * thrown: the connection is already ended and the caller's answer must not change.
 */
export async function endConnectionAudited(
  repo: Pick<McpRepository, "endConnection" | "getConnection" | "getClient">,
  record: AuditRecorder,
  connectionId: string,
  reason: McpEndedReason,
  by: McpEndedBy,
): Promise<boolean> {
  if (!(await repo.endConnection(connectionId, reason, by))) return false;
  try {
    const connection = await repo.getConnection(connectionId);
    if (!connection) return true;
    const client = await repo.getClient(connection.clientId);
    await record({
      workspaceId: connection.workspaceId,
      actorType: by === "system" ? "system" : "user",
      actorId: connection.userId,
      event: "ai_connection.revoked",
      entityType: "mcp_connection",
      entityId: connection.id,
      locale: connection.locale,
      payload: { by, reason, client_name: client?.clientName ?? "" },
    });
  } catch {
    console.error("[mcp] revoked event not recorded", { category: "mcp_revoked_audit_failed" });
  }
  return true;
}

const grantError = (description: string): OAuthError => ({ error: "invalid_grant", error_description: description });

async function mintTokens(repo: OAuthRepository, connectionId: string, now: Date): Promise<TokenResult> {
  const access = newSecret();
  const refreshToken = newSecret();
  await repo.insertToken({
    tokenHash: hashSecret(access),
    connectionId,
    kind: "access",
    expiresAt: new Date(now.getTime() + ACCESS_TTL_S * 1000),
  });
  await repo.insertToken({
    tokenHash: hashSecret(refreshToken),
    connectionId,
    kind: "refresh",
    expiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
  });
  await repo.deleteExpired();
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refreshToken, scope: "kinnso.read" };
}

export async function exchangeCode(
  repo: OAuthRepository,
  input: { code: string; clientId: string; redirectUri: string; codeVerifier: string; resource?: string; now?: Date },
): Promise<TokenResult | OAuthError> {
  const now = input.now ?? new Date();
  // Consuming first burns the code even when a later check fails, so a code can never be retried.
  const code = await repo.consumeCode(hashSecret(input.code));
  if (!code) return grantError("The authorization code is invalid, expired or already used.");
  const connection = await repo.getConnection(code.connectionId);
  if (!connection || connection.state !== "active" || connection.clientId !== input.clientId) {
    return grantError("The authorization code was not issued to this client.");
  }
  if (code.redirectUri !== input.redirectUri) return grantError("redirect_uri does not match the authorization request.");
  if (input.resource !== undefined && input.resource !== code.resource) return grantError("resource does not match the authorization request.");
  if (!verifyPkceS256(input.codeVerifier, code.codeChallenge)) return grantError("PKCE verification failed.");
  return mintTokens(repo, connection.id, now);
}

export async function refresh(
  repo: OAuthRepository,
  input: { refreshToken: string; clientId: string; now?: Date },
  record: AuditRecorder,
): Promise<TokenResult | OAuthError> {
  const now = input.now ?? new Date();
  const oldHash = hashSecret(input.refreshToken);
  const invalid = grantError("The refresh token is invalid, expired or already used.");

  const active = await repo.findActiveToken(oldHash, "refresh");
  if (!active) {
    // An already-rotated token presented again is a replay: end that connection (only for the client it belongs to).
    const replayed = await repo.findRevokedRefresh(oldHash);
    if (replayed && replayed.clientId === input.clientId) {
      await endConnectionAudited(repo, record, replayed.connectionId, "refresh_reuse", "system");
    }
    return invalid;
  }
  if (active.clientId !== input.clientId) return invalid;

  const next = newSecret();
  const outcome = await repo.rotateRefresh(oldHash, hashSecret(next));
  if (outcome === "reused") {
    // Lost a race against another use of the same token: treat as replay.
    await endConnectionAudited(repo, record, active.connectionId, "refresh_reuse", "system");
    return invalid;
  }
  if (outcome === "missing") return invalid;

  // If the process dies between rotate and the inserts below, the client holds no valid refresh token and
  // simply re-authorises. That is accepted; the alternative (insert first) would allow two live refresh tokens.
  const access = newSecret();
  await repo.insertToken({
    tokenHash: hashSecret(access),
    connectionId: active.connectionId,
    kind: "access",
    expiresAt: new Date(now.getTime() + ACCESS_TTL_S * 1000),
  });
  await repo.insertToken({
    tokenHash: hashSecret(next),
    connectionId: active.connectionId,
    kind: "refresh",
    expiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
  });
  await repo.deleteExpired();
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: next, scope: "kinnso.read" };
}
