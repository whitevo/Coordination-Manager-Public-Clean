ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS discord_event_default_duration_minutes INTEGER NOT NULL DEFAULT 60
  CHECK (discord_event_default_duration_minutes BETWEEN 1 AND 1440);
