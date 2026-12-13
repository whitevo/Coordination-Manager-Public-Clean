-- Run only against a disposable database with the feedback baseline or migrations 051 and 055.
DO $$ BEGIN
  IF current_database() NOT IN ('cm_fresh_smoke', 'cm_upgrade_smoke', 'ai_feedback_test') THEN
    RAISE EXCEPTION 'Requires a disposable AI feedback test database';
  END IF;
END $$;

BEGIN;
INSERT INTO auth.users(id) VALUES ('f1000000-0000-4000-8000-000000000001');
INSERT INTO public.users(id) VALUES ('f1000000-0000-4000-8000-000000000001');
INSERT INTO public.ai_feedback(id, user_id, user_prompt, ai_answer) VALUES
  ('f2000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'main', 'answer'),
  ('f2000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000001', 'child one', 'answer'),
  ('f2000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000001', 'child two', 'answer'),
  ('f2000000-0000-4000-8000-000000000004', 'f1000000-0000-4000-8000-000000000001', 'new main', 'answer'),
  ('f2000000-0000-4000-8000-000000000005', 'f1000000-0000-4000-8000-000000000001', 'existing child', 'answer'),
  ('f2000000-0000-4000-8000-000000000006', 'f1000000-0000-4000-8000-000000000001', 'latest main', 'answer'),
  ('f2000000-0000-4000-8000-000000000007', 'f1000000-0000-4000-8000-000000000001', 'closed target', 'answer');

CREATE FUNCTION pg_temp.reject_group_merge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id = 'f2000000-0000-4000-8000-000000000001'
    AND NEW.merged_into_id = 'f2000000-0000-4000-8000-000000000004' THEN
    RAISE EXCEPTION 'Injected source update failure' USING ERRCODE = 'CM499';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE
  main_id UUID := 'f2000000-0000-4000-8000-000000000001';
  child_one UUID := 'f2000000-0000-4000-8000-000000000002';
  child_two UUID := 'f2000000-0000-4000-8000-000000000003';
  new_main UUID := 'f2000000-0000-4000-8000-000000000004';
  existing_child UUID := 'f2000000-0000-4000-8000-000000000005';
  latest_main UUID := 'f2000000-0000-4000-8000-000000000006';
  closed_target UUID := 'f2000000-0000-4000-8000-000000000007';
  terminal TEXT;
BEGIN
  IF has_function_privilege('authenticated', 'public.set_ai_feedback_status(uuid,text,uuid,text,boolean)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.set_ai_feedback_status(uuid,text,uuid,text,boolean)', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.set_ai_feedback_status(uuid,text,uuid,text,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Incorrect status function privileges';
  END IF;
  PERFORM public.set_ai_feedback_status(child_one, 'merged', main_id);
  PERFORM public.set_ai_feedback_status(child_two, 'merged', main_id);
  BEGIN
    PERFORM public.set_ai_feedback_status(main_id, 'merged', child_one);
    RAISE EXCEPTION 'A linked item was allowed as a target';
  EXCEPTION WHEN SQLSTATE 'CM409' THEN NULL;
  END;
  BEGIN
    PERFORM public.set_ai_feedback_status(child_one, 'merged', child_one);
    RAISE EXCEPTION 'Self merge was allowed';
  EXCEPTION WHEN SQLSTATE 'CM400' THEN NULL;
  END;

  FOREACH terminal IN ARRAY ARRAY['resolved', 'dismissed', 'affirmed'] LOOP
    PERFORM public.set_ai_feedback_status(main_id, terminal);
    IF (SELECT count(*) FROM public.ai_feedback WHERE id IN (child_one, child_two)
        AND status = terminal AND merged_into_id = main_id) <> 2 THEN
      RAISE EXCEPTION 'Terminal status % did not propagate', terminal;
    END IF;
    PERFORM public.set_ai_feedback_status(main_id, 'open');
    IF (SELECT count(*) FROM public.ai_feedback WHERE id IN (child_one, child_two)
        AND status = terminal AND merged_into_id = main_id) <> 2 THEN
      RAISE EXCEPTION 'Reopening changed linked feedback';
    END IF;
  END LOOP;

  PERFORM public.set_ai_feedback_status(child_one, 'merged', main_id);
  PERFORM public.set_ai_feedback_status(existing_child, 'merged', new_main);
  PERFORM public.set_ai_feedback_status(new_main, 'moved_to_dev');
  PERFORM public.set_ai_feedback_status(closed_target, 'resolved');
  BEGIN
    PERFORM public.set_ai_feedback_status(main_id, 'merged', closed_target);
    RAISE EXCEPTION 'A closed item was allowed as a target';
  EXCEPTION WHEN SQLSTATE 'CM409' THEN NULL;
  END;
  BEGIN
    PERFORM public.set_ai_feedback_status(main_id, 'merged', 'f2000000-0000-4000-8000-000000000099');
    RAISE EXCEPTION 'A nonexistent item was allowed as a target';
  EXCEPTION WHEN SQLSTATE 'CM409' THEN NULL;
  END;
  IF (SELECT count(*) FROM public.ai_feedback WHERE id IN (child_one, child_two)
      AND merged_into_id = main_id) <> 2
    OR NOT EXISTS (SELECT 1 FROM public.ai_feedback WHERE id = main_id AND status = 'open' AND merged_into_id IS NULL) THEN
    RAISE EXCEPTION 'Rejected merge changed the source group';
  END IF;

  CREATE TRIGGER ai_feedback_test_reject_group_merge BEFORE UPDATE ON public.ai_feedback
    FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_group_merge();
  BEGIN
    PERFORM public.set_ai_feedback_status(main_id, 'merged', new_main);
    RAISE EXCEPTION 'Injected failure did not reject group merge';
  EXCEPTION WHEN SQLSTATE 'CM499' THEN NULL;
  END;
  DROP TRIGGER ai_feedback_test_reject_group_merge ON public.ai_feedback;
  IF (SELECT count(*) FROM public.ai_feedback WHERE id IN (child_one, child_two)
      AND merged_into_id = main_id) <> 2
    OR NOT EXISTS (SELECT 1 FROM public.ai_feedback WHERE id = main_id AND status = 'open' AND merged_into_id IS NULL) THEN
    RAISE EXCEPTION 'Failed group merge did not roll back child moves';
  END IF;

  PERFORM public.set_ai_feedback_status(main_id, 'merged', new_main);
  IF (SELECT count(*) FROM public.ai_feedback WHERE id IN (main_id, child_one, existing_child)
      AND status = 'merged' AND merged_into_id = new_main) <> 3
    OR NOT EXISTS (SELECT 1 FROM public.ai_feedback WHERE id = child_two AND status = 'affirmed' AND merged_into_id = new_main) THEN
    RAISE EXCEPTION 'Group merge did not preserve flat links and existing statuses';
  END IF;

  PERFORM public.set_ai_feedback_status(new_main, 'merged', latest_main);
  IF (SELECT count(*) FROM public.ai_feedback WHERE id IN (main_id, child_one, child_two, new_main, existing_child)
      AND merged_into_id = latest_main) <> 5
    OR NOT EXISTS (SELECT 1 FROM public.ai_feedback WHERE id = child_two AND status = 'affirmed') THEN
    RAISE EXCEPTION 'Repeated group merge did not move every linked entry';
  END IF;
  FOREACH terminal IN ARRAY ARRAY['resolved', 'dismissed', 'affirmed'] LOOP
    PERFORM public.set_ai_feedback_status(latest_main, terminal);
    IF (SELECT count(*) FROM public.ai_feedback WHERE id IN (main_id, child_one, child_two, new_main, existing_child)
        AND status = terminal AND merged_into_id = latest_main) <> 5 THEN
      RAISE EXCEPTION 'Terminal status % did not propagate after group merge', terminal;
    END IF;
    PERFORM public.set_ai_feedback_status(latest_main, 'open');
  END LOOP;

  PERFORM public.set_ai_feedback_status(child_one, 'merged', latest_main);
  DELETE FROM public.ai_feedback WHERE id = latest_main;
  IF NOT EXISTS (SELECT 1 FROM public.ai_feedback WHERE id = child_one AND status = 'open' AND merged_into_id IS NULL)
    OR NOT EXISTS (SELECT 1 FROM public.ai_feedback WHERE id = child_two AND status = 'affirmed' AND merged_into_id IS NULL) THEN
    RAISE EXCEPTION 'Deleting main feedback did not safely unlink children';
  END IF;
END $$;
ROLLBACK;
