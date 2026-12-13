-- Run only against a disposable database after the feedback baseline or migration 052.
DO $$ BEGIN
  IF current_database() NOT IN ('cm_fresh_smoke', 'cm_upgrade_smoke', 'ai_feedback_test') THEN
    RAISE EXCEPTION 'Requires a disposable AI feedback test database';
  END IF;
END $$;

BEGIN;
INSERT INTO auth.users(id) VALUES ('f3000000-0000-4000-8000-000000000001');
INSERT INTO public.users(id) VALUES ('f3000000-0000-4000-8000-000000000001');
INSERT INTO public.ai_feedback(user_id, user_prompt, ai_answer) VALUES
  ('f3000000-0000-4000-8000-000000000001', 'Legacy prompt', 'Answer');
INSERT INTO public.ai_feedback(user_id, user_prompt, ai_answer, source_path, source_surface) VALUES
  ('f3000000-0000-4000-8000-000000000001', 'New prompt', 'Answer', '/time-management', 'panel');
DO $$ BEGIN
  BEGIN
    INSERT INTO public.ai_feedback(user_id, user_prompt, ai_answer, source_path)
    VALUES ('f3000000-0000-4000-8000-000000000001', 'Invalid prompt', 'Answer', '/time-management');
    RAISE EXCEPTION 'A partial source was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
ROLLBACK;
