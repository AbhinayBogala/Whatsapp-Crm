-- ============================================================
-- 083: Bug reports to the platform admin
--
-- Anyone signed in can report a problem (title, description, up to
-- three screenshots or screen recordings). Reports go to the platform
-- admin's Master control page.
--
-- The table has RLS on and NO client policies: reports are written and
-- read only through the API routes with the service role, after the
-- caller is checked (any account member may file; only platform admins
-- may read). Attachments live in a PRIVATE bucket; a reporter may only
-- upload into their own `user-<uid>/` folder, and the admin views them
-- through short-lived signed URLs.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.bug_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reporter_name TEXT,
  reporter_email TEXT,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 150),
  body TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 5000),
  -- [{ "path": "user-<uid>/…", "type": "image" | "video", "name": "…", "size": 123 }]
  attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  page_url TEXT,
  user_agent TEXT,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_progress', 'resolved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS bug_reports_created_at_idx
  ON public.bug_reports (created_at DESC);

ALTER TABLE public.bug_reports ENABLE ROW LEVEL SECURITY;

-- Private bucket for screenshots / recordings: 50 MB per file.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'bug-reports',
  'bug-reports',
  false,
  52428800,
  ARRAY[
    'image/png', 'image/jpeg', 'image/webp', 'image/gif',
    'video/mp4', 'video/quicktime', 'video/webm'
  ]
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "bug-reports: upload to own folder" ON storage.objects;
CREATE POLICY "bug-reports: upload to own folder"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'bug-reports'
    AND (storage.foldername(name))[1] = 'user-' || auth.uid()::text
  );
