-- Run after migration 049 on a disposable database.
BEGIN;
DO $$
DECLARE
  u uuid := gen_random_uuid();
  parent uuid;
  detached uuid;
  revision timestamptz;
  first_slot timestamptz := '2099-01-01T10:00:00Z';
  slot timestamptz := '2099-01-08T10:00:00Z';
  prev_rule jsonb := '{"type":"weekly","exceptions":["2099-01-08"]}';
BEGIN
  IF current_database() NOT IN ('cm_fresh_smoke','cm_upgrade_smoke','discord_events_test') THEN
    RAISE EXCEPTION 'Requires disposable Discord test database';
  END IF;
  IF has_table_privilege('authenticated','public.discord_event_origins','INSERT')
    OR has_table_privilege('anon','public.discord_event_origins','SELECT')
    OR has_function_privilege('authenticated','public.save_discord_event_description(uuid,uuid,timestamptz,text,timestamptz,jsonb,jsonb,boolean,boolean)','EXECUTE') THEN
    RAISE EXCEPTION 'Client roles must not control export lineage or invoke the save RPC';
  END IF;
  INSERT INTO auth.users(id) VALUES (u);
  INSERT INTO public.user_events(user_id,source_type,title,description,start_time,end_time,is_public,recurrence_rule)
    VALUES (u,'manual','Review','Original',first_slot,first_slot + interval '1 hour',true,'{"type":"weekly"}')
    RETURNING id,updated_at INTO parent,revision;
  detached := public.save_discord_event_description(u,parent,revision,'Changed',slot,prev_rule,'{"type":"none"}',true,false);
  IF NOT EXISTS (SELECT 1 FROM public.user_events WHERE id = detached AND description = 'Changed'
    AND start_time = slot AND NOT is_public AND series_id = parent AND original_start_time = slot)
    OR NOT EXISTS (SELECT 1 FROM public.user_events WHERE id = parent AND recurrence_rule = prev_rule AND description = 'Original')
    OR NOT EXISTS (SELECT 1 FROM public.discord_event_origins WHERE event_id = detached AND root_id = parent AND root_start = first_slot) THEN
    RAISE EXCEPTION 'Detached edit did not preserve identity and scope';
  END IF;
  BEGIN
    PERFORM public.save_discord_event_description(u,parent,revision,'Stale',slot,prev_rule,'{"type":"none"}',true,true);
    RAISE EXCEPTION 'A stale edit succeeded';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;
  INSERT INTO public.discord_event_exports(user_id,source_kind,source_event_id,guild_id)
    VALUES (u,'user_event',parent,'123456789012345678');
  INSERT INTO public.discord_event_exports(user_id,source_kind,source_event_id,guild_id,occurrence_key)
    VALUES (u,'user_event',parent,'123456789012345678','2099-01-08T10:00:00.000Z');
  BEGIN
    INSERT INTO public.discord_event_exports(user_id,source_kind,source_event_id,guild_id,occurrence_key)
      VALUES (u,'user_event',parent,'123456789012345678','2099-01-08T10:00:00.000Z');
    RAISE EXCEPTION 'Duplicate occurrence reservation succeeded';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END;
$$;
ROLLBACK;
