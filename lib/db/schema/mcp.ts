// Kinnso MCP server state (neon/migrations/0028_mcp_server.sql, 0029_mcp_connection_replaced.sql).
// The migration is authoritative for defaults, checks, grants and RLS; this
// schema mirrors its columns, constraints, indexes and policy so db:types and
// the missing-columns report stay byte-consistent with the SQL.
import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  check,
  foreignKey,
  index,
  pgPolicy,
  primaryKey,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { appUsers } from "./identity";
import { workspaces } from "./business";

const policy = () => pgPolicy("server_application", { for: "all", to: "sme_app_runtime", using: sql`true`, withCheck: sql`true` });

export const mcpClients = pgTable("mcp_clients", {
  id: uuid("id").notNull().default(sql.raw("gen_random_uuid()")),
  clientName: text("client_name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  registrationIpHash: text("registration_ip_hash"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().default(sql.raw("now()")),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "string" }),
}, t => [
  primaryKey({ name: "mcp_clients_pkey", columns: [t.id] }),
  policy(),
]).enableRLS();

export const mcpConnections = pgTable("mcp_connections", {
  id: uuid("id").notNull().default(sql.raw("gen_random_uuid()")),
  clientId: uuid("client_id").notNull(),
  userId: uuid("user_id").notNull(),
  workspaceId: uuid("workspace_id").notNull(),
  scope: text("scope").notNull().default(sql.raw("'kinnso.read'::text")),
  locale: text("locale").notNull(),
  state: text("state").notNull().default(sql.raw("'active'::text")),
  endedReason: text("ended_reason"),
  endedBy: text("ended_by"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().default(sql.raw("now()")),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "string" }),
}, t => [
  check("mcp_connections_locale_check", sql.raw("(locale = ANY (ARRAY['en'::text, 'zh-HK'::text, 'zh-TW'::text]))")),
  check("mcp_connections_state_check", sql.raw("(state = ANY (ARRAY['active'::text, 'ended'::text]))")),
  check("mcp_connections_ended_reason_check", sql.raw("(ended_reason = ANY (ARRAY['disconnected'::text, 'membership_lost'::text, 'refresh_reuse'::text, 'replaced'::text]))")),
  check("mcp_connections_ended_by_check", sql.raw("(ended_by = ANY (ARRAY['owner'::text, 'member'::text, 'system'::text]))")),
  check("mcp_connections_check", sql.raw("(((state = 'active'::text) AND (ended_reason IS NULL) AND (ended_by IS NULL)) OR ((state = 'ended'::text) AND (ended_reason IS NOT NULL) AND (ended_by IS NOT NULL)))")),
  foreignKey({ name: "mcp_connections_client_id_fkey", columns: [t.clientId], foreignColumns: [((): AnyPgColumn => mcpClients.id)()] }).onDelete("cascade"),
  foreignKey({ name: "mcp_connections_user_id_fkey", columns: [t.userId], foreignColumns: [((): AnyPgColumn => appUsers.id)()] }).onDelete("cascade"),
  foreignKey({ name: "mcp_connections_workspace_id_fkey", columns: [t.workspaceId], foreignColumns: [((): AnyPgColumn => workspaces.id)()] }).onDelete("cascade"),
  primaryKey({ name: "mcp_connections_pkey", columns: [t.id] }),
  index("mcp_connections_workspace_state_idx").using("btree", sql.raw("workspace_id, state")),
  policy(),
]).enableRLS();

export const mcpAuthCodes = pgTable("mcp_auth_codes", {
  codeHash: text("code_hash").notNull(),
  connectionId: uuid("connection_id").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  resource: text("resource").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true, mode: "string" }),
}, t => [
  foreignKey({ name: "mcp_auth_codes_connection_id_fkey", columns: [t.connectionId], foreignColumns: [((): AnyPgColumn => mcpConnections.id)()] }).onDelete("cascade"),
  primaryKey({ name: "mcp_auth_codes_pkey", columns: [t.codeHash] }),
  policy(),
]).enableRLS();

export const mcpTokens = pgTable("mcp_tokens", {
  tokenHash: text("token_hash").notNull(),
  connectionId: uuid("connection_id").notNull(),
  kind: text("kind").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "string" }),
  replacedByHash: text("replaced_by_hash"),
}, t => [
  check("mcp_tokens_kind_check", sql.raw("(kind = ANY (ARRAY['access'::text, 'refresh'::text]))")),
  foreignKey({ name: "mcp_tokens_connection_id_fkey", columns: [t.connectionId], foreignColumns: [((): AnyPgColumn => mcpConnections.id)()] }).onDelete("cascade"),
  primaryKey({ name: "mcp_tokens_pkey", columns: [t.tokenHash] }),
  index("mcp_tokens_connection_idx").using("btree", sql.raw("connection_id")),
  policy(),
]).enableRLS();
