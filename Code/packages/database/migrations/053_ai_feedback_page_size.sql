ALTER TABLE public.users ADD COLUMN IF NOT EXISTS ai_feedback_page_size INTEGER
  CHECK (ai_feedback_page_size IN (5, 10, 25, 50));
