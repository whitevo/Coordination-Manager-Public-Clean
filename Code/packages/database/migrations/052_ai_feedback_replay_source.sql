-- Record only the source route and surface; older feedback remains unlocated.
ALTER TABLE public.ai_feedback ADD COLUMN IF NOT EXISTS source_path TEXT;
ALTER TABLE public.ai_feedback ADD COLUMN IF NOT EXISTS source_surface TEXT;

ALTER TABLE public.ai_feedback DROP CONSTRAINT IF EXISTS ai_feedback_source_check;
ALTER TABLE public.ai_feedback ADD CONSTRAINT ai_feedback_source_check CHECK (
  (source_path IS NULL AND source_surface IS NULL)
  OR (source_path IS NOT NULL AND source_surface IS NOT NULL AND source_surface IN ('panel', 'chat', 'mailbox_reply'))
);
