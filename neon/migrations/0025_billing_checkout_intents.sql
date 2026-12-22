-- One durable checkout attempt per workspace. Never rotate an uncertain attempt
-- on a clock bucket; replacement requires current Stripe session/subscription
-- reconciliation (terminal session, or no session after an uncertain outcome).
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS stripe_subscription_id text;
CREATE UNIQUE INDEX IF NOT EXISTS workspaces_stripe_subscription_idx
  ON public.workspaces (stripe_subscription_id) WHERE stripe_subscription_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.workspace_billing_checkouts (
  workspace_id uuid PRIMARY KEY REFERENCES public.workspaces(id) ON DELETE CASCADE,
  attempt_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  checkout_params jsonb NOT NULL CHECK (jsonb_typeof(checkout_params) = 'object'),
  stripe_session_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.workspace_billing_checkouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.workspace_billing_checkouts FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workspace_billing_checkouts TO sme_app_runtime;
DROP POLICY IF EXISTS server_application ON public.workspace_billing_checkouts;
CREATE POLICY server_application ON public.workspace_billing_checkouts FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);
