-- ============================================================
-- 074_push_signed_out
--
-- Keep a device's push subscription when its user signs out, so
-- platform announcements still reach it. A signed-out device gets no
-- customer-chat alerts (those belong to whoever is signed in); signing
-- in again clears the flag.
-- ============================================================

ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS signed_out BOOLEAN NOT NULL DEFAULT FALSE;
