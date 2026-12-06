-- ============================================================
-- 076_sync_profile_email
--
-- When someone changes their sign-in email (Settings → Profile) and
-- confirms it, Supabase updates auth.users.email only. Settings, team
-- lists and the platform admin dashboard read profiles.email, so they
-- kept showing the old address. This trigger copies the confirmed
-- address across, and the UPDATE below fixes anyone already out of step.
-- ============================================================

CREATE OR REPLACE FUNCTION public.sync_profile_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.email IS NOT NULL AND NEW.email IS DISTINCT FROM OLD.email THEN
    UPDATE public.profiles SET email = NEW.email WHERE user_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_email_changed ON auth.users;
CREATE TRIGGER on_auth_user_email_changed
  AFTER UPDATE OF email ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.sync_profile_email();

UPDATE public.profiles p
SET email = u.email
FROM auth.users u
WHERE u.id = p.user_id
  AND u.email IS NOT NULL
  AND p.email IS DISTINCT FROM u.email;
