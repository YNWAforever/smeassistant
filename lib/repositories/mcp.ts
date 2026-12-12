import "server-only";
import type { Pool } from "pg";

import { getPool } from "@/lib/db/client";
import { AI_TOOL_READ_EVENT } from "@/lib/workspace/audit";

/**
 * Storage for the Kinnso read-only MCP server (spec §8): dynamically
 * registered OAuth clients, the per-workspace connections a member approves,
 * one-time authorisation codes and opaque access/refresh tokens.
 *
 * Codes and tokens are looked up by SHA-256 hex hash only; callers hash before
 * calling. Every state change that must not race (code use, refresh rotation,
 * ending a connection) is one SQL statement.
 */
export type McpLocale = "en" | "zh-HK" | "zh-TW";
export type McpEndedReason = "disconnected" | "membership_lost" | "refresh_reuse" | "replaced";
export type McpEndedBy = "owner" | "member" | "system";
export type McpTokenKind = "access" | "refresh";

export type McpClient = {
  id: string;
  clientName: string;
  redirectUris: string[];
  registrationIpHash: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
};

export type McpConnection = {
  id: string;
  clientId: string;
  userId: string;
  workspaceId: string;
  scope: string;
  locale: McpLocale;
  state: "active" | "ended";
  endedReason: McpEndedReason | null;
  endedBy: McpEndedBy | null;
  createdAt: Date;
  lastUsedAt: Date | null;
};

/** An active connection with the names a Settings list needs. */
export type McpConnectionView = McpConnection & { clientName: string; userEmail: string };

export type McpCodeRow = {
  codeHash: string;
  connectionId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  expiresAt: Date;
  usedAt: Date | null;
};

/** A live token plus the identity of the active connection it belongs to. */
export type McpTokenRow = {
  tokenHash: string;
  connectionId: string;
  kind: McpTokenKind;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedByHash: string | null;
  clientId: string;
  userId: string;
  workspaceId: string;
  locale: McpLocale;
};

export type McpRepository = ReturnType<typeof mcpRepository>;
type Executor = Pick<Pool, "query">;
type Row = Record<string, unknown>;

const clientFrom = (r: Row): McpClient => ({
  id: r.id as string,
  clientName: r.client_name as string,
  redirectUris: r.redirect_uris as string[],
  registrationIpHash: (r.registration_ip_hash as string | null) ?? null,
  createdAt: r.created_at as Date,
  lastUsedAt: (r.last_used_at as Date | null) ?? null,
});

const connectionFrom = (r: Row): McpConnection => ({
  id: r.id as string,
  clientId: r.client_id as string,
  userId: r.user_id as string,
  workspaceId: r.workspace_id as string,
  scope: r.scope as string,
  locale: r.locale as McpLocale,
  state: r.state as "active" | "ended",
  endedReason: (r.ended_reason as McpEndedReason | null) ?? null,
  endedBy: (r.ended_by as McpEndedBy | null) ?? null,
  createdAt: r.created_at as Date,
  lastUsedAt: (r.last_used_at as Date | null) ?? null,
});

const CONNECTION_COLUMNS = "id, client_id, user_id, workspace_id, scope, locale, state, ended_reason, ended_by, created_at, last_used_at";

export function mcpRepository(pool?: Executor) {
  const db = (): Executor => pool ?? getPool();
  return {
    async createClient(input: { clientName: string; redirectUris: string[]; registrationIpHash: string | null }): Promise<McpClient> {
      const { rows } = await db().query(
        `INSERT INTO public.mcp_clients (client_name, redirect_uris, registration_ip_hash)
         VALUES ($1, $2, $3) RETURNING *`,
        [input.clientName, input.redirectUris, input.registrationIpHash],
      );
      return clientFrom(rows[0]);
    },

    async getClient(id: string): Promise<McpClient | null> {
      const { rows } = await db().query("SELECT * FROM public.mcp_clients WHERE id = $1", [id]);
      return rows[0] ? clientFrom(rows[0]) : null;
    },

    async createConnection(input: { clientId: string; userId: string; workspaceId: string; locale: McpLocale }): Promise<McpConnection> {
      const { rows } = await db().query(
        `INSERT INTO public.mcp_connections (client_id, user_id, workspace_id, locale)
         VALUES ($1, $2, $3, $4) RETURNING ${CONNECTION_COLUMNS}`,
        [input.clientId, input.userId, input.workspaceId, input.locale],
      );
      return connectionFrom(rows[0]);
    },

    async getConnection(id: string): Promise<McpConnection | null> {
      const { rows } = await db().query(`SELECT ${CONNECTION_COLUMNS} FROM public.mcp_connections WHERE id = $1`, [id]);
      return rows[0] ? connectionFrom(rows[0]) : null;
    },

    /**
     * Active connections that can still read, newest first: each holds an unrevoked, unexpired access or
     * refresh token, or an unused, unexpired authorisation code (a sign-in still in progress). An active row
     * whose tokens have all lapsed is not listed. `userId` null lists every member's (for owners).
     */
    async listConnections(workspaceId: string, userId: string | null): Promise<McpConnectionView[]> {
      const { rows } = await db().query(
        `SELECT c.id, c.client_id, c.user_id, c.workspace_id, c.scope, c.locale, c.state, c.ended_reason, c.ended_by,
                c.created_at, c.last_used_at, k.client_name, u.email AS user_email
           FROM public.mcp_connections c
           JOIN public.mcp_clients k ON k.id = c.client_id
           JOIN public.app_users u ON u.id = c.user_id
          WHERE c.workspace_id = $1 AND c.state = 'active' AND ($2::uuid IS NULL OR c.user_id = $2::uuid)
            AND (EXISTS (SELECT 1 FROM public.mcp_tokens t
                          WHERE t.connection_id = c.id AND t.revoked_at IS NULL AND t.expires_at > now())
                 OR EXISTS (SELECT 1 FROM public.mcp_auth_codes a
                             WHERE a.connection_id = c.id AND a.used_at IS NULL AND a.expires_at > now()))
          ORDER BY c.created_at DESC, c.id`,
        [workspaceId, userId],
      );
      return rows.map(r => ({ ...connectionFrom(r), clientName: r.client_name as string, userEmail: r.user_email as string }));
    },

    /** Ids of the active connections one member approved for one client and workspace. */
    async activeConnectionIds(input: { clientId: string; userId: string; workspaceId: string }): Promise<string[]> {
      const { rows } = await db().query(
        `SELECT id FROM public.mcp_connections
          WHERE client_id = $1 AND user_id = $2 AND workspace_id = $3 AND state = 'active'`,
        [input.clientId, input.userId, input.workspaceId],
      );
      return rows.map(r => r.id as string);
    },

    /** Ends an active connection and deletes its codes and tokens. False when it was already ended or is unknown. */
    async endConnection(id: string, reason: McpEndedReason, by: McpEndedBy): Promise<boolean> {
      const { rows } = await db().query(
        `WITH ended AS (
           UPDATE public.mcp_connections SET state = 'ended', ended_reason = $2, ended_by = $3
            WHERE id = $1 AND state = 'active' RETURNING id
         ), codes AS (
           DELETE FROM public.mcp_auth_codes WHERE connection_id IN (SELECT id FROM ended)
         ), tokens AS (
           DELETE FROM public.mcp_tokens WHERE connection_id IN (SELECT id FROM ended)
         )
         SELECT count(*)::int AS n FROM ended`,
        [id, reason, by],
      );
      return (rows[0]?.n as number) === 1;
    },

    /** Sets last_used_at at most once per 60 seconds. */
    async touchConnection(id: string): Promise<void> {
      await db().query(
        `UPDATE public.mcp_connections SET last_used_at = now()
          WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '60 seconds')`,
        [id],
      );
    },

    /**
     * Groups AI reads into one `ai_tool.read` audit row per connection per clock hour (spec §7): updates the
     * payload of this connection's row created since the start of the hour, merging `tools` and `locations`
     * as de-duplicated arrays, else inserts one. One statement. Two concurrent first reads in the same hour may
     * both insert, leaving two rows for that hour; that is acceptable for an audit trail.
     */
    async upsertHourlyRead(input: {
      connectionId: string;
      workspaceId: string;
      userId: string;
      clientName: string;
      tool: string;
      locationId: string | null;
    }): Promise<void> {
      await db().query(
        `WITH upd AS (
           UPDATE public.audit_events SET payload = jsonb_set(jsonb_set(payload, '{tools}',
               (SELECT coalesce(jsonb_agg(DISTINCT t), '[]'::jsonb)
                  FROM jsonb_array_elements_text(coalesce(payload->'tools', '[]'::jsonb) || to_jsonb($5::text)) AS t)),
               '{locations}',
               (SELECT coalesce(jsonb_agg(DISTINCT l), '[]'::jsonb)
                  FROM jsonb_array_elements_text(coalesce(payload->'locations', '[]'::jsonb)
                       || CASE WHEN $6::text IS NULL THEN '[]'::jsonb ELSE to_jsonb($6::text) END) AS l))
            WHERE event = '${AI_TOOL_READ_EVENT}' AND workspace_id = $2::uuid
              AND payload->>'connection_id' = $1::uuid::text
              AND created_at >= date_trunc('hour', now())
            RETURNING id
         )
         INSERT INTO public.audit_events (workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
         SELECT $2::uuid, 'agent', $3::uuid, '${AI_TOOL_READ_EVENT}', 'mcp_connection', $1::uuid,
                jsonb_build_object('connection_id', $1::uuid::text, 'client_name', $4::text,
                                   'tools', jsonb_build_array($5::text),
                                   'locations', CASE WHEN $6::text IS NULL THEN '[]'::jsonb ELSE jsonb_build_array($6::text) END)
          WHERE NOT EXISTS (SELECT 1 FROM upd)`,
        [input.connectionId, input.workspaceId, input.userId, input.clientName, input.tool, input.locationId],
      );
    },

    async insertCode(row: { codeHash: string; connectionId: string; redirectUri: string; codeChallenge: string; resource: string; expiresAt: Date }): Promise<void> {
      await db().query(
        `INSERT INTO public.mcp_auth_codes (code_hash, connection_id, redirect_uri, code_challenge, resource, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [row.codeHash, row.connectionId, row.redirectUri, row.codeChallenge, row.resource, row.expiresAt],
      );
    },

    /** Atomically marks an unused, unexpired code used and returns it; null when unknown, used or expired. */
    async consumeCode(codeHash: string): Promise<McpCodeRow | null> {
      const { rows } = await db().query(
        `UPDATE public.mcp_auth_codes SET used_at = now()
          WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING *`,
        [codeHash],
      );
      const r = rows[0];
      return r
        ? {
            codeHash: r.code_hash,
            connectionId: r.connection_id,
            redirectUri: r.redirect_uri,
            codeChallenge: r.code_challenge,
            resource: r.resource,
            expiresAt: r.expires_at,
            usedAt: r.used_at,
          }
        : null;
    },

    async insertToken(row: { tokenHash: string; connectionId: string; kind: McpTokenKind; expiresAt: Date }): Promise<void> {
      await db().query(
        "INSERT INTO public.mcp_tokens (token_hash, connection_id, kind, expires_at) VALUES ($1, $2, $3, $4)",
        [row.tokenHash, row.connectionId, row.kind, row.expiresAt],
      );
    },

    /** An unrevoked, unexpired token of this kind whose connection is still active. */
    async findActiveToken(tokenHash: string, kind: McpTokenKind): Promise<McpTokenRow | null> {
      const { rows } = await db().query(
        `SELECT t.token_hash, t.connection_id, t.kind, t.expires_at, t.revoked_at, t.replaced_by_hash,
                c.client_id, c.user_id, c.workspace_id, c.locale
           FROM public.mcp_tokens t
           JOIN public.mcp_connections c ON c.id = t.connection_id AND c.state = 'active'
          WHERE t.token_hash = $1 AND t.kind = $2 AND t.revoked_at IS NULL AND t.expires_at > now()`,
        [tokenHash, kind],
      );
      const r = rows[0];
      return r
        ? {
            tokenHash: r.token_hash,
            connectionId: r.connection_id,
            kind: r.kind,
            expiresAt: r.expires_at,
            revokedAt: r.revoked_at,
            replacedByHash: r.replaced_by_hash,
            clientId: r.client_id,
            userId: r.user_id,
            workspaceId: r.workspace_id,
            locale: r.locale,
          }
        : null;
    },

    /** Identity of a refresh token that was already rotated (revoked), so a replay can end its connection. Active connections only. */
    async findRevokedRefresh(tokenHash: string): Promise<{ connectionId: string; clientId: string } | null> {
      const { rows } = await db().query(
        `SELECT t.connection_id, c.client_id
           FROM public.mcp_tokens t
           JOIN public.mcp_connections c ON c.id = t.connection_id AND c.state = 'active'
          WHERE t.token_hash = $1 AND t.kind = 'refresh' AND t.revoked_at IS NOT NULL`,
        [tokenHash],
      );
      const r = rows[0];
      return r ? { connectionId: r.connection_id as string, clientId: r.client_id as string } : null;
    },

    /**
     * Single-use rotation: one statement revokes the old refresh token only if it is still unrevoked and unexpired.
     * "reused" means the token exists but was already revoked (a replay); expired or unknown is "missing".
     */
    async rotateRefresh(oldHash: string, newHash: string): Promise<"rotated" | "reused" | "missing"> {
      const rotated = await db().query(
        `UPDATE public.mcp_tokens SET revoked_at = now(), replaced_by_hash = $2
          WHERE token_hash = $1 AND kind = 'refresh' AND revoked_at IS NULL AND expires_at > now()`,
        [oldHash, newHash],
      );
      if (rotated.rowCount === 1) return "rotated";
      const seen = await db().query(
        "SELECT 1 FROM public.mcp_tokens WHERE token_hash = $1 AND kind = 'refresh' AND revoked_at IS NOT NULL",
        [oldHash],
      );
      return seen.rowCount ? "reused" : "missing";
    },

    async revokeToken(tokenHash: string): Promise<void> {
      await db().query("UPDATE public.mcp_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [tokenHash]);
    },

    /** Removes expired codes and tokens. Revoked-but-unexpired refresh tokens stay so replay is still detected. */
    async deleteExpired(): Promise<void> {
      await db().query("DELETE FROM public.mcp_auth_codes WHERE expires_at < now()");
      await db().query("DELETE FROM public.mcp_tokens WHERE expires_at < now()");
    },
  };
}
