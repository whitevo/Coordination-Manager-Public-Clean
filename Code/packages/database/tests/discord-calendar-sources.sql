BEGIN;
DO $$ BEGIN
  IF current_database() NOT IN ('cm_fresh_smoke', 'cm_upgrade_smoke', 'discord_events_test') THEN
    RAISE EXCEPTION 'Discord calendar source tests require a disposable database';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_enum WHERE enumtypid = 'public.calendar_source_type'::regtype AND enumlabel = 'discord_events') THEN
    RAISE EXCEPTION 'Discord calendar source type is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'discord_integrations' AND column_name = 'event_guild_cache'
  ) THEN RAISE EXCEPTION 'Discord server cache is missing'; END IF;
  IF has_function_privilege('authenticated', 'public.set_discord_event_duration(uuid,uuid,text,integer)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.set_discord_event_duration(uuid,uuid,text,integer)', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.set_discord_event_duration(uuid,uuid,text,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Duration function privileges are incorrect';
  END IF;
END $$;
CREATE TEMP TABLE discord_duration_test (LIKE public.users INCLUDING DEFAULTS INCLUDING CONSTRAINTS);
DO $$
DECLARE duration INTEGER;
BEGIN
  INSERT INTO discord_duration_test (id) VALUES ('550e8400-e29b-41d4-a716-446655440000')
    RETURNING discord_event_default_duration_minutes INTO duration;
  IF duration <> 60 THEN RAISE EXCEPTION 'Discord default duration must be 60 minutes'; END IF;
  BEGIN
    UPDATE discord_duration_test SET discord_event_default_duration_minutes = 0;
    RAISE EXCEPTION 'Invalid Discord duration was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
ROLLBACK;
