-- ============================================================
-- 067_carousel_campaigns
--
-- WhatsApp Carousel Campaigns. Reuses the existing template and
-- broadcast machinery instead of parallel tables:
--
--   * A carousel template is a `message_templates` row whose cards live
--     in `carousel_cards` (JSONB array). The message bubble text stays in
--     `body_text`; Meta's carousel has no message-level header, footer or
--     buttons. Status, meta_template_id, rejection_reason and the template
--     webhook / sync flow are shared with every other template.
--
--   * A carousel campaign is a `broadcasts` row with
--     campaign_type = 'carousel'. Recipients, per-recipient Meta message
--     ids, delivered / read / failed status from the webhook, the
--     aggregate count trigger, scheduling, resume and opt-out handling
--     are all the existing broadcast pipeline.
--
-- Row Level Security is unchanged: both tables are already scoped to the
-- account (migration 017). Re-runnable.
-- ============================================================

ALTER TABLE public.message_templates
  ADD COLUMN IF NOT EXISTS carousel_cards JSONB;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'message_templates_carousel_cards_array'
  ) THEN
    ALTER TABLE public.message_templates
      ADD CONSTRAINT message_templates_carousel_cards_array
      CHECK (
        carousel_cards IS NULL
        OR (
          jsonb_typeof(carousel_cards) = 'array'
          AND jsonb_array_length(carousel_cards) BETWEEN 1 AND 10
        )
      );
  END IF;
END $$;

ALTER TABLE public.broadcasts
  ADD COLUMN IF NOT EXISTS campaign_type TEXT NOT NULL DEFAULT 'standard';

ALTER TABLE public.broadcasts
  ADD COLUMN IF NOT EXISTS description TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'broadcasts_campaign_type_check'
  ) THEN
    ALTER TABLE public.broadcasts
      ADD CONSTRAINT broadcasts_campaign_type_check
      CHECK (campaign_type IN ('standard', 'carousel'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'broadcasts_description_length'
  ) THEN
    ALTER TABLE public.broadcasts
      ADD CONSTRAINT broadcasts_description_length
      CHECK (description IS NULL OR char_length(description) <= 500);
  END IF;
END $$;

-- The Campaigns pages list one account's carousel campaigns, newest first.
CREATE INDEX IF NOT EXISTS broadcasts_account_campaign_type_idx
  ON public.broadcasts (account_id, campaign_type, created_at DESC);

-- Carousel templates are listed per account.
CREATE INDEX IF NOT EXISTS message_templates_account_carousel_idx
  ON public.message_templates (account_id)
  WHERE carousel_cards IS NOT NULL;
