-- Record when an owner joins the weekly mail experiment. Existing assignments
-- have no recoverable assignment timestamp and retain NULL.
ALTER TABLE public.owner_pilot_enrollments
  ADD COLUMN IF NOT EXISTS email_arm_assigned_at timestamptz;
