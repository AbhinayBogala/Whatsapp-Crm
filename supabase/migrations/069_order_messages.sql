-- ============================================================
-- 069_order_messages
--
-- Customer messages for orders, editable per account:
--   * message_texts — the merchant's own wording for the bill, payment
--     reminder, payment received, order confirmed, shipped and
--     delivered messages. Keys the app doesn't know are ignored; a
--     missing key uses DevilX's default wording.
--   * auto_bill_on_order — when a customer sends a cart from the
--     WhatsApp catalog, reply at once with the itemized bill and a
--     "Pay now" button.
-- ============================================================

ALTER TABLE public.payment_settings
  ADD COLUMN IF NOT EXISTS message_texts JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS auto_bill_on_order BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE public.payment_settings DROP CONSTRAINT IF EXISTS payment_settings_message_texts_object;
ALTER TABLE public.payment_settings
  ADD CONSTRAINT payment_settings_message_texts_object CHECK (jsonb_typeof(message_texts) = 'object');

-- Stock: an order's items come off the catalog stock when it is paid or
-- confirmed, and go back if it is cancelled. This records which way it
-- went, so the same order is never counted twice.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS stock_applied BOOLEAN NOT NULL DEFAULT FALSE;
