ALTER TYPE public.calendar_source_type ADD VALUE IF NOT EXISTS 'discord_events';

ALTER TABLE public.calendar_sources ADD COLUMN IF NOT EXISTS discord_guild_id TEXT;
ALTER TABLE public.calendar_sources ADD COLUMN IF NOT EXISTS discord_event_durations JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_sources_discord_guild
  ON public.calendar_sources(user_id, discord_guild_id) WHERE discord_guild_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.set_discord_event_duration(p_user_id UUID, p_source_id UUID, p_event_id TEXT, p_minutes INTEGER)
RETURNS BOOLEAN LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE affected INTEGER;
BEGIN
  IF p_event_id !~ '^[0-9]{17,20}$' OR p_minutes NOT BETWEEN 1 AND 1440 THEN
    RAISE EXCEPTION 'Invalid Discord event duration';
  END IF;
  UPDATE public.calendar_sources
    SET discord_event_durations = jsonb_set(discord_event_durations, ARRAY[p_event_id], to_jsonb(p_minutes), true)
    WHERE id = p_source_id AND user_id = p_user_id AND discord_guild_id IS NOT NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected = 1;
END $$;
REVOKE ALL ON FUNCTION public.set_discord_event_duration(UUID, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_discord_event_duration(UUID, UUID, TEXT, INTEGER) TO service_role;

ALTER TABLE public.user_events DROP CONSTRAINT IF EXISTS user_events_source_type_check;
ALTER TABLE public.user_events ADD CONSTRAINT user_events_source_type_check
  CHECK (source_type IN ('manual', 'google_oauth', 'google_public_url', 'coordination_calendar', 'discord_events'));

ALTER TABLE public.user_event_sync_prefs DROP CONSTRAINT IF EXISTS user_event_sync_prefs_source_type_check;
ALTER TABLE public.user_event_sync_prefs ADD CONSTRAINT user_event_sync_prefs_source_type_check
  CHECK (source_type IN ('google_oauth', 'google_public_url', 'coordination_calendar', 'discord_events'));
