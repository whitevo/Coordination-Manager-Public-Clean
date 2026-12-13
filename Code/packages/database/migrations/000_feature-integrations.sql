-- Consolidated feature migration file: feature-integrations
-- Generated from incremental files for easier agent navigation.
-- Keep statements idempotent when adding future changes.

-- BEGIN SOURCE: 045_discord_event_exports.sql
CREATE TABLE IF NOT EXISTS public.discord_event_exports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('meeting', 'user_event')),
  source_event_id UUID NOT NULL,
  guild_id TEXT NOT NULL CHECK (guild_id ~ '^[0-9]{17,20}$'),
  discord_event_id TEXT CHECK (discord_event_id ~ '^[0-9]{17,20}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source_kind, source_event_id, guild_id)
);

CREATE INDEX IF NOT EXISTS idx_discord_event_exports_user ON public.discord_event_exports(user_id);

ALTER TABLE public.discord_event_exports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_event_exports FROM anon, authenticated;
GRANT ALL ON public.discord_event_exports TO service_role;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'discord_event_exports' AND policyname = 'Deny direct Discord export access'
  ) THEN
    CREATE POLICY "Deny direct Discord export access" ON public.discord_event_exports
      FOR ALL USING (false) WITH CHECK (false);
  END IF;
END $$;
-- END SOURCE: 045_discord_event_exports.sql

-- ============================================================
-- BEGIN SOURCE: 018_luma_integrations.sql
-- ============================================================
-- Luma Event Platform Integration
-- Allows users to connect their Luma account via API key
-- and publish meetings as Luma events.

-- ============================================================
-- LUMA INTEGRATIONS (stores user's Luma API key + account info)
-- ============================================================

CREATE TABLE IF NOT EXISTS luma_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,

  -- Encrypted API key (server-side only — never exposed to frontend)
  api_key_encrypted TEXT NOT NULL,

  -- Luma account info (populated on connect via GET /user/get-self)
  luma_user_id TEXT,
  luma_user_name TEXT,
  luma_user_email TEXT,

  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  UNIQUE(user_id)
);

CREATE INDEX IF NOT EXISTS idx_luma_integrations_user_id
  ON luma_integrations(user_id);

ALTER TABLE luma_integrations ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'luma_integrations' AND policyname = 'Users manage own luma integration') THEN
    CREATE POLICY "Users manage own luma integration" ON luma_integrations FOR ALL USING (auth.uid() = user_id);
  END IF;
END $$;

COMMENT ON TABLE luma_integrations IS 'Stores per-user Luma API key and account metadata for event publishing';
COMMENT ON COLUMN luma_integrations.api_key_encrypted IS 'Luma API key — stored encrypted, never returned to frontend';

-- ============================================================
-- LUMA PUBLISHED EVENTS (tracks which meetings were published)
-- ============================================================

CREATE TABLE IF NOT EXISTS luma_published_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  meeting_id UUID NOT NULL,

  -- Luma event identifiers
  luma_event_id TEXT NOT NULL,
  luma_event_url TEXT,

  -- Snapshot of what was published
  published_title TEXT,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  UNIQUE(user_id, meeting_id)
);

CREATE INDEX IF NOT EXISTS idx_luma_published_events_user_id
  ON luma_published_events(user_id);
CREATE INDEX IF NOT EXISTS idx_luma_published_events_meeting_id
  ON luma_published_events(meeting_id);

ALTER TABLE luma_published_events ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'luma_published_events' AND policyname = 'Users manage own luma published events') THEN
    CREATE POLICY "Users manage own luma published events" ON luma_published_events FOR ALL USING (auth.uid() = user_id);
  END IF;
END $$;

COMMENT ON TABLE luma_published_events IS 'Tracks meetings that have been published as Luma events';


-- END SOURCE: 018_luma_integrations.sql

-- ============================================================
-- BEGIN SOURCE: 019_zoom_integrations.sql
-- ============================================================
-- Zoom Video Conferencing Integration
-- Allows users to connect their Zoom account via OAuth 2.0
-- and create Zoom meetings directly from the calendar.

-- ============================================================
-- ZOOM INTEGRATIONS (stores user's Zoom OAuth tokens)
-- ============================================================

CREATE TABLE IF NOT EXISTS zoom_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,

  -- Encrypted OAuth tokens (server-side only — never exposed to frontend)
  access_token_encrypted TEXT NOT NULL,
  refresh_token_encrypted TEXT NOT NULL,

  -- Zoom account info (populated on connect via GET /v2/users/me)
  zoom_user_id TEXT,
  zoom_email TEXT,
  zoom_display_name TEXT,

  -- Token expiry tracking
  token_expires_at TIMESTAMPTZ,

  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  UNIQUE(user_id)
);

CREATE INDEX IF NOT EXISTS idx_zoom_integrations_user_id
  ON zoom_integrations(user_id);

ALTER TABLE zoom_integrations ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'zoom_integrations' AND policyname = 'Users manage own zoom integration') THEN
    CREATE POLICY "Users manage own zoom integration" ON zoom_integrations FOR ALL USING (auth.uid() = user_id);
  END IF;
END $$;

COMMENT ON TABLE zoom_integrations IS 'Stores per-user Zoom OAuth tokens and account metadata for meeting creation';
COMMENT ON COLUMN zoom_integrations.access_token_encrypted IS 'Zoom access token — stored encrypted, never returned to frontend';
COMMENT ON COLUMN zoom_integrations.refresh_token_encrypted IS 'Zoom refresh token — stored encrypted, never returned to frontend';


-- END SOURCE: 019_zoom_integrations.sql

-- ============================================================
-- BEGIN SOURCE: 032_suppress_embeds.sql
-- ============================================================
-- 032: Add suppress_embeds flag to announcement_schedules
-- Allows users to suppress Discord link-preview embeds on sent messages

ALTER TABLE public.announcement_schedules
  ADD COLUMN IF NOT EXISTS suppress_embeds BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.announcement_schedules.suppress_embeds IS
  'When true, Discord link-preview embeds are suppressed after sending the message';


-- END SOURCE: 032_suppress_embeds.sql


-- BEGIN SOURCE: 049_discord_occurrence_exports.sql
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
-- END SOURCE: 049_discord_occurrence_exports.sql
