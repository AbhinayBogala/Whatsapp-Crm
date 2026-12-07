-- ============================================================
-- 082_read_receipts
--
-- Read receipts on WhatsApp: when someone on the team opens a chat,
-- DevilX marks the customer's messages as read, so they see blue ticks.
-- On by default; owners and admins can turn it off in
-- Settings → WhatsApp profile.
-- ============================================================

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS send_read_receipts BOOLEAN NOT NULL DEFAULT TRUE;
