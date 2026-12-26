CREATE TABLE public.report_summary_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid REFERENCES public.audit_jobs(id) ON DELETE SET NULL,
  workspace_id uuid REFERENCES public.workspaces(id) ON DELETE SET NULL,
  locale text NOT NULL,
  model text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  input_tokens integer,
  output_tokens integer,
  cost_usd numeric,
  CONSTRAINT report_summary_runs_locale_check CHECK (locale IN ('en', 'zh-HK', 'zh-TW')),
  CONSTRAINT report_summary_runs_usage_check
    CHECK (input_tokens >= 0 AND output_tokens >= 0 AND cost_usd >= 0)
);

CREATE INDEX report_summary_runs_started_idx ON public.report_summary_runs (started_at);
CREATE INDEX report_summary_runs_job_locale_idx ON public.report_summary_runs (job_id, locale, started_at DESC);
CREATE INDEX report_summary_runs_workspace_idx ON public.report_summary_runs (workspace_id);

ALTER TABLE public.report_summary_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.report_summary_runs FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON public.report_summary_runs TO sme_app_runtime;
CREATE POLICY server_application ON public.report_summary_runs FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);
