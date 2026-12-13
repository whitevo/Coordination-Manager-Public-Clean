ALTER TABLE public.discord_integrations
  ADD COLUMN IF NOT EXISTS event_guild_cache JSONB,
  ADD COLUMN IF NOT EXISTS event_guild_cache_revision INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS event_guild_cache_refreshed_at TIMESTAMPTZ;
