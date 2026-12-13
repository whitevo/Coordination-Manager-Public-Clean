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
