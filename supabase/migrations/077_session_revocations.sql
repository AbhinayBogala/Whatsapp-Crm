-- ============================================================
-- 077_session_revocations
--
-- "Sign out of all devices" (Settings → Profile) revokes every refresh
-- token, but a device that's already open keeps a valid access token for
-- up to an hour and wouldn't notice. This row records when the user asked;
-- every open tab and installed app watches its own row over Realtime and
-- signs out the moment it changes. A device that signs in afterwards has
-- a newer token, so it stays signed in.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.session_revocations (
  user_id    UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.session_revocations ENABLE ROW LEVEL SECURITY;

-- Each user reads only their own row. Writes go through the service role
-- (/api/auth/sign-out-all), which uses the server clock.
DROP POLICY IF EXISTS session_revocations_select_own ON public.session_revocations;
CREATE POLICY session_revocations_select_own ON public.session_revocations
  FOR SELECT USING (auth.uid() = user_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'session_revocations'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.session_revocations;
  END IF;
END $$;
