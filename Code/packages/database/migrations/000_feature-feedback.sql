-- Consolidated feature migration file: feature-feedback
-- Generated from incremental files for easier agent navigation.
-- Keep statements idempotent when adding future changes.

-- ============================================================
-- BEGIN SOURCE: 002_feedback.sql
-- ============================================================
-- ============================================================
-- Migration 002: Feedback System
-- Run this in the Supabase SQL Editor for existing databases.
-- ============================================================

-- ── Feedback table ────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Who submitted it (one of these will be set)
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,  -- web submissions
  discord_user_id TEXT,                                          -- bot submissions
  discord_username TEXT,                                         -- bot submissions

  -- Content
  message TEXT NOT NULL,
  category TEXT DEFAULT 'general' CHECK (category IN ('general', 'bug', 'feature', 'other')),
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'bot')),

  -- Admin management
  status TEXT DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'resolved', 'dismissed', 'affirmed')),
  admin_response TEXT,

  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_feedback_user_id ON feedback(user_id);
CREATE INDEX IF NOT EXISTS idx_feedback_status ON feedback(status);
CREATE INDEX IF NOT EXISTS idx_feedback_created_at ON feedback(created_at DESC);

ALTER TABLE feedback ENABLE ROW LEVEL SECURITY;

-- Users can see their own feedback
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'feedback' AND policyname = 'Users view own feedback') THEN
    CREATE POLICY "Users view own feedback" ON feedback
      FOR SELECT USING (auth.uid() = user_id);
  END IF;
END $$;

-- Users can insert their own feedback
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'feedback' AND policyname = 'Users insert own feedback') THEN
    CREATE POLICY "Users insert own feedback" ON feedback
      FOR INSERT WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;

-- Admins can see all feedback
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'feedback' AND policyname = 'Admins view all feedback') THEN
    CREATE POLICY "Admins view all feedback" ON feedback
      FOR SELECT USING (
        EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'admin')
      );
  END IF;
END $$;

-- Admins can update any feedback (status, admin_response)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'feedback' AND policyname = 'Admins update feedback') THEN
    CREATE POLICY "Admins update feedback" ON feedback
      FOR UPDATE USING (
        EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'admin')
      );
  END IF;
END $$;

-- Trigger for updated_at
DROP TRIGGER IF EXISTS trigger_feedback_updated_at ON feedback;
CREATE TRIGGER trigger_feedback_updated_at
  BEFORE UPDATE ON feedback
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE feedback IS 'User and Discord feedback submissions with admin management';


-- END SOURCE: 002_feedback.sql

-- ============================================================
-- BEGIN SOURCE: 003_feedback_responses.sql
-- ============================================================
-- ============================================================
-- Migration 003: Feedback Responses & Affirm Status
-- Adds threaded admin replies and 'affirmed' status to feedback.
-- Run this in the Supabase SQL Editor for existing databases.
-- ============================================================

-- ── 1. Add 'affirmed' to the feedback status constraint ───────

ALTER TABLE feedback DROP CONSTRAINT IF EXISTS feedback_status_check;
ALTER TABLE feedback ADD CONSTRAINT feedback_status_check
  CHECK (status IN ('open', 'reviewed', 'resolved', 'dismissed', 'affirmed'));

-- ── 2. Feedback responses table (threaded admin replies) ──────

CREATE TABLE IF NOT EXISTS feedback_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  feedback_id UUID NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
  admin_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_feedback_responses_feedback_id ON feedback_responses(feedback_id);
CREATE INDEX IF NOT EXISTS idx_feedback_responses_created_at ON feedback_responses(created_at ASC);

ALTER TABLE feedback_responses ENABLE ROW LEVEL SECURITY;

-- Users can view responses on feedback they can see
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'feedback_responses' AND policyname = 'Users view feedback responses') THEN
    CREATE POLICY "Users view feedback responses" ON feedback_responses
      FOR SELECT USING (
        EXISTS (
          SELECT 1 FROM feedback f
          WHERE f.id = feedback_responses.feedback_id
          AND (
            f.user_id = auth.uid()
            OR EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'admin')
          )
        )
      );
  END IF;
END $$;

-- Admins can insert responses
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'feedback_responses' AND policyname = 'Admins insert feedback responses') THEN
    CREATE POLICY "Admins insert feedback responses" ON feedback_responses
      FOR INSERT WITH CHECK (
        EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'admin')
      );
  END IF;
END $$;

-- Admins can update their own responses
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'feedback_responses' AND policyname = 'Admins update own responses') THEN
    CREATE POLICY "Admins update own responses" ON feedback_responses
      FOR UPDATE USING (
        admin_id = auth.uid()
        AND EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'admin')
      );
  END IF;
END $$;

-- Admins can delete their own responses
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'feedback_responses' AND policyname = 'Admins delete own responses') THEN
    CREATE POLICY "Admins delete own responses" ON feedback_responses
      FOR DELETE USING (
        admin_id = auth.uid()
        AND EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'admin')
      );
  END IF;
END $$;

-- Trigger for updated_at
DROP TRIGGER IF EXISTS trigger_feedback_responses_updated_at ON feedback_responses;
CREATE TRIGGER trigger_feedback_responses_updated_at
  BEFORE UPDATE ON feedback_responses
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE feedback_responses IS 'Admin responses to feedback items, supporting threaded conversations';


-- END SOURCE: 003_feedback_responses.sql

-- ============================================================
-- BEGIN SOURCE: 004_feedback_sort_preference.sql
-- ============================================================
-- ============================================================
-- Migration 004: Feedback Status Order Preference
-- Stores a per-user custom status group ordering for feedback.
-- Run this in the Supabase SQL Editor for existing databases.
-- ============================================================

-- Add feedback_status_order column to users table
-- Stores a JSON array of status strings defining the display order,
-- e.g. ["open","reviewed","affirmed","resolved","dismissed"]
-- Default: NULL (uses the built-in pipeline order)
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS feedback_status_order JSONB DEFAULT NULL;

COMMENT ON COLUMN public.users.feedback_status_order IS 'Custom status group ordering for the feedback page. JSON array of status strings, e.g. ["open","reviewed","affirmed","resolved","dismissed"]. NULL = default pipeline order.';


-- END SOURCE: 004_feedback_sort_preference.sql

-- ============================================================
-- BEGIN SOURCE: 009_feedback_agent_source.sql
-- ============================================================
-- Migration 009: Allow 'agent' as a feedback source
-- Extends the source CHECK constraint on the feedback table so that
-- AI agents can submit feedback via the Agent API.

ALTER TABLE feedback DROP CONSTRAINT IF EXISTS feedback_source_check;
ALTER TABLE feedback ADD CONSTRAINT feedback_source_check
  CHECK (source IN ('web', 'bot', 'agent'));


-- END SOURCE: 009_feedback_agent_source.sql

-- ============================================================
-- BEGIN SOURCE: 011_ai_feedback.sql
-- ============================================================
-- ============================================================
-- Migration 011: Multi-Role System + AI Feedback with Sentiment
-- 1. Converts single `role` TEXT column to `roles` JSONB array
--    so users can hold multiple roles (e.g. admin + oversight).
-- 2. Creates ai_feedback table for sentiment analysis on AI chat.
-- Run this in the Supabase SQL Editor for existing databases.
-- ============================================================

-- ── 1. Convert single role → multi-role JSONB array ───────────

-- Add new roles column (JSONB array of strings)
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS roles JSONB DEFAULT '["user"]'::jsonb;

-- Migrate existing role data into the array.
-- Admin/oversight get their role + 'user'; travelers get 'traveler'.
UPDATE public.users
SET roles = CASE
  WHEN role = 'admin'     THEN '["admin", "user"]'::jsonb
  WHEN role = 'oversight'  THEN '["oversight", "user"]'::jsonb
  WHEN role = 'traveler'   THEN '["traveler"]'::jsonb
  ELSE '["user"]'::jsonb
END
WHERE roles = '["user"]'::jsonb OR roles IS NULL;

-- Drop the old column constraint (no longer needed)
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;

-- Keep the old `role` column for now (backward compat) but it's no
-- longer the source of truth. New code reads `roles` JSONB array.

-- Helper function: check if a user has a specific role
CREATE OR REPLACE FUNCTION public.user_has_role(uid UUID, check_role TEXT)
RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = uid
    AND roles @> to_jsonb(check_role)
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = '';

COMMENT ON COLUMN public.users.roles IS 'JSONB array of role strings, e.g. ["admin","oversight","user"]. Replaces single-value role column.';

-- ── 2. Update existing RLS policies to use roles JSONB ────────

-- Feedback: admin SELECT
DROP POLICY IF EXISTS "Admins view all feedback" ON feedback;
CREATE POLICY "Admins view all feedback" ON feedback
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND roles @> '"admin"')
  );

-- Feedback: admin UPDATE
DROP POLICY IF EXISTS "Admins update feedback" ON feedback;
CREATE POLICY "Admins update feedback" ON feedback
  FOR UPDATE USING (
    EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND roles @> '"admin"')
  );

-- Feedback responses: user SELECT
DROP POLICY IF EXISTS "Users view feedback responses" ON feedback_responses;
CREATE POLICY "Users view feedback responses" ON feedback_responses
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM feedback f
      WHERE f.id = feedback_responses.feedback_id
      AND (
        f.user_id = auth.uid()
        OR EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND roles @> '"admin"')
      )
    )
  );

-- Feedback responses: admin INSERT
DROP POLICY IF EXISTS "Admins insert feedback responses" ON feedback_responses;
CREATE POLICY "Admins insert feedback responses" ON feedback_responses
  FOR INSERT WITH CHECK (
    EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND roles @> '"admin"')
  );

-- Feedback responses: admin UPDATE
DROP POLICY IF EXISTS "Admins update feedback responses" ON feedback_responses;
CREATE POLICY "Admins update feedback responses" ON feedback_responses
  FOR UPDATE USING (
    feedback_responses.admin_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND roles @> '"admin"')
  );

-- Feedback responses: admin DELETE
DROP POLICY IF EXISTS "Admins delete feedback responses" ON feedback_responses;
CREATE POLICY "Admins delete feedback responses" ON feedback_responses
  FOR DELETE USING (
    feedback_responses.admin_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND roles @> '"admin"')
  );

-- ── 3. AI Feedback table ──────────────────────────────────────

CREATE TABLE IF NOT EXISTS ai_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Who submitted it
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,

  -- The conversation context
  user_prompt TEXT NOT NULL,
  ai_answer TEXT NOT NULL,

  -- Sentiment grid values (-1.0 to 1.0 on each axis)
  -- Y-axis: valence (1 = good, -1 = bad, 0 = unknown/neutral)
  -- X-axis: trust   (1 = trust, -1 = untrust, 0 = unknown/neutral)
  sentiment_valence NUMERIC(4,2) DEFAULT 0 CHECK (sentiment_valence BETWEEN -1 AND 1),
  sentiment_trust   NUMERIC(4,2) DEFAULT 0 CHECK (sentiment_trust BETWEEN -1 AND 1),

  -- Written feedback
  feedback_text TEXT,

  -- Admin management (same statuses as normal feedback)
  status TEXT DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'resolved', 'dismissed', 'affirmed')),
  admin_response TEXT,

  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_feedback_user_id ON ai_feedback(user_id);
CREATE INDEX IF NOT EXISTS idx_ai_feedback_status ON ai_feedback(status);
CREATE INDEX IF NOT EXISTS idx_ai_feedback_created_at ON ai_feedback(created_at DESC);

ALTER TABLE ai_feedback ENABLE ROW LEVEL SECURITY;

-- Users can see their own AI feedback
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'ai_feedback' AND policyname = 'Users view own ai feedback') THEN
    CREATE POLICY "Users view own ai feedback" ON ai_feedback
      FOR SELECT USING (auth.uid() = user_id);
  END IF;
END $$;

-- Users can insert their own AI feedback
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'ai_feedback' AND policyname = 'Users insert own ai feedback') THEN
    CREATE POLICY "Users insert own ai feedback" ON ai_feedback
      FOR INSERT WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;

-- Admins can see all AI feedback
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'ai_feedback' AND policyname = 'Admins view all ai feedback') THEN
    CREATE POLICY "Admins view all ai feedback" ON ai_feedback
      FOR SELECT USING (
        EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND roles @> '"admin"')
      );
  END IF;
END $$;

-- Admins can update any AI feedback (status, admin_response)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'ai_feedback' AND policyname = 'Admins update ai feedback') THEN
    CREATE POLICY "Admins update ai feedback" ON ai_feedback
      FOR UPDATE USING (
        EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND roles @> '"admin"')
      );
  END IF;
END $$;

-- Oversight users can see all AI feedback (read-only)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'ai_feedback' AND policyname = 'Oversight view all ai feedback') THEN
    CREATE POLICY "Oversight view all ai feedback" ON ai_feedback
      FOR SELECT USING (
        EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND roles @> '"oversight"')
      );
  END IF;
END $$;

-- Trigger for updated_at
DROP TRIGGER IF EXISTS trigger_ai_feedback_updated_at ON ai_feedback;
CREATE TRIGGER trigger_ai_feedback_updated_at
  BEFORE UPDATE ON ai_feedback
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE ai_feedback IS 'AI chat sentiment feedback with 2D grid (valence/trust) and admin management';


-- END SOURCE: 011_ai_feedback.sql

-- BEGIN SOURCE: 051_ai_feedback_workflow.sql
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
-- END SOURCE: 051_ai_feedback_workflow.sql

-- BEGIN SOURCE: 052_ai_feedback_replay_source.sql
-- Record only the source route and surface; older feedback remains unlocated.
ALTER TABLE public.ai_feedback ADD COLUMN IF NOT EXISTS source_path TEXT;
ALTER TABLE public.ai_feedback ADD COLUMN IF NOT EXISTS source_surface TEXT;

ALTER TABLE public.ai_feedback DROP CONSTRAINT IF EXISTS ai_feedback_source_check;
ALTER TABLE public.ai_feedback ADD CONSTRAINT ai_feedback_source_check CHECK (
  (source_path IS NULL AND source_surface IS NULL)
  OR (source_path IS NOT NULL AND source_surface IS NOT NULL AND source_surface IN ('panel', 'chat', 'mailbox_reply'))
);
-- END SOURCE: 052_ai_feedback_replay_source.sql

-- BEGIN SOURCE: 053_ai_feedback_page_size.sql
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS ai_feedback_page_size INTEGER
  CHECK (ai_feedback_page_size IN (5, 10, 25, 50));
-- END SOURCE: 053_ai_feedback_page_size.sql

-- BEGIN SOURCE: 055_ai_feedback_group_merge.sql
-- Move entire AI feedback groups while keeping links flat.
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
    SELECT * INTO v_target FROM public.ai_feedback WHERE id = p_merged_into_id FOR UPDATE;
    IF NOT FOUND OR v_target.status NOT IN ('open', 'moved_to_dev') OR v_target.merged_into_id IS NOT NULL THEN
      RAISE EXCEPTION 'Select an active main feedback item' USING ERRCODE = 'CM409';
    END IF;
    UPDATE public.ai_feedback SET merged_into_id = p_merged_into_id WHERE merged_into_id = p_id;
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
-- END SOURCE: 055_ai_feedback_group_merge.sql

-- BEGIN SOURCE: 045_feedback_support_category.sql
-- ============================================================
-- Add 'support' to the feedback category check constraint
ALTER TABLE feedback DROP CONSTRAINT IF EXISTS feedback_category_check;
ALTER TABLE feedback ADD CONSTRAINT feedback_category_check
  CHECK (category IN ('general', 'bug', 'feature', 'support', 'other'));


-- END SOURCE: 045_feedback_support_category.sql

-- ============================================================
-- BEGIN SOURCE: 058_feedback_attachments.sql
-- ============================================================
-- Migration 058: Add attachments column to feedback table
-- Stores an array of base64 data URLs for images attached to feedback/support requests.

ALTER TABLE feedback ADD COLUMN IF NOT EXISTS attachments JSONB DEFAULT '[]'::jsonb;


-- END SOURCE: 058_feedback_attachments.sql


-- ============================================================
-- BEGIN SOURCE: 044_data_submissions.sql
-- ============================================================
-- Migration 044: Generic schema-checked data submissions
-- Stores structured JSON submissions sent by external sites (for example the
-- Swarm Archive timeline change sets). Every (source, kind, schema_version)
-- is validated by a registered validator in the API before insert.
-- Access is service-role only (API); RLS denies all direct client access.
-- IP addresses are never stored.

CREATE TABLE IF NOT EXISTS public.data_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL CHECK (char_length(source) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (char_length(kind) BETWEEN 1 AND 64),
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  target TEXT NULL CHECK (target IS NULL OR char_length(target) <= 200),
  payload JSONB NOT NULL CHECK (octet_length(payload::text) <= 65536),
  note TEXT NULL CHECK (note IS NULL OR char_length(note) <= 2000),
  contact TEXT NULL CHECK (contact IS NULL OR char_length(contact) <= 200),
  submitter_user_id UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  submitter_name TEXT NULL CHECK (submitter_name IS NULL OR char_length(submitter_name) <= 200),
  status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'reviewed', 'accepted', 'rejected')),
  reviewer_note TEXT NULL CHECK (reviewer_note IS NULL OR char_length(reviewer_note) <= 2000),
  reviewed_by UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_data_submissions_source_kind_created
  ON public.data_submissions (source, kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_data_submissions_status
  ON public.data_submissions (status);
CREATE INDEX IF NOT EXISTS idx_data_submissions_created
  ON public.data_submissions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_data_submissions_submitter_user_id
  ON public.data_submissions (submitter_user_id)
  WHERE submitter_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_data_submissions_reviewed_by
  ON public.data_submissions (reviewed_by)
  WHERE reviewed_by IS NOT NULL;

ALTER TABLE public.data_submissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Deny all direct access to data submissions" ON public.data_submissions;
CREATE POLICY "Deny all direct access to data submissions" ON public.data_submissions
  FOR ALL USING (false) WITH CHECK (false);

REVOKE ALL PRIVILEGES ON TABLE public.data_submissions FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.data_submissions
  IS 'Schema-checked JSON submissions from external sites, reviewed by admins. Service role only; never stores IP addresses.';
COMMENT ON COLUMN public.data_submissions.payload
  IS 'Validated and normalised payload for the registered (source, kind, schema_version) validator.';


-- END SOURCE: 044_data_submissions.sql
