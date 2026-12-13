-- Requires the mailbox and time-and-calendar schemas. Existing tags are not backfilled.
CREATE TABLE IF NOT EXISTS public.mail_time_item_actions (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  message_id UUID NOT NULL REFERENCES public.mail_messages(id) ON DELETE CASCADE,
  tag_id UUID NOT NULL,
  event_id UUID NOT NULL DEFAULT gen_random_uuid(),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'failed', 'succeeded')),
  claim_token UUID,
  claimed_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, message_id, tag_id),
  UNIQUE (event_id)
);
CREATE INDEX IF NOT EXISTS idx_mail_time_item_actions_message ON public.mail_time_item_actions(message_id);
ALTER TABLE public.mail_time_item_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mail_time_item_actions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.mail_time_item_actions TO service_role;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
    AND tablename = 'mail_time_item_actions' AND policyname = 'Deny direct mailbox Time Item access') THEN
    CREATE POLICY "Deny direct mailbox Time Item access" ON public.mail_time_item_actions
      FOR ALL USING (false) WITH CHECK (false);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.enqueue_mail_time_items()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  owner_id UUID;
BEGIN
  SELECT user_id INTO owner_id FROM public.mail_accounts WHERE id = NEW.account_id;
  INSERT INTO public.mail_time_item_actions(user_id, message_id, tag_id)
  SELECT owner_id, NEW.id, (tag->>'id')::uuid
  FROM public.mail_user_preferences prefs,
       jsonb_array_elements(prefs.mailbox_tags) tag
  WHERE prefs.user_id = owner_id
    AND tag->'time_item'->>'enabled' = 'true'
    AND COALESCE(NEW.provider_metadata->'user_tag_ids', '[]'::jsonb) ? (tag->>'id')
    AND NOT (COALESCE(OLD.provider_metadata->'user_tag_ids', '[]'::jsonb) ? (tag->>'id'))
  ON CONFLICT (user_id, message_id, tag_id) DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.enqueue_mail_time_items() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS enqueue_mail_time_items ON public.mail_messages;
CREATE TRIGGER enqueue_mail_time_items AFTER UPDATE OF provider_metadata ON public.mail_messages
  FOR EACH ROW EXECUTE FUNCTION public.enqueue_mail_time_items();

CREATE OR REPLACE FUNCTION public.claim_mail_time_item(
  p_user_id UUID, p_message_id UUID, p_tag_id UUID, p_token UUID, p_retry BOOLEAN DEFAULT FALSE
) RETURNS SETOF public.mail_time_item_actions
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.mail_time_item_actions
  SET status = 'processing', claim_token = p_token, claimed_at = NOW(), updated_at = NOW(), error = NULL
  WHERE user_id = p_user_id AND message_id = p_message_id AND tag_id = p_tag_id
    AND (status = 'pending' OR (p_retry AND status = 'failed')
      OR (status = 'processing' AND claimed_at < NOW() - INTERVAL '2 minutes'))
  RETURNING *;
$$;
REVOKE ALL ON FUNCTION public.claim_mail_time_item(UUID, UUID, UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_mail_time_item(UUID, UUID, UUID, UUID, BOOLEAN) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_mail_time_item(
  p_user_id UUID, p_message_id UUID, p_tag_id UUID, p_token UUID,
  p_mode_id UUID, p_title TEXT, p_description TEXT, p_duration INTEGER, p_category_ids UUID[]
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  action public.mail_time_item_actions;
BEGIN
  SELECT * INTO action FROM public.mail_time_item_actions
  WHERE user_id = p_user_id AND message_id = p_message_id AND tag_id = p_tag_id FOR UPDATE;
  IF NOT FOUND OR action.status <> 'processing' OR action.claim_token IS DISTINCT FROM p_token THEN
    RAISE EXCEPTION 'Time Item creation claim expired; refresh its status before retrying';
  END IF;
  IF p_duration IS NULL OR p_duration NOT BETWEEN 1 AND 1440 OR NULLIF(btrim(p_title), '') IS NULL THEN
    RAISE EXCEPTION 'Invalid Time Item title or duration';
  END IF;
  IF p_category_ids IS NULL OR NOT EXISTS (SELECT 1 FROM public.time_management_modes WHERE id = p_mode_id AND user_id = p_user_id)
    OR EXISTS (SELECT 1 FROM unnest(p_category_ids) category_id WHERE NOT EXISTS (
      SELECT 1 FROM public.time_management_categories
      WHERE id = category_id AND user_id = p_user_id AND mode_id = p_mode_id
    )) THEN
    RAISE EXCEPTION 'Time Item mode or categories changed; update the tag settings';
  END IF;
  INSERT INTO public.user_events (
    id, user_id, source_type, source_id, title, description, start_time, end_time,
    category_ids, is_public, recurrence_rule
  ) VALUES (
    action.event_id, p_user_id, 'manual', p_mode_id::text, p_title, NULLIF(p_description, ''),
    action.created_at, action.created_at + make_interval(mins => p_duration),
    p_category_ids, FALSE, NULL
  );
  UPDATE public.mail_time_item_actions SET status = 'succeeded', claim_token = NULL,
    error = NULL, updated_at = NOW()
  WHERE user_id = p_user_id AND message_id = p_message_id AND tag_id = p_tag_id;
  RETURN action.event_id;
END $$;
REVOKE ALL ON FUNCTION public.complete_mail_time_item(UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, INTEGER, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_mail_time_item(UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, INTEGER, UUID[]) TO service_role;
