-- Phase 21: the weekly owner task email and the pilot's email arm.
--
-- The weekly task email reuses the P3.5c transactional outbox (mail_outbox)
-- rather than adding a second queue and a second cancellation/retry path. That
-- reuse requires three additive changes to the table, none of which touches how
-- scan mail behaves today:
--
--   * job_id becomes nullable: a weekly task email is about an open action, not
--     a finished scan, so there is no audit_jobs row to point at. The
--     job-required shape is pinned by a new check constraint below, so a scan
--     kind still cannot be written without its job.
--   * dedupe_key holds the ISO week label ("2026-W47"). One owner must receive
--     at most one weekly email per week even when they operate several shops,
--     so uniqueness is per (user_id, kind, dedupe_key) across workspaces.
--   * expires_at lets a weekly row die with its week instead of the scan mail's
--     fixed 72-hour window: an email inviting work in week 47 is worthless in
--     week 48.
--
-- mail_weekly_task is the member's own opt-in (default off, matching 0010's
-- per-member rescan/regression switches). There is deliberately no workspace
-- level toggle: the weekly email is about the person's own next task, not about
-- a workspace event.
--
-- email_arm records the pilot experiment assignment once, at enrollment. It is
-- never derived at send time, so an owner who is re-imported keeps the arm they
-- were analysed under. 'not_run' is the honest value for anyone outside the
-- experiment, including every enrollment that predates this migration.
ALTER TABLE public.mail_outbox ALTER COLUMN job_id DROP NOT NULL;
ALTER TABLE public.mail_outbox ADD COLUMN IF NOT EXISTS dedupe_key text;
ALTER TABLE public.mail_outbox ADD COLUMN IF NOT EXISTS expires_at timestamptz;

ALTER TABLE public.mail_outbox DROP CONSTRAINT IF EXISTS mail_outbox_kind_check;
ALTER TABLE public.mail_outbox
  ADD CONSTRAINT mail_outbox_kind_check
  CHECK (kind IN ('rescan_complete', 'regression_alert', 'weekly_task'));

ALTER TABLE public.mail_outbox DROP CONSTRAINT IF EXISTS mail_outbox_hold_reason_check;
ALTER TABLE public.mail_outbox
  ADD CONSTRAINT mail_outbox_hold_reason_check
  CHECK (hold_reason IS NULL OR hold_reason IN (
    'mail_unapproved', 'kind_disabled', 'opted_out', 'no_address', 'not_allowlisted', 'not_member',
    -- The pilot's control arm: the member opted in, and this phase must not
    -- mail them, so the row is held and explained rather than silently dropped.
    'experiment_control'
  ));

-- A weekly row has no job and always names its week; a scan row has the job
-- and never a week key. Pinning both directions keeps a future kind from
-- quietly acquiring a shape the sender cannot render.
ALTER TABLE public.mail_outbox DROP CONSTRAINT IF EXISTS mail_outbox_job_kind_check;
ALTER TABLE public.mail_outbox
  ADD CONSTRAINT mail_outbox_job_kind_check
  CHECK ((kind = 'weekly_task') = (job_id IS NULL));

ALTER TABLE public.mail_outbox DROP CONSTRAINT IF EXISTS mail_outbox_weekly_week_check;
ALTER TABLE public.mail_outbox
  ADD CONSTRAINT mail_outbox_weekly_week_check
  CHECK ((kind = 'weekly_task') = (dedupe_key IS NOT NULL));

ALTER TABLE public.mail_outbox DROP CONSTRAINT IF EXISTS mail_outbox_weekly_expiry_check;
ALTER TABLE public.mail_outbox
  ADD CONSTRAINT mail_outbox_weekly_expiry_check
  CHECK (kind <> 'weekly_task' OR expires_at IS NOT NULL);

-- One weekly email per owner per week, whichever shop's task it names. The
-- partial predicate keeps the index empty for scan mail, whose dedupe key is
-- NULL by construction.
CREATE UNIQUE INDEX IF NOT EXISTS mail_outbox_weekly_owner_week_key
  ON public.mail_outbox (user_id, kind, dedupe_key)
  WHERE kind = 'weekly_task';

ALTER TABLE public.workspace_members
  ADD COLUMN IF NOT EXISTS mail_weekly_task boolean DEFAULT false NOT NULL;

ALTER TABLE public.owner_pilot_enrollments
  ADD COLUMN IF NOT EXISTS email_arm text DEFAULT 'not_run'::text NOT NULL;

ALTER TABLE public.owner_pilot_enrollments
  DROP CONSTRAINT IF EXISTS owner_pilot_enrollments_email_arm_check;
ALTER TABLE public.owner_pilot_enrollments
  ADD CONSTRAINT owner_pilot_enrollments_email_arm_check
  CHECK (email_arm IN ('weekly_email', 'control', 'not_run'));

CREATE INDEX IF NOT EXISTS owner_pilot_enrollments_cohort_arm_idx
  ON public.owner_pilot_enrollments (cohort, email_arm);
