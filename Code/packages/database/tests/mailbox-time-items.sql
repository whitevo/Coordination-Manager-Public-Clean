BEGIN;
DO $$ BEGIN
  IF current_database() NOT IN ('cm_fresh_smoke', 'cm_upgrade_smoke', 'mailbox_time_items_test')
    AND NOT (current_database() = 'postgres' AND current_setting('cm.embedded_disposable_test', true) = 'true') THEN
    RAISE EXCEPTION 'Mailbox Time Item tests require a disposable database';
  END IF;
END $$;

INSERT INTO auth.users(id) VALUES
  ('10000000-0000-4000-8000-000000000001'), ('10000000-0000-4000-8000-000000000002');
INSERT INTO public.mail_accounts(id, user_id, provider, address) VALUES
  ('10000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001', 'gmail', 'fixture@example.test');
INSERT INTO public.mail_messages(id, account_id, provider_message_id, provider_metadata) VALUES
  ('10000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000003', 'fixture', '{}');
INSERT INTO public.mail_user_preferences(user_id, mailbox_tags) VALUES (
  '10000000-0000-4000-8000-000000000001',
  '[{"id":"10000000-0000-4000-8000-000000000005","label":"Task","time_item":{"enabled":true}},
    {"id":"10000000-0000-4000-8000-000000000006","label":"Disabled","time_item":{"enabled":false}}]'
);
INSERT INTO public.time_management_modes(id, user_id, name) VALUES
  ('10000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000001', 'Fixture mode');
INSERT INTO public.time_management_categories(id, mode_id, user_id, label, color) VALUES
  ('10000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000007',
   '10000000-0000-4000-8000-000000000001', 'Fixture category', '#123456');

UPDATE public.mail_messages SET provider_metadata =
  '{"user_tag_ids":["10000000-0000-4000-8000-000000000005","10000000-0000-4000-8000-000000000006"]}'
WHERE id = '10000000-0000-4000-8000-000000000004';

DO $$
DECLARE
  event UUID;
  claimed INTEGER;
BEGIN
  IF (SELECT count(*) FROM public.mail_time_item_actions) <> 1 THEN
    RAISE EXCEPTION 'Only enabled newly applied tags should enqueue creation';
  END IF;
  SELECT count(*) INTO claimed FROM public.claim_mail_time_item(
    '10000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000004',
    '10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000009', false);
  IF claimed <> 0 THEN RAISE EXCEPTION 'Another user claimed the action'; END IF;
  SELECT count(*) INTO claimed FROM public.claim_mail_time_item(
    '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
    '10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000009', false);
  IF claimed <> 1 THEN RAISE EXCEPTION 'First creation was not claimed'; END IF;
  SELECT count(*) INTO claimed FROM public.claim_mail_time_item(
    '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
    '10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000010', true);
  IF claimed <> 0 THEN RAISE EXCEPTION 'An in-flight creation was claimed twice'; END IF;
  UPDATE public.mail_time_item_actions SET status = 'failed', error = 'Synthetic failure', claim_token = NULL;
  SELECT count(*) INTO claimed FROM public.claim_mail_time_item(
    '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
    '10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000009', false);
  IF claimed <> 0 THEN RAISE EXCEPTION 'A failed creation retried without consent'; END IF;
  PERFORM public.claim_mail_time_item(
    '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
    '10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000009', true);
  UPDATE public.mail_time_item_actions SET claimed_at = NOW() - INTERVAL '3 minutes';
  SELECT count(*) INTO claimed FROM public.claim_mail_time_item(
    '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
    '10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000010', true);
  IF claimed <> 1 THEN RAISE EXCEPTION 'Expired processing lease was not recoverable'; END IF;
  BEGIN
    PERFORM public.complete_mail_time_item(
      '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
      '10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000009',
      '10000000-0000-4000-8000-000000000007', 'Task', '', 45, '{}'::uuid[]);
    RAISE EXCEPTION 'Expired claim completed';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Time Item creation claim expired%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.complete_mail_time_item(
      '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
      '10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000010',
      '10000000-0000-4000-8000-000000000007', 'Task', '', NULL, '{}'::uuid[]);
    RAISE EXCEPTION 'Null duration completed';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Invalid Time Item title or duration' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.complete_mail_time_item(
      '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
      '10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000010',
      '10000000-0000-4000-8000-000000000007', 'Task', '', 45,
      ARRAY['10000000-0000-4000-8000-000000000099']::uuid[]);
    RAISE EXCEPTION 'Invalid category completed';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Time Item mode or categories changed; update the tag settings' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM public.user_events) OR EXISTS (
    SELECT 1 FROM public.mail_time_item_actions WHERE status <> 'processing'
  ) THEN RAISE EXCEPTION 'Invalid completion partially committed'; END IF;
  event := public.complete_mail_time_item(
    '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
    '10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000010',
    '10000000-0000-4000-8000-000000000007', 'Email subject', 'Generated description', 45,
    ARRAY['10000000-0000-4000-8000-000000000008']::uuid[]);
  IF NOT EXISTS (
    SELECT 1 FROM public.user_events e JOIN public.mail_time_item_actions a ON a.event_id = e.id
    WHERE e.id = event AND a.status = 'succeeded' AND e.title = 'Email subject'
      AND e.description = 'Generated description' AND e.start_time = a.created_at
      AND e.end_time - e.start_time = INTERVAL '45 minutes' AND e.is_public = FALSE
      AND e.category_ids = ARRAY['10000000-0000-4000-8000-000000000008']::uuid[]
  ) THEN RAISE EXCEPTION 'Event creation or atomic completion was incorrect'; END IF;
  UPDATE public.mail_messages SET provider_metadata = '{}' WHERE id = '10000000-0000-4000-8000-000000000004';
  UPDATE public.mail_messages SET provider_metadata =
    '{"user_tag_ids":["10000000-0000-4000-8000-000000000005"]}'
    WHERE id = '10000000-0000-4000-8000-000000000004';
  DELETE FROM public.user_events WHERE id = event;
  SELECT count(*) INTO claimed FROM public.claim_mail_time_item(
    '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004',
    '10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000009', true);
  IF claimed <> 0 OR (SELECT count(*) FROM public.mail_time_item_actions) <> 1 THEN
    RAISE EXCEPTION 'Re-tagging or deleting an event allowed duplicate creation';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mail_time_item_actions'::regclass) THEN
    RAISE EXCEPTION 'RLS is not enabled';
  END IF;
  IF has_function_privilege('authenticated', 'public.claim_mail_time_item(uuid,uuid,uuid,uuid,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Authenticated client can claim another user action';
  END IF;
END $$;

SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM * FROM public.mail_time_item_actions;
    RAISE EXCEPTION 'Client could read creation records';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.mail_time_item_actions SET status = 'pending';
    RAISE EXCEPTION 'Client could reset another user record';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
ROLLBACK;
