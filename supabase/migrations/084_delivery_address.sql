-- ============================================================
-- 084_delivery_address
--
-- Delivery addresses for WhatsApp orders:
--   * orders.shipping_address — where this order goes (name, phone,
--     house, area, landmark, city, state, pincode, full text).
--   * orders.address_status — none / requested / received. When a
--     customer sends a cart, DevilX asks for the address first and
--     sends the bill once it arrives.
--   * contacts.saved_address — the customer's last address, offered
--     again on their next order ("Same address" / "New address").
--   * payment_settings.ask_address — ask for the address before the
--     bill (on by default).
--   * payment_settings.sheets_webhook_url — optional Google Sheets sync
--     (a Google Apps Script web app the merchant deploys). Orders are
--     always stored here in the database; the sheet is a copy.
-- ============================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS shipping_address JSONB,
  ADD COLUMN IF NOT EXISTS address_status TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS address_requested_at TIMESTAMPTZ;

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_address_status_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_address_status_check CHECK (address_status IN ('none', 'requested', 'received'));

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_shipping_address_object;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_shipping_address_object
  CHECK (shipping_address IS NULL OR jsonb_typeof(shipping_address) = 'object');

-- The webhook looks up "this customer's order that is waiting for an
-- address" on every message they send while one is pending.
CREATE INDEX IF NOT EXISTS idx_orders_address_pending
  ON public.orders (account_id, contact_id, address_requested_at DESC)
  WHERE address_status = 'requested';

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS saved_address JSONB;

ALTER TABLE public.contacts DROP CONSTRAINT IF EXISTS contacts_saved_address_object;
ALTER TABLE public.contacts
  ADD CONSTRAINT contacts_saved_address_object
  CHECK (saved_address IS NULL OR jsonb_typeof(saved_address) = 'object');

ALTER TABLE public.payment_settings
  ADD COLUMN IF NOT EXISTS ask_address BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS sheets_webhook_url TEXT,
  ADD COLUMN IF NOT EXISTS sheets_last_sync_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sheets_last_error TEXT;
