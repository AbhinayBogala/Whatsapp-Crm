-- ============================================================
-- 072_gst
--
-- GST on orders.
--   * payment_settings.gst_mode — 'off', 'inclusive' (prices already
--     include GST; the bill shows the GST inside them) or 'exclusive'
--     (GST is added on top of the prices). Changeable any time; each
--     order keeps the mode it was made with.
--   * payment_settings.gst_default_rate — for products with no rate of
--     their own, and for manual orders.
--   * payment_settings.gstin — shown on the bill when set.
--   * product_gst — the GST rate per catalog product.
--   * orders.gst_amount / orders.gst_mode — the GST on this order and how
--     it was charged. With 'exclusive' it is part of orders.total; with
--     'inclusive' it is already inside the item prices.
-- ============================================================

ALTER TABLE public.payment_settings
  ADD COLUMN IF NOT EXISTS gst_mode TEXT NOT NULL DEFAULT 'off',
  ADD COLUMN IF NOT EXISTS gst_default_rate NUMERIC(5, 2) NOT NULL DEFAULT 18,
  ADD COLUMN IF NOT EXISTS gstin TEXT;

ALTER TABLE public.payment_settings DROP CONSTRAINT IF EXISTS payment_settings_gst_check;
ALTER TABLE public.payment_settings
  ADD CONSTRAINT payment_settings_gst_check
  CHECK (
    gst_mode IN ('off', 'inclusive', 'exclusive')
    AND gst_default_rate >= 0 AND gst_default_rate <= 100
    AND (gstin IS NULL OR gstin ~ '^[0-9A-Z]{15}$')
  );

CREATE TABLE IF NOT EXISTS public.product_gst (
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  retailer_id TEXT NOT NULL,
  rate        NUMERIC(5, 2) NOT NULL CHECK (rate >= 0 AND rate <= 100),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, retailer_id)
);

ALTER TABLE public.product_gst ENABLE ROW LEVEL SECURITY;

-- Everyone on the account can read it; only the server (service role) writes.
DROP POLICY IF EXISTS product_gst_select ON public.product_gst;
CREATE POLICY product_gst_select ON public.product_gst
  FOR SELECT USING (is_account_member(account_id));

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS gst_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gst_mode TEXT;

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_gst_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_gst_check
  CHECK (gst_amount >= 0 AND (gst_mode IS NULL OR gst_mode IN ('off', 'inclusive', 'exclusive')));
