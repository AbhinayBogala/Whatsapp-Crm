-- ============================================================
-- 071_delivery_charges
--
-- Delivery (shipping) charges on orders.
--   * payment_settings.delivery_fee — added to every new order; 0 = none.
--   * payment_settings.free_delivery_above — orders whose items come to
--     at least this much ship free; NULL = never free.
--   * orders.delivery_fee — this order's charge. orders.total includes it,
--     so the items' subtotal is total - delivery_fee.
-- ============================================================

ALTER TABLE public.payment_settings
  ADD COLUMN IF NOT EXISTS delivery_fee NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS free_delivery_above NUMERIC(12, 2);

ALTER TABLE public.payment_settings DROP CONSTRAINT IF EXISTS payment_settings_delivery_fee_check;
ALTER TABLE public.payment_settings
  ADD CONSTRAINT payment_settings_delivery_fee_check
  CHECK (delivery_fee >= 0 AND (free_delivery_above IS NULL OR free_delivery_above >= 0));

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_fee NUMERIC(12, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_delivery_fee_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_delivery_fee_check CHECK (delivery_fee >= 0);
