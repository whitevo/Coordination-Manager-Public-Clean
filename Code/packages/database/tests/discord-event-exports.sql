BEGIN;
DO $$ BEGIN
  IF current_database() NOT IN ('cm_fresh_smoke', 'cm_upgrade_smoke', 'discord_events_test') THEN
    RAISE EXCEPTION 'Discord event export tests require a disposable database';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.discord_event_exports'::regclass) THEN
    RAISE EXCEPTION 'Discord exports must have RLS enabled';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'discord_event_exports' AND qual = 'false' AND with_check = 'false'
  ) THEN
    RAISE EXCEPTION 'Discord exports require a deny-all client policy';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS requested(privilege_name)
      WHERE NOT has_table_privilege('service_role', 'public.discord_event_exports', privilege_name)
  ) THEN
    RAISE EXCEPTION 'Service role must be able to reserve and complete exports';
  END IF;
END $$;

SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM id FROM public.discord_event_exports;
    RAISE EXCEPTION 'Client could read Discord export records';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.discord_event_exports (user_id, source_kind, source_event_id, guild_id)
      VALUES ('00000000-0000-4000-a000-000000000001', 'meeting',
        '00000000-0000-4000-a000-000000000002', '123456789012345678');
    RAISE EXCEPTION 'Client could reserve exports for arbitrary users';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.discord_event_exports SET discord_event_id = NULL;
    RAISE EXCEPTION 'Client could change another user export';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.discord_event_exports;
    RAISE EXCEPTION 'Client could delete another user reservation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

SET LOCAL ROLE anon;
DO $$ BEGIN
  BEGIN
    PERFORM id FROM public.discord_event_exports;
    RAISE EXCEPTION 'Anonymous client could read Discord export records';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
ROLLBACK;
