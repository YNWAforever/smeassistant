-- Kinnso read-only MCP server (spec 2026-12-12 §8).
--
-- OAuth 2.1 authorisation-server state for MCP clients (AI apps) and the
-- per-workspace connections a member approves. Tokens and codes are stored only
-- as SHA-256 hex hashes; the plaintext values are never persisted.
--
--   mcp_clients      dynamically registered public clients (RFC 7591)
--   mcp_connections  one approval: one member, one workspace, one client
--   mcp_auth_codes   one-time authorisation codes (60 s, PKCE S256)
--   mcp_tokens       opaque access and refresh tokens
--
-- Deletion graph: deleting a client deletes its connections; deleting a
-- workspace or an app user deletes their connections; a deleted connection
-- deletes its codes and tokens. Nothing here is audit or provenance data (the
-- audit trail lives in audit_events), so every reference cascades.
CREATE TABLE IF NOT EXISTS public.mcp_clients (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_name          text NOT NULL,
  redirect_uris        text[] NOT NULL,
  registration_ip_hash text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_used_at         timestamptz
);

CREATE TABLE IF NOT EXISTS public.mcp_connections (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id    uuid NOT NULL REFERENCES public.mcp_clients(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  scope        text NOT NULL DEFAULT 'kinnso.read',
  locale       text NOT NULL CHECK (locale IN ('en','zh-HK','zh-TW')),
  state        text NOT NULL DEFAULT 'active' CHECK (state IN ('active','ended')),
  ended_reason text CHECK (ended_reason IN ('disconnected','membership_lost','refresh_reuse')),
  ended_by     text CHECK (ended_by IN ('owner','member','system')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  CHECK (
    (state = 'active' AND ended_reason IS NULL AND ended_by IS NULL)
    OR (state = 'ended' AND ended_reason IS NOT NULL AND ended_by IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.mcp_auth_codes (
  code_hash      text PRIMARY KEY,
  connection_id  uuid NOT NULL REFERENCES public.mcp_connections(id) ON DELETE CASCADE,
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL,
  resource       text NOT NULL,
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);

CREATE TABLE IF NOT EXISTS public.mcp_tokens (
  token_hash       text PRIMARY KEY,
  connection_id    uuid NOT NULL REFERENCES public.mcp_connections(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('access','refresh')),
  expires_at       timestamptz NOT NULL,
  revoked_at       timestamptz,
  replaced_by_hash text
);

CREATE INDEX IF NOT EXISTS mcp_connections_workspace_state_idx
  ON public.mcp_connections (workspace_id, state);
CREATE INDEX IF NOT EXISTS mcp_tokens_connection_idx
  ON public.mcp_tokens (connection_id);

ALTER TABLE public.mcp_clients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mcp_clients FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_clients TO sme_app_runtime;
DROP POLICY IF EXISTS server_application ON public.mcp_clients;
CREATE POLICY server_application ON public.mcp_clients FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);

ALTER TABLE public.mcp_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mcp_connections FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_connections TO sme_app_runtime;
DROP POLICY IF EXISTS server_application ON public.mcp_connections;
CREATE POLICY server_application ON public.mcp_connections FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);

ALTER TABLE public.mcp_auth_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mcp_auth_codes FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_auth_codes TO sme_app_runtime;
DROP POLICY IF EXISTS server_application ON public.mcp_auth_codes;
CREATE POLICY server_application ON public.mcp_auth_codes FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);

ALTER TABLE public.mcp_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mcp_tokens FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_tokens TO sme_app_runtime;
DROP POLICY IF EXISTS server_application ON public.mcp_tokens;
CREATE POLICY server_application ON public.mcp_tokens FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);
