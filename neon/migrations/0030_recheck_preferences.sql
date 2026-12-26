CREATE TABLE public.location_scan_inputs (
  location_id uuid PRIMARY KEY REFERENCES public.locations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  ig_handle text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by uuid NOT NULL REFERENCES public.app_users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.rescan_reminders (
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  schedule_id uuid NOT NULL REFERENCES public.scan_schedules(id) ON DELETE CASCADE,
  calendar text NOT NULL CHECK (calendar IN ('legacy_utc', 'Asia/Hong_Kong', 'Asia/Taipei')),
  enabled boolean NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (location_id, user_id),
  UNIQUE (schedule_id, user_id)
);

ALTER TABLE public.location_scan_inputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rescan_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.location_scan_inputs, public.rescan_reminders FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON public.location_scan_inputs, public.rescan_reminders TO sme_app_runtime;
CREATE POLICY server_application ON public.location_scan_inputs FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);
CREATE POLICY server_application ON public.rescan_reminders FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);
