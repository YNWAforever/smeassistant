-- P25.4: the run-health check (ops:run-health) looks for open action runs older
-- than the reaper threshold on every alerting pass. At 1,000 owners action_runs
-- grows with history, so a partial index keeps that pass cheap instead of
-- scanning completed runs. The superset action_runs_created_idx remains for
-- history reads. Additive only; verified on a disposable DB before any hosted
-- application.
CREATE INDEX IF NOT EXISTS action_runs_open_idx
  ON public.action_runs (created_at)
  WHERE state IN ('queued', 'running');
