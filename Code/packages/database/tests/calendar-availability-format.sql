-- Calendar type change (Any Week <-> Dates) regression test. Run after the core
-- baseline or migration 050 on a disposable database; it refuses to run elsewhere.
-- Uses dblink for a second session and removes the extension and its data at the end.
DO $$ BEGIN
  IF current_database() NOT IN ('cm_fresh_smoke', 'cm_upgrade_smoke', 'calendar_format_test') THEN
    RAISE EXCEPTION 'Requires a disposable calendar format test database';
  END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink;

DO $$ BEGIN
  IF has_function_privilege('authenticated', 'public.change_calendar_slot_format(uuid,jsonb,jsonb,jsonb)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.change_calendar_slot_format(uuid,jsonb,jsonb,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Client roles must not be able to change calendar formats directly';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.change_calendar_slot_format(uuid,jsonb,jsonb,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'The API service role must be able to change calendar formats';
  END IF;
END $$;

INSERT INTO public.calendars (id, hash, title, config) VALUES (
  'f0000000-0000-4000-8000-000000000001', 'fmt-test-1', 'Format test',
  '{"hideDateNumbers": false, "customStartDate": "2026-06-10", "customEndDate": "2026-06-21"}'
);
INSERT INTO public.availability (calendar_id, username, time_slots, slot_format, created_at) VALUES
  ('f0000000-0000-4000-8000-000000000001', 'Alex',
    '["2026-06-08_09:00", "2026-06-15_09:00", "2026-06-16_10:00", "not-a-slot"]', 'dated', NOW() - INTERVAL '2 minutes'),
  ('f0000000-0000-4000-8000-000000000001', 'Sam', '["2026-06-12_14:30"]', NULL, NOW() - INTERVAL '1 minute');

-- Dates -> Any Week keeps the union of every week on the canonical week.
DO $$
DECLARE
  cal UUID := 'f0000000-0000-4000-8000-000000000001';
  old_config JSONB;
  result JSONB;
BEGIN
  SELECT config INTO old_config FROM public.calendars WHERE id = cal;
  result := public.change_calendar_slot_format(cal, old_config, old_config || '{"hideDateNumbers": true}', '{"title": "Weekly test"}');
  IF (SELECT time_slots FROM public.availability WHERE calendar_id = cal AND username = 'Alex')
    <> '["2026-06-08_09:00", "2026-06-09_10:00", "not-a-slot"]'::jsonb
    OR (SELECT time_slots FROM public.availability WHERE calendar_id = cal AND username = 'Sam')
    <> '["2026-06-12_14:30"]'::jsonb THEN
    RAISE EXCEPTION 'Dates -> Any Week did not keep the weekday union on the canonical week';
  END IF;
  IF EXISTS (SELECT 1 FROM public.availability WHERE calendar_id = cal AND slot_format IS DISTINCT FROM 'weekly')
    OR (SELECT title FROM public.calendars WHERE id = cal) <> 'Weekly test'
    OR result -> 'calendar' -> 'config' -> 'hideDateNumbers' <> 'true'::jsonb
    OR jsonb_array_length(result -> 'availability') <> 2
    OR result -> 'availability' -> 0 ->> 'username' <> 'Alex' THEN
    RAISE EXCEPTION 'Dates -> Any Week did not update the calendar and report converted availability';
  END IF;

  BEGIN
    PERFORM public.change_calendar_slot_format(cal, old_config, old_config, '{}');
    RAISE EXCEPTION 'A stale type change succeeded';
  EXCEPTION WHEN SQLSTATE 'CM409' THEN NULL;
  END;

  BEGIN
    INSERT INTO public.availability (calendar_id, username, time_slots, slot_format)
    VALUES (cal, 'Stale writer', '["2026-06-15_09:00"]', 'dated');
    RAISE EXCEPTION 'A dated write was accepted on an Any Week calendar';
  EXCEPTION WHEN SQLSTATE 'CM409' THEN NULL;
  END;

  BEGIN
    UPDATE public.availability SET time_slots = '["2026-06-15_09:00"]', slot_format = 'dated'
    WHERE calendar_id = cal AND username = 'Alex';
    RAISE EXCEPTION 'A dated update overwrote converted Any Week availability';
  EXCEPTION WHEN SQLSTATE 'CM409' THEN NULL;
  END;

  -- Writes that do not touch slots or format are not blocked.
  UPDATE public.availability SET updated_at = NOW() WHERE calendar_id = cal AND username = 'Alex';
END $$;

-- Any Week -> Dates repeats weekly slots inside the range only; invalid ranges change nothing.
DO $$
DECLARE
  cal UUID := 'f0000000-0000-4000-8000-000000000001';
  old_config JSONB;
BEGIN
  SELECT config INTO old_config FROM public.calendars WHERE id = cal;
  BEGIN
    PERFORM public.change_calendar_slot_format(cal, old_config,
      old_config || '{"hideDateNumbers": false, "customStartDate": "2026-06-30", "customEndDate": "2026-06-01"}', '{}');
    RAISE EXCEPTION 'An invalid date range was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF (SELECT config FROM public.calendars WHERE id = cal) <> old_config
    OR EXISTS (SELECT 1 FROM public.availability WHERE calendar_id = cal AND slot_format <> 'weekly') THEN
    RAISE EXCEPTION 'A rejected type change left partial updates';
  END IF;

  PERFORM public.change_calendar_slot_format(cal, old_config,
    old_config || '{"hideDateNumbers": false, "customStartDate": "2026-06-15", "customEndDate": "2026-06-28"}', '{}');
  IF (SELECT time_slots FROM public.availability WHERE calendar_id = cal AND username = 'Alex')
    <> '["2026-06-15_09:00", "2026-06-16_10:00", "2026-06-22_09:00", "2026-06-23_10:00", "not-a-slot"]'::jsonb
    OR (SELECT time_slots FROM public.availability WHERE calendar_id = cal AND username = 'Sam')
    <> '["2026-06-19_14:30", "2026-06-26_14:30"]'::jsonb
    OR EXISTS (SELECT 1 FROM public.availability WHERE calendar_id = cal AND slot_format <> 'dated') THEN
    RAISE EXCEPTION 'Any Week -> Dates did not repeat weekly slots within the range';
  END IF;
END $$;

-- A writer that observed Dates waits for an in-flight conversion, then is rejected.
DO $$ BEGIN
  PERFORM dblink_connect('format_conversion', format('dbname=%s user=postgres', current_database()));
  PERFORM dblink_connect('format_writer', format('dbname=%s user=postgres', current_database()));
END $$;
SELECT dblink_exec('format_conversion', 'BEGIN');
DO $$
DECLARE
  old_config JSONB;
BEGIN
  SELECT config INTO old_config FROM public.calendars WHERE id = 'f0000000-0000-4000-8000-000000000001';
  PERFORM * FROM dblink('format_conversion', format(
    'SELECT public.change_calendar_slot_format(%L, %L, %L, %L)',
    'f0000000-0000-4000-8000-000000000001', old_config, old_config || '{"hideDateNumbers": true}', '{}'
  )) AS t(result JSONB);
  PERFORM dblink_send_query('format_writer',
    'INSERT INTO public.availability (calendar_id, username, time_slots, slot_format) '
    || 'VALUES (''f0000000-0000-4000-8000-000000000001'', ''Late'', ''["2026-06-17_08:00"]'', ''dated'')');
  PERFORM pg_sleep(0.2);
  IF dblink_is_busy('format_writer') <> 1 THEN
    RAISE EXCEPTION 'A participant write did not wait for the in-flight conversion';
  END IF;
END $$;
SELECT dblink_exec('format_conversion', 'COMMIT');
DO $$
DECLARE
  writer_error TEXT;
BEGIN
  PERFORM * FROM dblink_get_result('format_writer', false) AS t(status TEXT);
  writer_error := dblink_error_message('format_writer');
  IF writer_error IS NULL OR writer_error NOT LIKE '%format changed%' THEN
    RAISE EXCEPTION 'The waiting write was not rejected after the conversion: %', writer_error;
  END IF;
  IF EXISTS (SELECT 1 FROM public.availability WHERE username = 'Late')
    OR EXISTS (SELECT 1 FROM public.availability
      WHERE calendar_id = 'f0000000-0000-4000-8000-000000000001' AND slot_format <> 'weekly') THEN
    RAISE EXCEPTION 'A stale write landed after the conversion';
  END IF;
END $$;
SELECT * FROM dblink_get_result('format_writer') AS t(status TEXT);

-- A conversion waits for an in-flight participant write and then converts it too.
SELECT dblink_exec('format_writer', 'BEGIN');
SELECT dblink_exec('format_writer',
  'INSERT INTO public.availability (calendar_id, username, time_slots, slot_format) '
  || 'VALUES (''f0000000-0000-4000-8000-000000000001'', ''Early'', ''["2026-06-11_08:00"]'', ''weekly'')');
DO $$
DECLARE
  old_config JSONB;
BEGIN
  SELECT config INTO old_config FROM public.calendars WHERE id = 'f0000000-0000-4000-8000-000000000001';
  PERFORM dblink_send_query('format_conversion', format(
    'SELECT public.change_calendar_slot_format(%L, %L, %L, %L)',
    'f0000000-0000-4000-8000-000000000001', old_config,
    old_config || '{"hideDateNumbers": false, "customStartDate": "2026-06-15", "customEndDate": "2026-06-21"}', '{}'
  ));
  PERFORM pg_sleep(0.2);
  IF dblink_is_busy('format_conversion') <> 1 THEN
    RAISE EXCEPTION 'A conversion did not wait for the in-flight participant write';
  END IF;
END $$;
SELECT dblink_exec('format_writer', 'COMMIT');
DO $$ BEGIN
  PERFORM * FROM dblink_get_result('format_conversion') AS t(result JSONB);
  IF (SELECT time_slots FROM public.availability
      WHERE calendar_id = 'f0000000-0000-4000-8000-000000000001' AND username = 'Early')
    <> '["2026-06-18_08:00"]'::jsonb
    OR EXISTS (SELECT 1 FROM public.availability
      WHERE calendar_id = 'f0000000-0000-4000-8000-000000000001' AND slot_format <> 'dated') THEN
    RAISE EXCEPTION 'The conversion missed a participant written while it waited';
  END IF;
END $$;
SELECT * FROM dblink_get_result('format_conversion') AS t(result JSONB);

SELECT dblink_disconnect('format_conversion');
SELECT dblink_disconnect('format_writer');
DELETE FROM public.calendars WHERE id = 'f0000000-0000-4000-8000-000000000001';
DROP EXTENSION dblink;
