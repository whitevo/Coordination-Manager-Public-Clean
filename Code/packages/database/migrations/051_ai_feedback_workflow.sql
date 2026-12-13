-- AI feedback status groups and atomic merge propagation.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS ai_feedback_status_order JSONB;
ALTER TABLE public.ai_feedback ADD COLUMN IF NOT EXISTS merged_into_id UUID REFERENCES public.ai_feedback(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_ai_feedback_merged_into_id ON public.ai_feedback(merged_into_id);

ALTER TABLE public.ai_feedback DROP CONSTRAINT IF EXISTS ai_feedback_status_check;
UPDATE public.ai_feedback SET status = 'open' WHERE status = 'reviewed';
ALTER TABLE public.ai_feedback ADD CONSTRAINT ai_feedback_status_check
  CHECK (status IN ('open', 'moved_to_dev', 'resolved', 'dismissed', 'affirmed', 'merged'));
ALTER TABLE public.ai_feedback DROP CONSTRAINT IF EXISTS ai_feedback_merge_check;
ALTER TABLE public.ai_feedback ADD CONSTRAINT ai_feedback_merge_check
  CHECK (merged_into_id IS DISTINCT FROM id AND (status <> 'merged' OR merged_into_id IS NOT NULL));

CREATE OR REPLACE FUNCTION public.set_ai_feedback_status(
  p_id UUID, p_status TEXT, p_merged_into_id UUID DEFAULT NULL,
  p_admin_response TEXT DEFAULT NULL, p_update_response BOOLEAN DEFAULT FALSE
)
RETURNS public.ai_feedback
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_item public.ai_feedback;
  v_target public.ai_feedback;
BEGIN
  -- Serialize group changes so a merge cannot race a terminal status update.
  PERFORM pg_catalog.pg_advisory_xact_lock(138005, 51);
  IF p_status IS NULL OR p_status NOT IN ('open', 'moved_to_dev', 'resolved', 'dismissed', 'affirmed', 'merged') THEN
    RAISE EXCEPTION 'Invalid AI feedback status' USING ERRCODE = 'CM400';
  END IF;
  SELECT * INTO v_item FROM public.ai_feedback WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AI feedback not found' USING ERRCODE = 'CM404';
  END IF;
  IF p_status = 'merged' THEN
    IF p_merged_into_id IS NULL OR p_merged_into_id = p_id THEN
      RAISE EXCEPTION 'Select a different main feedback item' USING ERRCODE = 'CM400';
    END IF;
    IF EXISTS (SELECT 1 FROM public.ai_feedback WHERE merged_into_id = p_id) THEN
      RAISE EXCEPTION 'A main feedback item with linked entries cannot be merged' USING ERRCODE = 'CM409';
    END IF;
    SELECT * INTO v_target FROM public.ai_feedback WHERE id = p_merged_into_id FOR UPDATE;
    IF NOT FOUND OR v_target.status NOT IN ('open', 'moved_to_dev') OR v_target.merged_into_id IS NOT NULL THEN
      RAISE EXCEPTION 'Select an active main feedback item' USING ERRCODE = 'CM409';
    END IF;
    UPDATE public.ai_feedback SET status = p_status, merged_into_id = p_merged_into_id,
      admin_response = CASE WHEN p_update_response THEN p_admin_response ELSE admin_response END
      WHERE id = p_id RETURNING * INTO v_item;
  ELSE
    UPDATE public.ai_feedback SET status = p_status, merged_into_id = NULL,
      admin_response = CASE WHEN p_update_response THEN p_admin_response ELSE admin_response END
      WHERE id = p_id RETURNING * INTO v_item;
    IF p_status IN ('resolved', 'dismissed', 'affirmed') AND v_item.merged_into_id IS NULL THEN
      UPDATE public.ai_feedback SET status = p_status WHERE merged_into_id = p_id;
    END IF;
  END IF;
  RETURN v_item;
END;
$$;
REVOKE ALL ON FUNCTION public.set_ai_feedback_status(UUID, TEXT, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_ai_feedback_status(UUID, TEXT, UUID, TEXT, BOOLEAN) TO service_role;

CREATE OR REPLACE FUNCTION public.lock_ai_feedback_deletes()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(138005, 51);
  RETURN NULL;
END;
$$;
CREATE OR REPLACE FUNCTION public.unlink_deleted_ai_feedback()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.ai_feedback
    SET merged_into_id = NULL, status = CASE WHEN status = 'merged' THEN 'open' ELSE status END
    WHERE merged_into_id = OLD.id;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS ai_feedback_delete_lock ON public.ai_feedback;
CREATE TRIGGER ai_feedback_delete_lock BEFORE DELETE ON public.ai_feedback
  FOR EACH STATEMENT EXECUTE FUNCTION public.lock_ai_feedback_deletes();
DROP TRIGGER IF EXISTS ai_feedback_unlink_deleted ON public.ai_feedback;
CREATE TRIGGER ai_feedback_unlink_deleted BEFORE DELETE ON public.ai_feedback
  FOR EACH ROW EXECUTE FUNCTION public.unlink_deleted_ai_feedback();
