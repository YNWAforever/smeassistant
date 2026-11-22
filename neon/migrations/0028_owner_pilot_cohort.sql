-- Owner weekly pilot cohort and actor/role-at-time evidence (task 32).
--
-- The pilot measures owner operators, not workspaces. An owner is enrolled once
-- per cohort even when they operate more than one shop, so the identity key is
-- (cohort, owner_user_id); owner_code is only the anonymous reporting label.
-- Contact details are deliberately absent: the operator resolves the verified
-- owner before import and this database keeps only the app user id.
--
-- Task and completion facts stay in the existing accounting tables
-- (action_runs, output_versions, deliveries). The evidence table below does not
-- duplicate those facts: it records who acted and which workspace role they
-- held at the moment the row was written. Rows written before this migration
-- have no evidence row and must be reported as role "unknown", never inferred
-- from today's workspace_members role.
--
-- Deletion graph:
--   owner/app user deleted       -> enrollment and its evidence cascade
--   workspace deleted            -> evidence cascades (pilot measurement of it)
--   action/run/version/delivery  -> evidence cascades (its source fact is gone)
--   location deleted             -> evidence location_id set null
--   actor deleted                -> evidence actor_user_id set null, role remains
CREATE TABLE IF NOT EXISTS public.owner_pilot_enrollments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cohort            text NOT NULL CHECK (cohort ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  owner_code        text NOT NULL CHECK (owner_code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$'),
  owner_user_id     uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  market            text NOT NULL CHECK (market IN ('hk','tw')),
  enrolled_at       timestamptz NOT NULL,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active','withdrawn')),
  acquisition_source text NOT NULL CHECK (acquisition_source IN ('direct','partner','unknown')),
  onboarding_help   text NOT NULL CHECK (onboarding_help IN ('none','operator','unknown')),
  ownership_claim   text NOT NULL CHECK (ownership_claim IN ('oauth_verified','staff_assigned','contact_preference','email_consent','unknown')),
  contact_channel   text NOT NULL CHECK (contact_channel IN ('whatsapp','line','phone','email','in_person','unknown')),
  experiment_order  text NOT NULL CHECK (experiment_order IN ('ordinary_first','guided_first','not_run','unknown')),
  import_batch      text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT owner_pilot_enrollments_cohort_owner_code_key UNIQUE (cohort, owner_code),
  CONSTRAINT owner_pilot_enrollments_cohort_owner_user_id_key UNIQUE (cohort, owner_user_id)
);

-- One row per (enrollment, accounting fact). A completion is a first counted
-- delivery of an approved output version; a task_started is an agent task run.
-- The unique partial indexes make the triggers idempotent if a caller replays a
-- row, without letting a second run or delivery overwrite the first evidence.
CREATE TABLE IF NOT EXISTS public.owner_pilot_actor_evidence (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id     uuid NOT NULL REFERENCES public.owner_pilot_enrollments(id) ON DELETE CASCADE,
  workspace_id      uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  location_id       uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  event             text NOT NULL CHECK (event IN ('task_started','completion')),
  action_id         uuid NOT NULL REFERENCES public.actions(id) ON DELETE CASCADE,
  action_run_id     uuid REFERENCES public.action_runs(id) ON DELETE CASCADE,
  output_version_id uuid REFERENCES public.output_versions(id) ON DELETE CASCADE,
  delivery_id       uuid REFERENCES public.deliveries(id) ON DELETE CASCADE,
  actor_user_id     uuid REFERENCES public.app_users(id) ON DELETE SET NULL,
  actor_role_at_time text NOT NULL CHECK (actor_role_at_time IN ('owner','manager','viewer','none')),
  occurred_at       timestamptz NOT NULL,
  recorded_at       timestamptz NOT NULL DEFAULT now(),
  source            text NOT NULL DEFAULT 'database_trigger' CHECK (source IN ('database_trigger','operator')),
  CONSTRAINT owner_pilot_actor_evidence_shape_check CHECK (
    (event = 'task_started' AND action_run_id IS NOT NULL AND delivery_id IS NULL AND output_version_id IS NULL)
    OR
    (event = 'completion' AND delivery_id IS NOT NULL AND output_version_id IS NOT NULL AND action_run_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS owner_pilot_actor_evidence_task_key
  ON public.owner_pilot_actor_evidence (enrollment_id, action_run_id)
  WHERE event = 'task_started';
CREATE UNIQUE INDEX IF NOT EXISTS owner_pilot_actor_evidence_completion_key
  ON public.owner_pilot_actor_evidence (enrollment_id, delivery_id)
  WHERE event = 'completion';
CREATE INDEX IF NOT EXISTS owner_pilot_actor_evidence_report_idx
  ON public.owner_pilot_actor_evidence (enrollment_id, event, occurred_at, id);
CREATE INDEX IF NOT EXISTS owner_pilot_enrollments_cohort_idx
  ON public.owner_pilot_enrollments (cohort, status, enrolled_at, id);
-- The evidence trigger runs for every delivery/run. This partial index keeps
-- the fast "is this actor an active pilot owner right now?" check cheap for
-- users who never entered the pilot.
CREATE INDEX IF NOT EXISTS owner_pilot_enrollments_owner_active_idx
  ON public.owner_pilot_enrollments (owner_user_id)
  WHERE status = 'active';

ALTER TABLE public.owner_pilot_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_pilot_actor_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.owner_pilot_enrollments FROM PUBLIC;
REVOKE ALL ON TABLE public.owner_pilot_actor_evidence FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.owner_pilot_enrollments TO sme_app_runtime;
-- Evidence is written only by the SECURITY DEFINER trigger. Runtime can read it
-- for the report but cannot forge or delete actor-role history.
GRANT SELECT ON TABLE public.owner_pilot_actor_evidence TO sme_app_runtime;
DROP POLICY IF EXISTS server_application ON public.owner_pilot_enrollments;
CREATE POLICY server_application ON public.owner_pilot_enrollments
  FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS server_application ON public.owner_pilot_actor_evidence;
CREATE POLICY server_application ON public.owner_pilot_actor_evidence
  FOR SELECT TO sme_app_runtime USING (true);

-- Capture the actor and the workspace role that actor held at the instant an
-- authenticated task run or a counted delivery was written. A manager may run
-- or approve a task while the owner exports it (or the reverse), so role is
-- read from workspace_members at this insert, never copied from the run,
-- approval or version row. Missing evidence is a reporting "unknown", not a
-- guess from the member's current role.
CREATE OR REPLACE FUNCTION public.record_owner_pilot_evidence()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor_id uuid;
  actor_role text;
  actor_location_scope uuid[];
  evidence_event text;
  evidence_action uuid;
  evidence_run uuid;
  evidence_version uuid;
  evidence_delivery uuid;
  evidence_location uuid;
  evidence_time timestamptz;
begin
  -- Resolve only the actor and the event shape first. For a non-pilot user the
  -- indexed EXISTS below returns before any workspace/member/action lookup, so
  -- ordinary business writes do not pay repeated pilot queries.
  if TG_TABLE_NAME = 'deliveries' then
    if TG_OP = 'UPDATE' then
      -- Publish accounting flips counted=false to true on UPDATE (0014).
      -- Capture only that first transition; a later counted change is not a
      -- second completion.
      if OLD.counted or not NEW.counted then
        return NEW;
      end if;
    elsif not NEW.counted then
      return NEW;
    end if;
    if NEW.created_by is null then
      return NEW;
    end if;
    actor_id := NEW.created_by;
    evidence_event := 'completion';
    evidence_run := null;
    evidence_delivery := NEW.id;
    -- For publish, verification time is the completion instant. Exported
    -- deliveries have verified_at null and keep created_at.
    evidence_time := coalesce(NEW.verified_at, NEW.created_at);
  elsif TG_TABLE_NAME = 'action_runs' then
    if NEW.requested_by is null then
      return NEW;
    end if;
    actor_id := NEW.requested_by;
    -- Assistant drafts are action_runs rows too; they are not owner tasks.
    if coalesce(NEW.input->>'source', '') = 'assistant' then
      return NEW;
    end if;
    evidence_event := 'task_started';
    evidence_action := NEW.action_id;
    evidence_run := NEW.id;
    evidence_delivery := null;
    evidence_version := null;
    evidence_time := NEW.created_at;
  else
    return NEW;
  end if;

  -- Only an active enrolment whose 30-day measurement window contains this
  -- fact can produce evidence. Retries and late writes cannot rewrite a past
  -- window, and a non-pilot user costs one indexed exists.
  if not exists (
    select 1
      from public.owner_pilot_enrollments e
     where e.owner_user_id = actor_id
       and e.status = 'active'
       and evidence_time >= e.enrolled_at
       and evidence_time < e.enrolled_at + interval '720 hours'
  ) then
    return NEW;
  end if;

  -- Demo/internal workspaces are never pilot evidence.
  if exists (
    select 1
      from public.workspaces w
     where w.id = NEW.workspace_id
       and (w.is_demo or w.is_internal)
  ) then
    return NEW;
  end if;

  if evidence_event = 'completion' then
    select v.id, v.action_id, a.location_id
      into evidence_version, evidence_action, evidence_location
      from public.output_versions v
      join public.actions a on a.id = v.action_id and a.workspace_id = v.workspace_id
     where v.id = NEW.version_id
       and v.workspace_id = NEW.workspace_id
       and v.approval_state = 'approved';
    if not found then
      return NEW;
    end if;
  else
    select a.location_id into evidence_location
      from public.actions a
     where a.id = NEW.action_id and a.workspace_id = NEW.workspace_id;
    if not found then
      return NEW;
    end if;
  end if;

  -- Capture the member row and its location scope at this instant. A scoped
  -- manager/owner qualification must be for an in-scope location; a null scope
  -- means workspace-wide.
  select wm.role, wm.location_scope
    into actor_role, actor_location_scope
    from public.workspace_members wm
   where wm.workspace_id = NEW.workspace_id
     and wm.user_id = actor_id
     and wm.accepted_at is not null
     and wm.accepted_at <= evidence_time
   order by wm.accepted_at desc, wm.id desc
   limit 1;
  actor_role := coalesce(actor_role, 'none');
  if actor_location_scope is not null
     and (evidence_location is null or not (evidence_location = any(actor_location_scope))) then
    return NEW;
  end if;

  insert into public.owner_pilot_actor_evidence (
    enrollment_id, workspace_id, location_id, event, action_id,
    action_run_id, output_version_id, delivery_id, actor_user_id,
    actor_role_at_time, occurred_at, source
  )
  select e.id, NEW.workspace_id, evidence_location, evidence_event, evidence_action,
         evidence_run, evidence_version, evidence_delivery, actor_id,
         actor_role, evidence_time, 'database_trigger'
    from public.owner_pilot_enrollments e
    join public.workspaces w on w.id = NEW.workspace_id and w.market = e.market
   where e.owner_user_id = actor_id
     and e.status = 'active'
     and evidence_time >= e.enrolled_at
     and evidence_time < e.enrolled_at + interval '720 hours'
  on conflict do nothing;

  return NEW;
exception when others then
  -- Evidence is a reporting side effect. It must never make a business
  -- delivery or task fail; the report shows the missing row as unknown.
  raise warning 'owner_pilot_evidence_failed: %', sqlerrm;
  return NEW;
end;
$function$;

DROP TRIGGER IF EXISTS owner_pilot_delivery_evidence ON public.deliveries;
CREATE TRIGGER owner_pilot_delivery_evidence
  AFTER INSERT ON public.deliveries
  FOR EACH ROW EXECUTE FUNCTION public.record_owner_pilot_evidence();

-- Existing publish accounting (0014_publish_reply) inserts a delivery with
-- counted=false and flips it to true only when the publish succeeds. This
-- second trigger captures that first transition; the function ignores every
-- later counted change so one delivery can never count twice.
DROP TRIGGER IF EXISTS owner_pilot_delivery_counted_evidence ON public.deliveries;
CREATE TRIGGER owner_pilot_delivery_counted_evidence
  AFTER UPDATE OF counted ON public.deliveries
  FOR EACH ROW EXECUTE FUNCTION public.record_owner_pilot_evidence();

DROP TRIGGER IF EXISTS owner_pilot_action_run_evidence ON public.action_runs;
CREATE TRIGGER owner_pilot_action_run_evidence
  AFTER INSERT ON public.action_runs
  FOR EACH ROW EXECUTE FUNCTION public.record_owner_pilot_evidence();

REVOKE ALL ON FUNCTION public.record_owner_pilot_evidence() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_owner_pilot_evidence() TO sme_app_runtime;
