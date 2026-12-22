-- Kinnso read-only MCP server: a repeated approval replaces the earlier one.
--
-- When a member approves the same AI app for the same workspace again, the
-- earlier active connection is ended with reason 'replaced', so Settings never
-- lists a connection that can no longer read. 0028 is never edited (applied
-- migrations must replay identically); this widens its ended_reason CHECK.
ALTER TABLE public.mcp_connections DROP CONSTRAINT IF EXISTS mcp_connections_ended_reason_check;
ALTER TABLE public.mcp_connections ADD CONSTRAINT mcp_connections_ended_reason_check
  CHECK (ended_reason IN ('disconnected','membership_lost','refresh_reuse','replaced'));
