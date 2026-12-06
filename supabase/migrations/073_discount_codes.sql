-- ============================================================
-- 073_discount_codes
--
-- Discount codes for WhatsApp orders.
--   * discount_codes — the shop's codes: percent or amount off, an
--     optional minimum order, cap, end date and usage limit, and
--     once-per-customer. Codes are stored in upper case, unique per account.
--   * orders.discount_code / orders.discount_amount — the code used and
--     what it took off. orders.total already has it taken out; GST is
--     worked out on the discounted prices.
-- Usage is counted from orders (cancelled orders don't count), so there
-- is no counter to drift.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.discount_codes (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  code              TEXT NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{2,29}$'),
  kind              TEXT NOT NULL CHECK (kind IN ('percent', 'amount')),
  value             NUMERIC(12, 2) NOT NULL CHECK (value > 0),
  min_order         NUMERIC(12, 2) CHECK (min_order IS NULL OR min_order >= 0),
  max_discount      NUMERIC(12, 2) CHECK (max_discount IS NULL OR max_discount >= 0),
  expires_at        TIMESTAMPTZ,
  usage_limit       INTEGER CHECK (usage_limit IS NULL OR usage_limit >= 1),
  once_per_customer BOOLEAN NOT NULL DEFAULT FALSE,
  active            BOOLEAN NOT NULL DEFAULT TRUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (kind <> 'percent' OR value <= 100),
  UNIQUE (account_id, code)
);

ALTER TABLE public.discount_codes ENABLE ROW LEVEL SECURITY;

-- Everyone on the account can read them; only the server (service role) writes.
DROP POLICY IF EXISTS discount_codes_select ON public.discount_codes;
CREATE POLICY discount_codes_select ON public.discount_codes
  FOR SELECT USING (is_account_member(account_id));

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS discount_code TEXT,
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_discount_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_discount_check CHECK (discount_amount >= 0);

CREATE INDEX IF NOT EXISTS orders_discount_code_idx
  ON public.orders (account_id, discount_code)
  WHERE discount_code IS NOT NULL;
