-- ============================================================
-- 065_snooze_notes_links_catalog
--
-- Four inbox features:
--   1. Snooze a conversation until a time (conversations.snoozed_until).
--   2. Private team notes on a conversation, with @mentions that create
--      a notification for the person mentioned (conversation_notes).
--   3. Trackable WhatsApp links / QR codes (wa_links): a short link on
--      our domain counts clicks, then opens WhatsApp with a pre-filled
--      message carrying a ref code; a chat that starts with that code is
--      credited to the link (conversations.source_link_id).
--   4. WhatsApp catalog: send products from the Meta catalog linked to
--      the WhatsApp account (whatsapp_config.catalog_id) and record the
--      orders customers place from it (orders, messages.commerce_payload).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Snooze
-- ------------------------------------------------------------
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS snoozed_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS snoozed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

-- The cron job looks up snoozes that are due.
CREATE INDEX IF NOT EXISTS idx_conversations_snoozed_until
  ON public.conversations (snoozed_until)
  WHERE snoozed_until IS NOT NULL;

-- New notification kinds: someone @mentioned you in a note, and a chat
-- you snoozed is back.
ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'mention', 'snooze_ended'));

-- ------------------------------------------------------------
-- 2. Private team notes
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversation_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  author_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  -- user_ids of the teammates @mentioned in the note.
  mentions UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conversation_notes_conversation
  ON public.conversation_notes (conversation_id, created_at);

ALTER TABLE public.conversation_notes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS conversation_notes_select ON public.conversation_notes;
CREATE POLICY conversation_notes_select ON public.conversation_notes
  FOR SELECT USING (is_account_member(account_id));

-- Agents write notes as themselves, on a conversation of the same account.
DROP POLICY IF EXISTS conversation_notes_insert ON public.conversation_notes;
CREATE POLICY conversation_notes_insert ON public.conversation_notes
  FOR INSERT WITH CHECK (
    is_account_member(account_id, 'agent')
    AND author_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = conversation_id AND c.account_id = conversation_notes.account_id
    )
  );

-- Only the author can delete their note.
DROP POLICY IF EXISTS conversation_notes_delete ON public.conversation_notes;
CREATE POLICY conversation_notes_delete ON public.conversation_notes
  FOR DELETE USING (author_id = auth.uid() AND is_account_member(account_id, 'agent'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'conversation_notes'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.conversation_notes;
  END IF;
EXCEPTION WHEN undefined_object THEN
  -- No realtime publication (plain Postgres): notes still load on open.
  NULL;
END $$;

-- ------------------------------------------------------------
-- 3. WhatsApp links / QR codes
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.wa_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  -- Short public code used in /w/<code> and in the message's ref tag.
  code TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Za-z0-9]{4,16}$'),
  -- Business WhatsApp number, digits only with country code.
  phone TEXT NOT NULL CHECK (phone ~ '^[0-9]{7,15}$'),
  message TEXT NOT NULL DEFAULT '' CHECK (char_length(message) <= 1000),
  -- Tag added to the contact when a chat comes in through this link.
  tag_id UUID REFERENCES public.tags(id) ON DELETE SET NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  chats INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wa_links_account ON public.wa_links (account_id, created_at DESC);

ALTER TABLE public.wa_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS wa_links_select ON public.wa_links;
CREATE POLICY wa_links_select ON public.wa_links
  FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS wa_links_insert ON public.wa_links;
CREATE POLICY wa_links_insert ON public.wa_links
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS wa_links_update ON public.wa_links;
CREATE POLICY wa_links_update ON public.wa_links
  FOR UPDATE USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS wa_links_delete ON public.wa_links;
CREATE POLICY wa_links_delete ON public.wa_links
  FOR DELETE USING (is_account_member(account_id, 'agent'));

-- Counters are only changed by the server (service role), never by clients.
REVOKE UPDATE ON public.wa_links FROM authenticated;
GRANT UPDATE (name, phone, message, tag_id, updated_at) ON public.wa_links TO authenticated;

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS source_link_id UUID REFERENCES public.wa_links(id) ON DELETE SET NULL;

-- Count a click and return where to send the visitor. One UPDATE, so
-- concurrent clicks never lose a count. Service role only.
CREATE OR REPLACE FUNCTION public.wa_link_hit(p_code TEXT)
RETURNS TABLE (phone TEXT, message TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.wa_links
     SET clicks = clicks + 1
   WHERE code = p_code
  RETURNING wa_links.phone, wa_links.message;
$$;
REVOKE ALL ON FUNCTION public.wa_link_hit(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wa_link_hit(TEXT) TO service_role;

-- Credit a conversation to a link, once. Returns the link's tag (or
-- NULL) when this call made the credit, nothing otherwise.
CREATE OR REPLACE FUNCTION public.wa_link_attribute(p_conversation_id UUID, p_code TEXT)
RETURNS TABLE (out_link_id UUID, out_tag_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_link public.wa_links%ROWTYPE;
BEGIN
  SELECT l.* INTO v_link
    FROM public.wa_links l
    JOIN public.conversations c ON c.account_id = l.account_id
   WHERE l.code = p_code AND c.id = p_conversation_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.conversations
     SET source_link_id = v_link.id
   WHERE id = p_conversation_id AND source_link_id IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.wa_links SET chats = chats + 1 WHERE id = v_link.id;
  out_link_id := v_link.id;
  out_tag_id := v_link.tag_id;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.wa_link_attribute(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wa_link_attribute(UUID, TEXT) TO service_role;

-- ------------------------------------------------------------
-- 4. WhatsApp catalog: products out, orders in
-- ------------------------------------------------------------
ALTER TABLE public.whatsapp_config
  ADD COLUMN IF NOT EXISTS catalog_id TEXT;

-- Product messages we sent and orders customers placed, as structured
-- data so the thread can show product cards and order details.
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS commerce_payload JSONB;

ALTER TABLE public.messages
  DROP CONSTRAINT IF EXISTS messages_content_type_check;
ALTER TABLE public.messages
  ADD CONSTRAINT messages_content_type_check
  CHECK (content_type IN (
    'text', 'image', 'document', 'audio', 'video',
    'location', 'template', 'interactive', 'product', 'order'
  ));

CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE CASCADE,
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  catalog_id TEXT,
  -- [{ product_retailer_id, name?, quantity, item_price, currency }]
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  total NUMERIC(14, 2),
  currency TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'confirmed', 'shipped', 'delivered', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_account_created ON public.orders (account_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_message ON public.orders (message_id) WHERE message_id IS NOT NULL;

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS orders_select ON public.orders;
CREATE POLICY orders_select ON public.orders
  FOR SELECT USING (is_account_member(account_id));
-- Agents move an order along (status only). Orders are created by the
-- webhook with the service role.
DROP POLICY IF EXISTS orders_update ON public.orders;
CREATE POLICY orders_update ON public.orders
  FOR UPDATE USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));
REVOKE UPDATE ON public.orders FROM authenticated;
GRANT UPDATE (status, updated_at) ON public.orders TO authenticated;

-- ------------------------------------------------------------
-- redeem_invitation: the new tables hold the account's own data, so an
-- old account that has any of it must not be deleted on join. Same body
-- as migration 047 plus the three tables above.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    -- Migration 065.
    UNION ALL SELECT 1 FROM conversation_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM wa_links WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM orders WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;
