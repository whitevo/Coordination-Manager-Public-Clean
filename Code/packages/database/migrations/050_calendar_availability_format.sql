-- Atomic calendar type changes (Any Week <-> Dates) with availability conversion.
--
-- availability.slot_format records which format a row's time_slots were written
-- in ('weekly' = Any Week, 'dated' = specific dates). Writers set it to the
-- format they observed; a row guard rejects a write whose format no longer
-- matches the calendar (SQLSTATE CM409), so a write computed before a type
-- change cannot overwrite converted availability. A statement-level shared
-- advisory lock makes writes wait while a conversion is in progress, and the
-- conversion takes the exclusive lock before touching any row, so it cannot
-- miss a concurrently inserted participant or deadlock with a row-level writer.

ALTER TABLE public.availability ADD COLUMN IF NOT EXISTS slot_format TEXT;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'availability_slot_format_check'
      AND conrelid = 'public.availability'::regclass
  ) THEN
    ALTER TABLE public.availability
      ADD CONSTRAINT availability_slot_format_check
      CHECK (slot_format IS NULL OR slot_format IN ('dated', 'weekly'));
  END IF;
END $$;

COMMENT ON COLUMN public.availability.slot_format IS 'Format time_slots were written in: weekly (Any Week) or dated. NULL for rows written before format tracking.';

CREATE OR REPLACE FUNCTION public.calendar_slot_format(p_config JSONB)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN p_config -> 'hideDateNumbers' = 'true'::jsonb THEN 'weekly' ELSE 'dated' END
$$;

-- Date part of a "YYYY-MM-DD_HH:MM" grid cell, or NULL for anything else.
CREATE OR REPLACE FUNCTION public.availability_slot_date(p_slot TEXT)
RETURNS DATE
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF p_slot IS NULL OR p_slot !~ '^\d{4}-\d{2}-\d{2}_([01]\d|2[0-3]):[0-5]\d$' THEN
    RETURN NULL;
  END IF;
  RETURN left(p_slot, 10)::date;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.lock_availability_format_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(138005, 1);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.guard_availability_slot_format()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_config JSONB;
BEGIN
  IF NEW.slot_format IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
    AND NEW.slot_format IS NOT DISTINCT FROM OLD.slot_format
    AND NEW.time_slots IS NOT DISTINCT FROM OLD.time_slots THEN
    RETURN NEW;
  END IF;
  SELECT c.config INTO v_config FROM public.calendars c WHERE c.id = NEW.calendar_id;
  IF FOUND AND NEW.slot_format <> public.calendar_slot_format(v_config) THEN
    RAISE EXCEPTION 'Calendar availability format changed. Reload the calendar and try again.'
      USING ERRCODE = 'CM409';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS availability_format_write_lock ON public.availability;
CREATE TRIGGER availability_format_write_lock
  BEFORE INSERT OR UPDATE ON public.availability
  FOR EACH STATEMENT EXECUTE FUNCTION public.lock_availability_format_writes();

DROP TRIGGER IF EXISTS availability_slot_format_guard ON public.availability;
CREATE TRIGGER availability_slot_format_guard
  BEFORE INSERT OR UPDATE ON public.availability
  FOR EACH ROW EXECUTE FUNCTION public.guard_availability_slot_format();

-- Switch a calendar between Any Week and Dates and convert every participant's
-- availability in one transaction. Raises CM409 when p_expected_config no
-- longer matches the stored config (stale request), 22023 for invalid input.
--   Dates -> Any Week: union by weekday + time, stored on the canonical week
--     (the ISO week of customStartDate; slots are kept as-is without one).
--   Any Week -> Dates: each weekly slot is repeated on every matching weekday
--     in customStartDate..customEndDate; nothing outside the range is kept.
-- p_changes may carry title, visibility, archived_at, listing_expires_at.
CREATE OR REPLACE FUNCTION public.change_calendar_slot_format(
  p_calendar_id UUID,
  p_expected_config JSONB,
  p_config JSONB,
  p_changes JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_calendar public.calendars%ROWTYPE;
  v_updated public.calendars%ROWTYPE;
  v_target TEXT := public.calendar_slot_format(p_config);
  v_start DATE;
  v_end DATE;
  v_week_start DATE;
  v_changes JSONB := COALESCE(p_changes, '{}'::jsonb);
  v_availability JSONB;
BEGIN
  IF p_config IS NULL OR jsonb_typeof(p_config) <> 'object' THEN
    RAISE EXCEPTION 'Calendar config must be an object' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(138005, 1);

  SELECT * INTO v_calendar FROM public.calendars WHERE id = p_calendar_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Calendar not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_calendar.config IS DISTINCT FROM p_expected_config THEN
    RAISE EXCEPTION 'Calendar settings changed. Reload the calendar and try again.' USING ERRCODE = 'CM409';
  END IF;
  IF public.calendar_slot_format(v_calendar.config) = v_target THEN
    RAISE EXCEPTION 'Calendar already uses this type' USING ERRCODE = '22023';
  END IF;

  v_start := public.availability_slot_date((p_config ->> 'customStartDate') || '_00:00');
  v_end := public.availability_slot_date((p_config ->> 'customEndDate') || '_00:00');
  IF v_target = 'dated' AND (
    v_start IS NULL OR v_end IS NULL OR v_start > v_end OR v_end - v_start + 1 > 730
  ) THEN
    RAISE EXCEPTION 'Switching from Any Week requires a valid date range of at most 730 days'
      USING ERRCODE = '22023';
  END IF;
  v_week_start := date_trunc('week', v_start)::date;

  IF EXISTS (
    SELECT 1 FROM public.availability
    WHERE calendar_id = p_calendar_id AND jsonb_typeof(time_slots) <> 'array'
  ) THEN
    RAISE EXCEPTION 'Calendar availability data is invalid' USING ERRCODE = '22023';
  END IF;

  UPDATE public.calendars SET
    config = p_config,
    title = COALESCE(v_changes ->> 'title', title),
    visibility = COALESCE(v_changes ->> 'visibility', visibility),
    archived_at = CASE WHEN v_changes ? 'archived_at'
      THEN (v_changes ->> 'archived_at')::timestamptz ELSE archived_at END,
    listing_expires_at = CASE WHEN v_changes ? 'listing_expires_at'
      THEN (v_changes ->> 'listing_expires_at')::timestamptz ELSE listing_expires_at END
  WHERE id = p_calendar_id
  RETURNING * INTO v_updated;

  UPDATE public.availability a
  SET time_slots = converted.slots, slot_format = v_target, updated_at = NOW()
  FROM (
    SELECT r.id, COALESCE((
      SELECT jsonb_agg(o.out_slot ORDER BY o.out_slot)
      FROM (
        SELECT DISTINCT x.out_slot
        FROM jsonb_array_elements_text(r.time_slots) AS e(slot)
        CROSS JOIN LATERAL (SELECT public.availability_slot_date(e.slot) AS d) p
        CROSS JOIN LATERAL (
          SELECT e.slot AS out_slot
          WHERE p.d IS NULL OR (v_target = 'weekly' AND v_week_start IS NULL)
          UNION ALL
          SELECT to_char(v_week_start + (EXTRACT(ISODOW FROM p.d)::int - 1), 'YYYY-MM-DD') || substr(e.slot, 11)
          WHERE p.d IS NOT NULL AND v_target = 'weekly' AND v_week_start IS NOT NULL
          UNION ALL
          SELECT to_char(g, 'YYYY-MM-DD') || substr(e.slot, 11)
          FROM generate_series(v_start, v_end, INTERVAL '1 day') AS g
          WHERE p.d IS NOT NULL AND v_target = 'dated'
            AND EXTRACT(ISODOW FROM g) = EXTRACT(ISODOW FROM p.d)
        ) x
      ) o
    ), '[]'::jsonb) AS slots
    FROM public.availability r
    WHERE r.calendar_id = p_calendar_id
  ) converted
  WHERE a.id = converted.id;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object('username', a.username, 'time_slots', a.time_slots)
    ORDER BY a.created_at, a.username
  ), '[]'::jsonb)
  INTO v_availability
  FROM public.availability a
  WHERE a.calendar_id = p_calendar_id;

  RETURN jsonb_build_object('calendar', to_jsonb(v_updated), 'availability', v_availability);
END $$;

REVOKE ALL ON FUNCTION public.calendar_slot_format(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.availability_slot_date(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lock_availability_format_writes() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_availability_slot_format() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.change_calendar_slot_format(UUID, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calendar_slot_format(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.availability_slot_date(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.lock_availability_format_writes() TO service_role;
GRANT EXECUTE ON FUNCTION public.guard_availability_slot_format() TO service_role;
GRANT EXECUTE ON FUNCTION public.change_calendar_slot_format(UUID, JSONB, JSONB, JSONB) TO service_role;
