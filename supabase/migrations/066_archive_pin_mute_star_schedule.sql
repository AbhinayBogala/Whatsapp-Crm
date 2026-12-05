-- ============================================================
-- 066_archive_pin_mute_star_schedule
--
--   1. Archive a chat (shared by the team): conversations.archived_at.
--      A new customer message brings it back to the inbox.
--   2. Pin and mute chats, per teammate (conversation_user_prefs).
--      A muted chat sends that teammate no push or browser alerts.
--   3. Star messages, per teammate (starred_messages).
--   4. Send a message later (scheduled_messages), sent by the cron job.
--   5. Voice note to text: messages.transcript.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Archive
-- ------------------------------------------------------------
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

-- ------------------------------------------------------------
-- 2. Pin + mute (each teammate's own choice)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversation_user_prefs (
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  pinned_at TIMESTAMPTZ,
  -- No alerts until this time. 'infinity' = muted until unmuted.
  muted_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversation_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_conversation_user_prefs_user
  ON public.conversation_user_prefs (user_id);

ALTER TABLE public.conversation_user_prefs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS conversation_user_prefs_select ON public.conversation_user_prefs;
CREATE POLICY conversation_user_prefs_select ON public.conversation_user_prefs
  FOR SELECT USING (user_id = auth.uid() AND is_account_member(account_id));

DROP POLICY IF EXISTS conversation_user_prefs_insert ON public.conversation_user_prefs;
CREATE POLICY conversation_user_prefs_insert ON public.conversation_user_prefs
  FOR INSERT WITH CHECK (
    user_id = auth.uid()
    AND is_account_member(account_id)
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = conversation_user_prefs.conversation_id
        AND c.account_id = conversation_user_prefs.account_id
    )
  );

DROP POLICY IF EXISTS conversation_user_prefs_update ON public.conversation_user_prefs;
CREATE POLICY conversation_user_prefs_update ON public.conversation_user_prefs
  FOR UPDATE USING (user_id = auth.uid() AND is_account_member(account_id))
  WITH CHECK (user_id = auth.uid() AND is_account_member(account_id));

DROP POLICY IF EXISTS conversation_user_prefs_delete ON public.conversation_user_prefs;
CREATE POLICY conversation_user_prefs_delete ON public.conversation_user_prefs
  FOR DELETE USING (user_id = auth.uid());

-- ------------------------------------------------------------
-- 3. Starred messages (each teammate's own)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.starred_messages (
  message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_starred_messages_user_conversation
  ON public.starred_messages (user_id, conversation_id, created_at DESC);

ALTER TABLE public.starred_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS starred_messages_select ON public.starred_messages;
CREATE POLICY starred_messages_select ON public.starred_messages
  FOR SELECT USING (user_id = auth.uid() AND is_account_member(account_id));

DROP POLICY IF EXISTS starred_messages_insert ON public.starred_messages;
CREATE POLICY starred_messages_insert ON public.starred_messages
  FOR INSERT WITH CHECK (
    user_id = auth.uid()
    AND is_account_member(account_id)
    AND EXISTS (
      SELECT 1
        FROM public.messages m
        JOIN public.conversations c ON c.id = m.conversation_id
       -- Qualified on purpose: messages has its own text message_id
       -- column (the WhatsApp id), which an unqualified name would hit.
       WHERE m.id = starred_messages.message_id
         AND c.id = starred_messages.conversation_id
         AND c.account_id = starred_messages.account_id
    )
  );

DROP POLICY IF EXISTS starred_messages_delete ON public.starred_messages;
CREATE POLICY starred_messages_delete ON public.starred_messages
  FOR DELETE USING (user_id = auth.uid());

-- ------------------------------------------------------------
-- 4. Send a message later
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.scheduled_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4096),
  send_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'cancelled')),
  error TEXT,
  sent_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The cron job looks up what is due.
CREATE INDEX IF NOT EXISTS idx_scheduled_messages_due
  ON public.scheduled_messages (send_at)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_scheduled_messages_conversation
  ON public.scheduled_messages (conversation_id, send_at);

ALTER TABLE public.scheduled_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS scheduled_messages_select ON public.scheduled_messages;
CREATE POLICY scheduled_messages_select ON public.scheduled_messages
  FOR SELECT USING (is_account_member(account_id));

-- Agents schedule as themselves, on a conversation of the same account.
DROP POLICY IF EXISTS scheduled_messages_insert ON public.scheduled_messages;
CREATE POLICY scheduled_messages_insert ON public.scheduled_messages
  FOR INSERT WITH CHECK (
    is_account_member(account_id, 'agent')
    AND created_by = auth.uid()
    AND status = 'pending'
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = scheduled_messages.conversation_id
        AND c.account_id = scheduled_messages.account_id
    )
  );

-- Agents can only cancel (status) a message that hasn't gone out. The
-- cron job sends with the service role.
DROP POLICY IF EXISTS scheduled_messages_update ON public.scheduled_messages;
CREATE POLICY scheduled_messages_update ON public.scheduled_messages
  FOR UPDATE USING (is_account_member(account_id, 'agent') AND status = 'pending')
  WITH CHECK (is_account_member(account_id, 'agent') AND status IN ('pending', 'cancelled'));
REVOKE UPDATE ON public.scheduled_messages FROM authenticated;
GRANT UPDATE (status, updated_at) ON public.scheduled_messages TO authenticated;

-- Tell the person who scheduled a message when it could not be sent.
ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'mention', 'snooze_ended', 'scheduled_failed'));

-- ------------------------------------------------------------
-- 5. Voice note to text
-- ------------------------------------------------------------
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS transcript TEXT;

-- ------------------------------------------------------------
-- redeem_invitation: the new tables hold the account's own data, so an
-- old account that has any of it must not be deleted on join. Same body
-- as migration 065 plus the three tables above.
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
    -- Migration 066.
    UNION ALL SELECT 1 FROM conversation_user_prefs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM starred_messages WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM scheduled_messages WHERE account_id = v_old_account_id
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
