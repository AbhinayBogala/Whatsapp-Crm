-- ============================================================
-- 063_optout_hours_scheduled_broadcasts
--
-- Three features:
--
-- 1. Opt-out (STOP / unsubscribe)
--    A contact who replies STOP is marked opted out. Broadcasts skip
--    opted-out contacts, so the WhatsApp number is not reported for
--    messaging people who asked to stop. START opts them back in.
--
-- 2. Business hours + away message
--    Outside the account's working hours, a customer who writes in gets
--    one away message (at most once per conversation every 12 hours).
--
-- 3. Scheduled broadcasts
--    `broadcasts.scheduled_at` and the 'scheduled' status already exist
--    (migration 001). A cron sends due broadcasts server-side. The header
--    media URL is stored so image/video/document templates can be sent
--    later without the browser.
--
-- RLS: no new policies. accounts_update (017) already limits account
-- settings to admins; contacts_update already allows agents to change
-- a contact's opt-out state by hand.
-- ============================================================

-- 1. Opt-out --------------------------------------------------

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS opted_out_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS opt_out_source TEXT;

ALTER TABLE public.contacts
  DROP CONSTRAINT IF EXISTS contacts_opt_out_source_check;
ALTER TABLE public.contacts
  ADD CONSTRAINT contacts_opt_out_source_check
  CHECK (opt_out_source IS NULL OR opt_out_source IN ('keyword', 'manual', 'api'));

CREATE INDEX IF NOT EXISTS contacts_opted_out_idx
  ON public.contacts (account_id)
  WHERE opted_out_at IS NOT NULL;

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS opt_out_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS opt_out_reply TEXT,
  ADD COLUMN IF NOT EXISTS opt_in_reply TEXT;

-- 2. Business hours + away message ----------------------------

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS business_hours_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS business_hours_timezone TEXT NOT NULL DEFAULT 'UTC',
  ADD COLUMN IF NOT EXISTS business_hours JSONB NOT NULL DEFAULT '{
    "mon": {"enabled": true,  "open": "09:00", "close": "18:00"},
    "tue": {"enabled": true,  "open": "09:00", "close": "18:00"},
    "wed": {"enabled": true,  "open": "09:00", "close": "18:00"},
    "thu": {"enabled": true,  "open": "09:00", "close": "18:00"},
    "fri": {"enabled": true,  "open": "09:00", "close": "18:00"},
    "sat": {"enabled": false, "open": "10:00", "close": "14:00"},
    "sun": {"enabled": false, "open": "10:00", "close": "14:00"}
  }'::jsonb,
  ADD COLUMN IF NOT EXISTS away_message TEXT;

ALTER TABLE public.accounts
  DROP CONSTRAINT IF EXISTS accounts_away_message_length;
ALTER TABLE public.accounts
  ADD CONSTRAINT accounts_away_message_length
  CHECK (away_message IS NULL OR char_length(away_message) <= 1024);

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS away_message_sent_at TIMESTAMPTZ;

-- 3. Scheduled broadcasts --------------------------------------

ALTER TABLE public.broadcasts
  ADD COLUMN IF NOT EXISTS header_media_url TEXT;

CREATE INDEX IF NOT EXISTS broadcasts_scheduled_due_idx
  ON public.broadcasts (scheduled_at)
  WHERE status = 'scheduled';
