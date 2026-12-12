import { membershipForUser, type Membership } from "@/lib/auth";
import { mcpRepository, type McpConnection, type McpLocale, type McpRepository } from "@/lib/repositories/mcp";
import {
  RATE_LIMITS,
  consumeRateLimit,
  defaultRateLimitClient,
  rateLimitBucketKey,
  type RateLimitDecision,
} from "@/lib/security/rate-limit";
import { recordNeonEvent } from "@/lib/workspace/audit";

import { mcpServerEnabled } from "./flag";
import { endConnectionAudited, hashSecret } from "./oauth";

/** Per-request check for MCP calls (spec §5.2): bearer token, active connection, fresh membership. Rate limiting is chargeToolCall. */
export type McpToolName = "shop_summary" | "open_tasks" | "what_changed" | "weekly_brief" | "shop_facts";

export type McpAuth =
  | { ok: true; connection: McpConnection; membership: Membership; locale: McpLocale }
  | { ok: false; status: 401 | 403 | 404; code: "invalid_token" | "membership_ended" | "not_found" };

export type McpAuthorizeDeps = {
  enabled: () => boolean;
  repo: Pick<McpRepository, "findActiveToken" | "getConnection" | "endConnection" | "touchConnection" | "getClient" | "upsertHourlyRead">;
  membershipForUser: (userId: string, workspaceId: string) => Promise<Membership | null>;
  record: typeof recordNeonEvent;
};

const defaults = (): McpAuthorizeDeps => ({
  enabled: () => mcpServerEnabled(),
  repo: mcpRepository(),
  membershipForUser,
  record: recordNeonEvent,
});

const consumeRead = (connectionId: string): Promise<RateLimitDecision> =>
  consumeRateLimit({
    client: defaultRateLimitClient(),
    bucketKey: rateLimitBucketKey("mcp_read", connectionId),
    ...RATE_LIMITS.mcp_read,
  });

/**
 * Spends one mcp_read unit for one tools/call message. Fails closed: an unavailable limiter is treated as
 * over the limit, with the policy window as the wait.
 */
export async function chargeToolCall(
  connectionId: string,
  consume: (connectionId: string) => Promise<RateLimitDecision> = consumeRead,
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
  let decision: RateLimitDecision;
  try {
    decision = await consume(connectionId);
  } catch {
    return { allowed: false, retryAfterSeconds: RATE_LIMITS.mcp_read.windowSeconds };
  }
  return decision.allowed ? { allowed: true } : { allowed: false, retryAfterSeconds: decision.retryAfterSeconds };
}

const invalid = { ok: false, status: 401, code: "invalid_token" } as const;

/** Exactly `Authorization: Bearer <token>` (scheme case-insensitive, one space, no extra parts). */
function bearerToken(req: Request): string | null {
  const match = /^bearer ([^\s]+)$/i.exec(req.headers.get("authorization") ?? "");
  return match ? match[1] : null;
}

export async function authorizeMcpRequest(req: Request, deps: McpAuthorizeDeps = defaults()): Promise<McpAuth> {
  if (!deps.enabled()) return { ok: false, status: 404, code: "not_found" };

  const token = bearerToken(req);
  if (!token) return invalid;
  const row = await deps.repo.findActiveToken(hashSecret(token), "access");
  if (!row) return invalid;
  const connection = await deps.repo.getConnection(row.connectionId);
  if (!connection || connection.state !== "active") return invalid;

  // A database failure throws here on purpose: it must never read as "membership lost".
  const membership = await deps.membershipForUser(connection.userId, connection.workspaceId);
  if (!membership) {
    await endConnectionAudited(deps.repo, deps.record, connection.id, "membership_lost", "system");
    return { ok: false, status: 403, code: "membership_ended" };
  }

  return { ok: true, connection, membership, locale: connection.locale };
}

/**
 * Records one tool read in the hourly-grouped audit row and touches last_used_at. Never throws: a failed
 * record must not fail the tool call.
 */
export async function recordToolRead(
  connection: McpConnection,
  tool: McpToolName,
  locationId: string | null,
  repo: Pick<McpRepository, "getClient" | "upsertHourlyRead" | "touchConnection"> = mcpRepository(),
): Promise<void> {
  try {
    const client = await repo.getClient(connection.clientId);
    await repo.upsertHourlyRead({
      connectionId: connection.id,
      workspaceId: connection.workspaceId,
      userId: connection.userId,
      clientName: client?.clientName ?? "",
      tool,
      locationId,
    });
  } catch {
    console.error("[mcp] read not recorded", { category: "mcp_read_record_failed" });
  }
  // Independent of the audit write: last_used_at must still advance if recording fails.
  try {
    await repo.touchConnection(connection.id);
  } catch {
    console.error("[mcp] connection not touched", { category: "mcp_touch_failed" });
  }
}
