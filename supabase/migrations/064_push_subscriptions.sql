-- ============================================================
-- 064_push_subscriptions
--
-- Web push (PWA) notifications. One row per device/browser a team
-- member turned push notifications on for. The server uses these to
-- alert agents about new customer messages even when DevilX is closed.
--
-- `endpoint` is the push service URL the browser handed out; `p256dh`
-- and `auth` are the keys the message is encrypted with. They only let
-- someone send a notification to that device, nothing more, but they
-- are still private: members can read and delete only their own rows.
-- The server writes and sends with the service role.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_success_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx
  ON public.push_subscriptions (user_id);
CREATE INDEX IF NOT EXISTS push_subscriptions_account_idx
  ON public.push_subscriptions (account_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS push_subscriptions_select ON public.push_subscriptions;
CREATE POLICY push_subscriptions_select ON public.push_subscriptions
  FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS push_subscriptions_delete ON public.push_subscriptions;
CREATE POLICY push_subscriptions_delete ON public.push_subscriptions
  FOR DELETE USING (auth.uid() = user_id);

-- No INSERT/UPDATE policy: subscriptions are saved through
-- /api/push/subscribe with the service role, which also checks the
-- caller's account membership.
