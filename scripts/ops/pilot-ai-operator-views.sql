-- Narrow read-only interface for the isolated Preview operator.
-- The views are owned by the migration role and filter by the fixed pilot
-- prefixes before exposing rows. The application runtime receives no access.

CREATE SCHEMA IF NOT EXISTS pilot_ops;
REVOKE ALL ON SCHEMA pilot_ops FROM PUBLIC;
REVOKE ALL ON SCHEMA pilot_ops FROM sme_app_runtime;

CREATE OR REPLACE VIEW pilot_ops.pilot_ai_budget
WITH (security_barrier = true) AS
SELECT bucket_key, request_count
FROM public.rate_limit_buckets
WHERE bucket_key LIKE 'studio-preview-ai:%';

CREATE OR REPLACE VIEW pilot_ops.pilot_ai_ledger_events
WITH (security_barrier = true) AS
SELECT id, idempotency_key, event, payload, created_at
FROM public.audit_events
WHERE idempotency_key LIKE 'pilot-ai:v1:%';

REVOKE ALL ON pilot_ops.pilot_ai_budget, pilot_ops.pilot_ai_ledger_events FROM PUBLIC;
REVOKE ALL ON pilot_ops.pilot_ai_budget, pilot_ops.pilot_ai_ledger_events FROM sme_app_runtime;

-- Role creation is a one-time Neon control-plane action. Run this reviewed
-- provisioner only on the isolated Preview branch after the dedicated login
-- exists. It remains outside the shared application migration chain.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pilot_session_reader') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA pilot_ops TO pilot_session_reader';
    EXECUTE 'GRANT SELECT ON pilot_ops.pilot_ai_budget, pilot_ops.pilot_ai_ledger_events TO pilot_session_reader';
  END IF;
END
$$;
