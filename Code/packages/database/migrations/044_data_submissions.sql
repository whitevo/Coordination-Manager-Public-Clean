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
