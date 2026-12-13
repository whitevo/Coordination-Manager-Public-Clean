ALTER TABLE public.guardian_bot_config
  ADD COLUMN IF NOT EXISTS image_spam_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS image_spam_timeout_seconds INTEGER NOT NULL DEFAULT 60;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.guardian_bot_config'::regclass
      AND conname = 'guardian_image_spam_timeout_check'
  ) THEN
    ALTER TABLE public.guardian_bot_config
      ADD CONSTRAINT guardian_image_spam_timeout_check
      CHECK (image_spam_timeout_seconds BETWEEN 1 AND 2419200);
  END IF;
END $$;

COMMENT ON COLUMN public.guardian_bot_config.image_spam_enabled
  IS 'Detect byte-identical image attachments posted by one user across channels within 60 seconds.';
COMMENT ON COLUMN public.guardian_bot_config.image_spam_timeout_seconds
  IS 'Discord timeout duration for cross-channel duplicate image spam, in seconds.';
