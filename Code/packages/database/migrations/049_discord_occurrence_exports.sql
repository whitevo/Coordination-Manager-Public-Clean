-- The empty key is the original saved occurrence (including pre-049 exports).
ALTER TABLE public.discord_event_exports ADD COLUMN IF NOT EXISTS occurrence_key text NOT NULL DEFAULT '';
ALTER TABLE public.discord_event_exports DROP CONSTRAINT IF EXISTS discord_event_exports_source_kind_source_event_id_guild_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS discord_event_exports_occurrence_idx
  ON public.discord_event_exports(source_kind, source_event_id, guild_id, occurrence_key);

-- Keep Discord identity stable if a description edit detaches an occurrence
-- or splits a series. Clients must not be able to supply this mapping.
CREATE TABLE IF NOT EXISTS public.discord_event_origins (
  event_id uuid PRIMARY KEY REFERENCES public.user_events(id) ON DELETE CASCADE,
  root_id uuid NOT NULL,
  root_start timestamptz NOT NULL
);
ALTER TABLE public.discord_event_origins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_event_origins FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.discord_event_origins TO service_role;
DROP POLICY IF EXISTS "Deny direct Discord origin access" ON public.discord_event_origins;
CREATE POLICY "Deny direct Discord origin access" ON public.discord_event_origins FOR ALL USING (false) WITH CHECK (false);

CREATE OR REPLACE FUNCTION public.save_discord_event_description(
  p_user uuid, p_event uuid, p_version timestamptz, p_description text,
  p_start timestamptz, p_previous jsonb, p_next jsonb, p_single boolean, p_keep_public boolean
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  original public.user_events%ROWTYPE;
  new_id uuid;
  origin public.discord_event_origins%ROWTYPE;
BEGIN
  SELECT * INTO STRICT original FROM public.user_events
    WHERE id = p_event AND user_id = p_user FOR UPDATE;
  IF original.updated_at IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'Event changed while editing' USING ERRCODE = '40001';
  END IF;
  IF p_previous IS NULL THEN
    UPDATE public.user_events SET description = p_description, updated_at = clock_timestamp() WHERE id = original.id;
    RETURN original.id;
  END IF;
  UPDATE public.user_events SET recurrence_rule = p_previous, updated_at = clock_timestamp() WHERE id = original.id;
  INSERT INTO public.user_events(user_id, source_type, source_id, title, description, meeting_link, location,
    start_time, end_time, is_public, category_ids, recurrence_rule, series_id, original_start_time)
    VALUES (p_user, original.source_type, original.source_id, original.title, p_description, original.meeting_link, original.location,
      p_start, p_start + (original.end_time - original.start_time), original.is_public AND (NOT p_single OR p_keep_public),
      original.category_ids, p_next, CASE WHEN p_single THEN original.id END, CASE WHEN p_single THEN p_start END)
    RETURNING id INTO new_id;
  SELECT * INTO origin FROM public.discord_event_origins WHERE event_id = original.id;
  INSERT INTO public.discord_event_origins(event_id, root_id, root_start)
    VALUES (new_id, COALESCE(origin.root_id, original.id), COALESCE(origin.root_start, original.start_time));
  RETURN new_id;
END;
$$;
REVOKE ALL ON FUNCTION public.save_discord_event_description(uuid,uuid,timestamptz,text,timestamptz,jsonb,jsonb,boolean,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_discord_event_description(uuid,uuid,timestamptz,text,timestamptz,jsonb,jsonb,boolean,boolean) TO service_role;
