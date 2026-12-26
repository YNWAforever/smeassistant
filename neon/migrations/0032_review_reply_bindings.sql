CREATE TABLE public.review_reply_bindings (
  version_id uuid PRIMARY KEY REFERENCES public.output_versions(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES public.oauth_connections(id) ON DELETE SET NULL,
  place_id text NOT NULL CHECK (char_length(place_id) BETWEEN 1 AND 256),
  review_name text NOT NULL CHECK (char_length(review_name) BETWEEN 1 AND 300),
  review_revision text NOT NULL CHECK (char_length(review_revision) BETWEEN 1 AND 80),
  facts_revision_id uuid,
  expires_at timestamptz NOT NULL,
  created_by uuid NOT NULL REFERENCES public.app_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.review_reply_bindings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.review_reply_bindings FROM PUBLIC;
GRANT SELECT, INSERT ON public.review_reply_bindings TO sme_app_runtime;
CREATE POLICY server_application ON public.review_reply_bindings FOR ALL TO sme_app_runtime USING (true) WITH CHECK (true);

CREATE FUNCTION public.guard_managed_review_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
  IF NEW.approval_state='approved' AND OLD.approval_state IS DISTINCT FROM NEW.approval_state
     AND NEW.meta->>'review_reply_mode'='managed_single' AND (
       current_setting('app.checked_review_approval', true) IS DISTINCT FROM NEW.id::text
       OR NOT EXISTS (SELECT 1 FROM public.review_reply_bindings b
         WHERE b.version_id=NEW.id AND b.workspace_id=NEW.workspace_id
           AND b.connection_id IS NOT NULL AND b.expires_at > now())
     ) THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='review_binding_changed';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_managed_review_approval() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guard_managed_review_approval() TO sme_app_runtime;
CREATE TRIGGER managed_review_approval_guard BEFORE UPDATE OF approval_state ON public.output_versions
FOR EACH ROW EXECUTE FUNCTION public.guard_managed_review_approval();

CREATE FUNCTION public.guard_managed_review_delivery() RETURNS trigger
LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
  IF NEW.mode='publish' AND EXISTS (SELECT 1 FROM public.review_reply_bindings b WHERE b.version_id=NEW.version_id)
     AND (
       NEW.channel IS DISTINCT FROM 'google_business'
       OR current_setting('app.checked_review_publish', true) IS DISTINCT FROM NEW.version_id::text
       OR NOT EXISTS (SELECT 1 FROM public.review_reply_bindings b
         WHERE b.version_id=NEW.version_id AND b.workspace_id=NEW.workspace_id AND b.review_name=NEW.target_ref
           AND b.connection_id IS NOT NULL AND b.expires_at > now())
     ) THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='review_binding_changed';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_managed_review_delivery() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guard_managed_review_delivery() TO sme_app_runtime;
CREATE TRIGGER managed_review_delivery_guard BEFORE INSERT ON public.deliveries
FOR EACH ROW EXECUTE FUNCTION public.guard_managed_review_delivery();
