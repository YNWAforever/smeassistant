-- Retried report unlocks must reflect the submission the merchant currently
-- sees, not silently reuse an earlier contact/marketing choice.
--
-- The idempotency key still owns one grant/lead. A retry carrying the same
-- normalized intent is a no-op; a changed contact or consent choice updates
-- the lead, appends new consent records (including a withdrawn opt-in), and
-- refreshes the grant's recovery address. The fingerprint contains only a
-- SHA-256 digest, never contact text.
ALTER TABLE public.report_access_grants
  ADD COLUMN IF NOT EXISTS request_fingerprint text;

CREATE OR REPLACE FUNCTION public.complete_report_unlock(p_job_id uuid, p_whatsapp text, p_email text, p_recovery_email text, p_preferred_contact_channel text, p_contact_identifier text, p_business_objective text, p_report_delivery_consent boolean, p_scan_discussion_consent boolean, p_marketing_consent boolean, p_policy_version text, p_locale text, p_token_hash text, p_idempotency_key text, p_purpose text, p_expires_at timestamp with time zone, p_anonymous_session_id text, p_event_properties jsonb)
 RETURNS TABLE(lead_id uuid, grant_id uuid, event_created boolean)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  existing_lead_id uuid;
  existing_grant_id uuid;
  existing_fingerprint text;
  attempt_fingerprint text;
  created_lead_id uuid;
  created_grant_id uuid;
  created_event_count integer := 0;
begin
  if btrim(coalesce(p_idempotency_key, '')) = '' then
    raise exception 'idempotency_key_required' using errcode = '22023';
  end if;
  if p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'token_hash_must_be_sha256_hex' using errcode = '22023';
  end if;
  if p_event_properties is null
     or jsonb_typeof(p_event_properties) <> 'object'
     or not (p_event_properties ?& array['market', 'channel', 'objective'])
     or exists (
       select 1
       from jsonb_object_keys(p_event_properties) as property_key
       where property_key not in ('market', 'channel', 'objective')
     )
     or p_event_properties->>'market' not in ('HK', 'TW')
     or jsonb_typeof(p_event_properties->'channel') <> 'string'
     or btrim(p_event_properties->>'channel') = ''
     or jsonb_typeof(p_event_properties->'objective') <> 'string'
     or btrim(p_event_properties->>'objective') = '' then
    raise exception 'analytics_event_properties_invalid' using errcode = '22023';
  end if;

  attempt_fingerprint := encode(sha256(convert_to(jsonb_build_object(
    'whatsapp', nullif(btrim(p_whatsapp), ''),
    'email', nullif(lower(btrim(p_email)), ''),
    'recovery_email', nullif(lower(btrim(p_recovery_email)), ''),
    'channel', nullif(btrim(p_preferred_contact_channel), ''),
    'contact', nullif(btrim(p_contact_identifier), ''),
    'objective', nullif(btrim(p_business_objective), ''),
    'report_delivery', p_report_delivery_consent,
    'scan_discussion', p_scan_discussion_consent,
    'marketing', p_marketing_consent,
    'policy_version', p_policy_version,
    'locale', p_locale,
    'purpose', p_purpose,
    'event', p_event_properties
  )::text, 'UTF8')), 'hex');

  perform pg_advisory_xact_lock(
    hashtextextended(p_job_id::text || ':' || p_idempotency_key, 0::bigint)
  );

  select access_grant.lead_id, access_grant.id, access_grant.request_fingerprint
    into existing_lead_id, existing_grant_id, existing_fingerprint
  from public.report_access_grants access_grant
  where access_grant.job_id = p_job_id
    and access_grant.idempotency_key = p_idempotency_key
  limit 1;

  if found then
    if existing_fingerprint is distinct from attempt_fingerprint then
      if existing_lead_id is not null then
        update public.leads
        set whatsapp = nullif(btrim(p_whatsapp), ''),
            email = nullif(lower(btrim(p_email)), ''),
            consent_bd_contact = p_scan_discussion_consent,
            preferred_contact_channel = nullif(btrim(p_preferred_contact_channel), ''),
            contact_identifier = nullif(btrim(p_contact_identifier), ''),
            business_objective = nullif(btrim(p_business_objective), '')
        where id = existing_lead_id;
        insert into public.consent_records (job_id, lead_id, consent_type, granted, policy_version, locale)
        values
          (p_job_id, existing_lead_id, 'report_delivery', p_report_delivery_consent, p_policy_version, p_locale),
          (p_job_id, existing_lead_id, 'scan_discussion', p_scan_discussion_consent, p_policy_version, p_locale),
          (p_job_id, existing_lead_id, 'marketing', p_marketing_consent, p_policy_version, p_locale);
      end if;
      update public.report_access_grants
      set email_normalized = nullif(lower(btrim(p_recovery_email)), ''),
          request_fingerprint = attempt_fingerprint
      where id = existing_grant_id;
    end if;
    return query select existing_lead_id, existing_grant_id, false;
    return;
  end if;

  insert into public.leads (
    job_id,
    whatsapp,
    email,
    consent_bd_contact,
    preferred_contact_channel,
    contact_identifier,
    business_objective
  ) values (
    p_job_id,
    nullif(btrim(p_whatsapp), ''),
    nullif(lower(btrim(p_email)), ''),
    p_scan_discussion_consent,
    nullif(btrim(p_preferred_contact_channel), ''),
    nullif(btrim(p_contact_identifier), ''),
    nullif(btrim(p_business_objective), '')
  )
  returning id into created_lead_id;

  insert into public.consent_records (job_id, lead_id, consent_type, granted, policy_version, locale)
  values
    (p_job_id, created_lead_id, 'report_delivery', p_report_delivery_consent, p_policy_version, p_locale),
    (p_job_id, created_lead_id, 'scan_discussion', p_scan_discussion_consent, p_policy_version, p_locale),
    (p_job_id, created_lead_id, 'marketing', p_marketing_consent, p_policy_version, p_locale);

  insert into public.report_access_grants (
    job_id,
    lead_id,
    token_hash,
    idempotency_key,
    purpose,
    email_normalized,
    expires_at,
    request_fingerprint
  ) values (
    p_job_id,
    created_lead_id,
    p_token_hash,
    p_idempotency_key,
    p_purpose,
    nullif(lower(btrim(p_recovery_email)), ''),
    p_expires_at,
    attempt_fingerprint
  )
  returning id into created_grant_id;

  insert into public.scan_events (
    job_id,
    anonymous_session_id,
    event_name,
    properties,
    dedupe_key
  ) values (
    p_job_id,
    p_anonymous_session_id,
    'report_unlocked',
    p_event_properties,
    encode(sha256(convert_to(p_job_id::text || ':' || p_idempotency_key, 'UTF8')), 'hex')
  )
  on conflict (job_id, anonymous_session_id, event_name, dedupe_key) do nothing;
  get diagnostics created_event_count = row_count;

  return query select created_lead_id, created_grant_id, created_event_count = 1;
end;
$function$;

REVOKE ALL ON FUNCTION public.complete_report_unlock(uuid, text, text, text, text, text, text, boolean, boolean, boolean, text, text, text, text, text, timestamp with time zone, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_report_unlock(uuid, text, text, text, text, text, text, boolean, boolean, boolean, text, text, text, text, text, timestamp with time zone, text, jsonb) TO sme_app_runtime;
