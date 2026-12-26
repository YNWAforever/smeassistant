CREATE TABLE public.reminder_occurrences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL REFERENCES public.scan_schedules(id) ON DELETE CASCADE,
  scheduled_at timestamptz NOT NULL,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending','delivered','skipped','failed')),
  skipped_periods integer NOT NULL DEFAULT 0 CHECK (skipped_periods >= 0),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error text,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (schedule_id, scheduled_at)
);

CREATE TABLE public.reminder_recipient_results (
  occurrence_id uuid NOT NULL REFERENCES public.reminder_occurrences(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  outcome text NOT NULL CHECK (outcome IN ('delivered','skipped','failed','duplicate')),
  notification_id uuid REFERENCES public.workspace_notifications(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (occurrence_id, user_id)
);

CREATE INDEX reminder_occurrences_pending_idx ON public.reminder_occurrences(created_at, id)
  WHERE outcome IN ('pending','failed');
ALTER TABLE public.reminder_occurrences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reminder_recipient_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reminder_occurrences, public.reminder_recipient_results FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON public.reminder_occurrences, public.reminder_recipient_results TO sme_app_runtime;
CREATE POLICY server_application ON public.reminder_occurrences FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);
CREATE POLICY server_application ON public.reminder_recipient_results FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);
