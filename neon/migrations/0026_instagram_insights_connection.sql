-- Instagram insights connection fencing (pre-launch audit finding 7, 2026-11-20).
--
-- Every insight observation belongs to one connection generation: the
-- `oauth_connections` row whose credential produced it. A reconnect revokes the
-- previous generation and installs a new one; without this column, a pull that
-- started under the old credential could commit after the reconnect, and reads
-- keyed only by workspace_id would show two accounts' numbers in one Results
-- page. Rows now carry their generation, reads require the active generation,
-- and cleanup deletes only observations of revoked generations (never the
-- replacement's fresh rows).
--
-- The column is nullable on purpose: this migration can run over an existing
-- table, and observations written before it have no recoverable generation.
-- They are never shown (readers require a non-null generation equal to the
-- active connection) and retention removes them. The application always writes
-- a generation, so a NULL here is evidence of a pre-0026 row, not a live one.
--
-- Deletion graph: deleting the connection row deletes its observations
-- (the observations belong to that credential); deleting the workspace already
-- cascades through instagram_insights.workspace_id (0024).
ALTER TABLE public.instagram_insights
  ADD COLUMN IF NOT EXISTS connection_id uuid REFERENCES public.oauth_connections(id) ON DELETE CASCADE;

-- Reads take the newest observation per (scope, media_ref, metric) inside one
-- active generation; cleanup joins by connection_id. Both use this prefix.
CREATE INDEX IF NOT EXISTS instagram_insights_connection_idx
  ON public.instagram_insights (workspace_id, connection_id, observed_at DESC, id DESC);
