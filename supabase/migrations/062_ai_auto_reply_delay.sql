-- AI auto-reply wait time.
--
-- How many seconds the AI agent waits after a customer message before it
-- replies. 0 = reply straight away (the previous behaviour). While it
-- waits, a newer customer message or a reply from a human agent cancels
-- this reply, so a customer who sends several messages in a row gets one
-- answer covering all of them. Capped at 120 s so the wait plus the AI
-- call fit inside the webhook's run time.

ALTER TABLE public.ai_configs
  ADD COLUMN IF NOT EXISTS auto_reply_delay_seconds integer NOT NULL DEFAULT 0;

ALTER TABLE public.ai_configs
  DROP CONSTRAINT IF EXISTS ai_configs_auto_reply_delay_seconds_check;

ALTER TABLE public.ai_configs
  ADD CONSTRAINT ai_configs_auto_reply_delay_seconds_check
  CHECK (auto_reply_delay_seconds BETWEEN 0 AND 120);
