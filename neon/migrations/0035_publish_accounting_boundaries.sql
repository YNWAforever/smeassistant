-- Publishing and usage fences (24 Dec 2026).
--
-- * A pending publish reserves its uncounted delivery slot. Export and begin
--   serialize on the workspace row, then the usage row, and both count
--   approved deliveries plus still-publishing, never-counted versions.
-- * Workspace tier is read while holding the workspace row, so a first usage
--   row or a publish cannot snapshot an allowance from a superseded tier.
-- * Instagram target identity is the account receiving posts. One in-flight
--   post per account is enough; a completed post must not block the next one.
--   Google keeps its one-live-reply-per-review rule.
--
-- No table or column is added. The channel-aware target index replaces the
-- shared 0014 partial index by name, so repository constraint mapping and
-- catalog verification retain one authoritative definition.
DROP INDEX IF EXISTS public.deliveries_active_publish_target_key;
CREATE UNIQUE INDEX deliveries_active_publish_target_key
  ON public.deliveries (target_ref)
  WHERE mode = 'publish' AND (
    (channel = 'google_business' AND state IN ('publishing', 'published'))
    OR (channel = 'instagram' AND state = 'publishing')
  );

CREATE OR REPLACE FUNCTION public.begin_publish_output_version(p_version_id uuid, p_actor uuid, p_target_ref text, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v public.output_versions%rowtype;
  existing public.deliveries%rowtype;
  active_id uuid;
  ws_timezone text;
  ws_tier text;
  usage_period text;
  usage_row public.workspace_usage%rowtype;
  pending_count integer;
  delivery_id uuid;
begin
  select * into existing from public.deliveries where idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('kind', 'existing', 'delivery_id', existing.id, 'state', existing.state);
  end if;

  select * into v from public.output_versions where id = p_version_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'version_not_found';
  end if;
  perform public.offer_current_for_version(v);
  if v.approval_state <> 'approved' then
    raise exception using errcode = 'P0001', message = 'not_approved';
  end if;
  select timezone, tier into ws_timezone, ws_tier from public.workspaces where id = v.workspace_id for update;

  select id into active_id from public.deliveries
  where version_id = v.id and mode = 'publish' and state in ('publishing', 'published');
  if found then
    raise exception using errcode = 'P0001', message = 'already_publishing', detail = active_id::text;
  end if;
  if exists (
    select 1 from public.deliveries
    where target_ref = p_target_ref and mode = 'publish'
      and channel = 'google_business' and state in ('publishing', 'published')
  ) then
    raise exception using errcode = 'P0001', message = 'target_busy';
  end if;

  if v.first_exported_at is null and v.first_published_at is null then
    usage_period := to_char(now() at time zone coalesce(ws_timezone, 'Asia/Hong_Kong'), 'YYYY-MM');
    insert into public.workspace_usage (workspace_id, period, approved_deliveries, allowance)
    values (v.workspace_id, usage_period, 0, case when ws_tier = 'paid' then null else 3 end)
    on conflict (workspace_id, period) do nothing;
    select * into usage_row from public.workspace_usage
    where workspace_id = v.workspace_id and period = usage_period for update;
    select count(*)::int into pending_count
    from public.deliveries d
    join public.output_versions pv on pv.id = d.version_id and pv.workspace_id = d.workspace_id
    where d.workspace_id = v.workspace_id and d.mode = 'publish' and d.state = 'publishing'
      and pv.first_exported_at is null and pv.first_published_at is null;
    if usage_row.allowance is not null and usage_row.approved_deliveries + pending_count >= usage_row.allowance then
      raise exception using errcode = 'P0001', message = 'allowance_exceeded';
    end if;
  end if;

  insert into public.deliveries (workspace_id, version_id, mode, channel, state, counted, idempotency_key, payload, created_by, target_ref)
  values (v.workspace_id, v.id, 'publish', 'google_business', 'publishing', false, p_idempotency_key,
          jsonb_build_object('version_no', v.version_no), p_actor, p_target_ref)
  returning id into delivery_id;

  update public.output_versions set delivery_state = 'publishing' where id = v.id;
  insert into public.audit_events (workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
  values (v.workspace_id, 'user', p_actor, 'delivery.publish_started', 'delivery', delivery_id,
          jsonb_build_object('version_no', v.version_no, 'version_id', v.id, 'action_id', v.action_id,
                             'idempotency_key', p_idempotency_key));
  return jsonb_build_object('kind', 'begun', 'delivery_id', delivery_id, 'state', 'publishing');
end;
$function$;

REVOKE ALL ON FUNCTION public.begin_publish_output_version(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.begin_publish_output_version(uuid, uuid, text, text) TO sme_app_runtime;

CREATE OR REPLACE FUNCTION public.begin_publish_instagram(
  p_version_id uuid,
  p_actor uuid,
  p_target_ref text,
  p_idempotency_key text,
  p_image_url text,
  p_caption text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v public.output_versions%rowtype;
  existing public.deliveries%rowtype;
  active_id uuid;
  ws_timezone text;
  ws_tier text;
  usage_period text;
  usage_row public.workspace_usage%rowtype;
  pending_count integer;
  delivery_id uuid;
begin
  select * into existing from public.deliveries where idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('kind', 'existing', 'delivery_id', existing.id, 'state', existing.state);
  end if;
  if p_target_ref is null or btrim(p_target_ref) = '' then
    raise exception using errcode = 'P0001', message = 'target_missing';
  end if;
  if p_image_url is null or btrim(p_image_url) = '' then
    raise exception using errcode = 'P0001', message = 'invalid_image_url';
  end if;
  if p_caption is null or btrim(p_caption) = '' then
    raise exception using errcode = 'P0001', message = 'empty_caption';
  end if;

  select * into v from public.output_versions where id = p_version_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'version_not_found';
  end if;
  perform public.offer_current_for_version(v);
  if v.approval_state <> 'approved' then
    raise exception using errcode = 'P0001', message = 'not_approved';
  end if;
  select timezone, tier into ws_timezone, ws_tier from public.workspaces where id = v.workspace_id for update;

  select id into active_id from public.deliveries
  where version_id = v.id and mode = 'publish' and state in ('publishing', 'published');
  if found then
    raise exception using errcode = 'P0001', message = 'already_publishing', detail = active_id::text;
  end if;
  if exists (
    select 1 from public.deliveries
    where target_ref = p_target_ref and mode = 'publish'
      and channel = 'instagram' and state = 'publishing'
  ) then
    raise exception using errcode = 'P0001', message = 'target_busy';
  end if;

  if v.first_exported_at is null and v.first_published_at is null then
    usage_period := to_char(now() at time zone coalesce(ws_timezone, 'Asia/Hong_Kong'), 'YYYY-MM');
    insert into public.workspace_usage (workspace_id, period, approved_deliveries, allowance)
    values (v.workspace_id, usage_period, 0, case when ws_tier = 'paid' then null else 3 end)
    on conflict (workspace_id, period) do nothing;
    select * into usage_row from public.workspace_usage
    where workspace_id = v.workspace_id and period = usage_period for update;
    select count(*)::int into pending_count
    from public.deliveries d
    join public.output_versions pv on pv.id = d.version_id and pv.workspace_id = d.workspace_id
    where d.workspace_id = v.workspace_id and d.mode = 'publish' and d.state = 'publishing'
      and pv.first_exported_at is null and pv.first_published_at is null;
    if usage_row.allowance is not null and usage_row.approved_deliveries + pending_count >= usage_row.allowance then
      raise exception using errcode = 'P0001', message = 'allowance_exceeded';
    end if;
  end if;

  insert into public.deliveries (workspace_id, version_id, mode, channel, state, counted, idempotency_key, payload, created_by, target_ref)
  values (v.workspace_id, v.id, 'publish', 'instagram', 'publishing', false, p_idempotency_key,
          jsonb_build_object('version_no', v.version_no, 'image_url', p_image_url, 'caption', p_caption),
          p_actor, p_target_ref)
  returning id into delivery_id;

  update public.output_versions set delivery_state = 'publishing' where id = v.id;
  insert into public.audit_events (workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
  values (v.workspace_id, 'user', p_actor, 'delivery.publish_started', 'delivery', delivery_id,
          jsonb_build_object('version_no', v.version_no, 'version_id', v.id, 'action_id', v.action_id,
                             'idempotency_key', p_idempotency_key));
  return jsonb_build_object('kind', 'begun', 'delivery_id', delivery_id, 'state', 'publishing');
end;
$function$;

REVOKE ALL ON FUNCTION public.begin_publish_instagram(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.begin_publish_instagram(uuid, uuid, text, text, text, text) TO sme_app_runtime;

CREATE OR REPLACE FUNCTION public.export_output_version(p_version_id uuid, p_actor uuid, p_mode text, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v public.output_versions%rowtype;
  existing public.deliveries%rowtype;
  ws_timezone text;
  ws_tier text;
  usage_period text;
  usage_row public.workspace_usage%rowtype;
  first_export boolean;
  counts boolean;
  pending_count integer;
  delivery_id uuid;
begin
  if p_mode not in ('export', 'copy') then
    raise exception using errcode = 'P0001', message = 'invalid_mode';
  end if;
  select * into existing from public.deliveries where idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('kind', 'existing', 'delivery_id', existing.id, 'version_id', existing.version_id,
                              'counted', false, 'state', existing.state);
  end if;

  select * into v from public.output_versions where id = p_version_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'version_not_found';
  end if;
  perform public.offer_current_for_version(v);
  if v.approval_state <> 'approved' then
    raise exception using errcode = 'P0001', message = 'not_approved';
  end if;
  first_export := v.first_exported_at is null;
  counts := first_export and v.first_published_at is null;

  if counts then
    select timezone, tier into ws_timezone, ws_tier from public.workspaces where id = v.workspace_id for update;
    usage_period := to_char(now() at time zone coalesce(ws_timezone, 'Asia/Hong_Kong'), 'YYYY-MM');
    insert into public.workspace_usage (workspace_id, period, approved_deliveries, allowance)
    values (v.workspace_id, usage_period, 0, case when ws_tier = 'paid' then null else 3 end)
    on conflict (workspace_id, period) do nothing;
    select * into usage_row from public.workspace_usage
    where workspace_id = v.workspace_id and period = usage_period for update;
    select count(*)::int into pending_count
    from public.deliveries d
    join public.output_versions pv on pv.id = d.version_id and pv.workspace_id = d.workspace_id
    where d.workspace_id = v.workspace_id and d.mode = 'publish' and d.state = 'publishing'
      and d.version_id <> v.id
      and pv.first_exported_at is null and pv.first_published_at is null;
    if usage_row.allowance is not null and usage_row.approved_deliveries + pending_count >= usage_row.allowance then
      raise exception using errcode = 'P0001', message = 'allowance_exceeded';
    end if;
    update public.workspace_usage
    set approved_deliveries = approved_deliveries + 1
    where workspace_id = v.workspace_id and period = usage_period;
  end if;

  if first_export then
    update public.output_versions
    set first_exported_at = now(),
        delivery_state = case when v.delivery_state = 'published' then 'published' else 'exported' end
    where id = v.id;
  end if;
  insert into public.deliveries (workspace_id, version_id, mode, state, counted, idempotency_key, payload, created_by)
  values (v.workspace_id, v.id, p_mode, 'exported', counts, p_idempotency_key,
          jsonb_build_object('version_no', v.version_no), p_actor)
  returning id into delivery_id;

  insert into public.audit_events (workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
  values (v.workspace_id, 'user', p_actor,
          case when p_mode = 'copy' then 'delivery.copied' else 'delivery.exported' end,
          'delivery', delivery_id,
          jsonb_build_object('version_no', v.version_no, 'version_id', v.id, 'action_id', v.action_id,
                             'counted', counts, 'idempotency_key', p_idempotency_key));
  return jsonb_build_object('kind', 'exported', 'delivery_id', delivery_id, 'version_id', v.id,
                            'counted', counts, 'state', 'exported');
end;
$function$;

REVOKE ALL ON FUNCTION public.export_output_version(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.export_output_version(uuid, uuid, text, text) TO sme_app_runtime;

CREATE OR REPLACE FUNCTION public.finish_publish_output_version(p_delivery_id uuid, p_actor uuid, p_outcome text, p_receipt jsonb, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  d public.deliveries%rowtype;
  v public.output_versions%rowtype;
  counts boolean;
  ws_timezone text;
  ws_tier text;
  usage_period text;
begin
  select * into d from public.deliveries where id = p_delivery_id for update;
  if found and d.mode = 'publish' and d.state in ('published', 'failed') then
    return jsonb_build_object('kind', 'existing', 'state', d.state, 'counted', d.counted);
  end if;
  if not found or d.mode <> 'publish' or d.state <> 'publishing' then
    raise exception using errcode = 'P0001', message = 'delivery_not_publishing';
  end if;
  if p_outcome is null or p_outcome not in ('published', 'failed') then
    raise exception using errcode = 'P0001', message = 'invalid_outcome';
  end if;

  select * into v from public.output_versions where id = d.version_id for update;
  if p_outcome = 'published' then
    counts := v.first_exported_at is null and v.first_published_at is null;
    if counts then
      select timezone, tier into ws_timezone, ws_tier from public.workspaces where id = v.workspace_id for update;
      usage_period := to_char(now() at time zone coalesce(ws_timezone, 'Asia/Hong_Kong'), 'YYYY-MM');
      insert into public.workspace_usage (workspace_id, period, approved_deliveries, allowance)
      values (v.workspace_id, usage_period, 0, case when ws_tier = 'paid' then null else 3 end)
      on conflict (workspace_id, period) do nothing;
      update public.workspace_usage
      set approved_deliveries = approved_deliveries + 1
      where workspace_id = v.workspace_id and period = usage_period;
    end if;
    update public.deliveries
    set state = 'published', counted = counts, verified_at = now(), provider_receipt = p_receipt
    where id = d.id;
    update public.output_versions
    set first_published_at = coalesce(first_published_at, now()), delivery_state = 'published'
    where id = v.id;
    insert into public.audit_events (workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
    values (v.workspace_id, 'user', p_actor, 'delivery.published', 'delivery', d.id,
            jsonb_build_object('version_no', v.version_no, 'version_id', v.id, 'action_id', v.action_id, 'counted', counts));
    return jsonb_build_object('kind', 'finished', 'state', 'published', 'counted', counts);
  end if;

  update public.deliveries set state = 'failed', failure_reason = p_reason where id = d.id;
  update public.output_versions
  set delivery_state = case when first_exported_at is not null then 'exported' else 'export_ready' end
  where id = v.id;
  insert into public.audit_events (workspace_id, actor_type, actor_id, event, entity_type, entity_id, payload)
  values (v.workspace_id, 'user', p_actor, 'delivery.publish_failed', 'delivery', d.id,
          jsonb_build_object('version_no', v.version_no, 'version_id', v.id, 'action_id', v.action_id, 'reason', p_reason));
  return jsonb_build_object('kind', 'finished', 'state', 'failed', 'counted', false);
end;
$function$;

REVOKE ALL ON FUNCTION public.finish_publish_output_version(uuid, uuid, text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.finish_publish_output_version(uuid, uuid, text, jsonb, text) TO sme_app_runtime;
