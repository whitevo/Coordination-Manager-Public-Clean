BEGIN;
DO $$ BEGIN
  IF current_database() NOT IN ('guardian_test', 'cm_fresh_smoke', 'cm_upgrade_smoke') THEN
    RAISE EXCEPTION 'Guardian image spam tests require a disposable Guardian test database';
  END IF;
END $$;

DO $$
DECLARE
  config public.guardian_bot_config;
BEGIN
  INSERT INTO public.guardian_bot_config (guild_id)
    VALUES ('999999999999999999')
    RETURNING * INTO config;
  IF config.image_spam_enabled IS DISTINCT FROM FALSE OR
    config.image_spam_timeout_seconds IS DISTINCT FROM 60 THEN
    RAISE EXCEPTION 'Image spam must default to disabled with a 60-second timeout';
  END IF;

  UPDATE public.guardian_bot_config
    SET image_spam_enabled = TRUE, image_spam_timeout_seconds = 1
    WHERE id = config.id;
  UPDATE public.guardian_bot_config
    SET image_spam_timeout_seconds = 2419200
    WHERE id = config.id;

  BEGIN
    UPDATE public.guardian_bot_config SET image_spam_timeout_seconds = 0 WHERE id = config.id;
    RAISE EXCEPTION 'Zero timeout was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.guardian_bot_config SET image_spam_timeout_seconds = 2419201 WHERE id = config.id;
    RAISE EXCEPTION 'Timeout above 28 days was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.guardian_bot_config SET image_spam_enabled = NULL WHERE id = config.id;
    RAISE EXCEPTION 'Nullable toggle was accepted';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.guardian_bot_config'::regclass) THEN
    RAISE EXCEPTION 'Guardian config RLS is not enabled';
  END IF;
END $$;

INSERT INTO public.guardian_flagged_messages (
  guild_id, channel_id, message_id, author_id, matched_rule_group_name, action_taken
) VALUES (
  '999999999999999999', '999999999999999998', 'image-spam-test', '999999999999999997',
  'Cross-channel image spam', 'flagged,deleted,timeout'
), (
  '999999999999999999', '999999999999999998', 'other-flag-test', '999999999999999997',
  'Other group', 'flagged'
);
INSERT INTO public.guardian_action_log (
  action, guild_id, channel_id, message_id, author_id, matched_rule_group_name,
  duration_seconds, actor_kind, success
) VALUES (
  'mute', '999999999999999999', '999999999999999998', 'image-spam-test', '999999999999999997',
  'Cross-channel image spam', 300, 'bot', TRUE
);

\ir ../migrations/043_guardian_image_spam_rule_group.sql
\ir ../migrations/043_guardian_image_spam_rule_group.sql

DO $$ BEGIN
  IF (SELECT count(*) FROM public.guardian_rule_groups
      WHERE id = 'a0420000-0000-4000-8000-000000000001'
        AND name = 'Cross-channel image spam') <> 1 THEN
    RAISE EXCEPTION 'Dedicated image spam group is missing or duplicated';
  END IF;
  IF EXISTS (SELECT 1 FROM public.guardian_rules
      WHERE group_id = 'a0420000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'System detector must not add regex rules';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.guardian_flagged_messages
      WHERE message_id = 'image-spam-test'
        AND matched_rule_group_id = 'a0420000-0000-4000-8000-000000000001'
        AND action_taken = 'flagged,deleted,timeout') THEN
    RAISE EXCEPTION 'Image spam flag backfill changed or lost the outcome';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.guardian_action_log
      WHERE message_id = 'image-spam-test'
        AND matched_rule_group_id = 'a0420000-0000-4000-8000-000000000001'
        AND duration_seconds = 300 AND success IS TRUE) THEN
    RAISE EXCEPTION 'Image spam action backfill changed or lost the outcome';
  END IF;
  IF EXISTS (SELECT 1 FROM public.guardian_flagged_messages
      WHERE message_id = 'other-flag-test' AND matched_rule_group_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Backfill touched unrelated flags';
  END IF;
END $$;
ROLLBACK;
