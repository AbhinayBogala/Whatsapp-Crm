-- ============================================================
-- 061: Only the account owner may delete a conversation
--
-- Migration 017 let any agent+ delete conversations, but nothing in
-- the app used it. The inbox now has a "Delete chat" action that is
-- shown to owners only; this makes the database enforce the same
-- rule, so an agent or admin cannot delete a chat by calling the API
-- directly.
--
-- Not affected (they do not go through this policy):
--   - merge_duplicate_conversations() — SECURITY DEFINER
--   - cascades from deleting a contact or an account
--   - service-role code paths
--
-- Idempotent: safe to run more than once.
-- ============================================================

DROP POLICY IF EXISTS conversations_delete ON conversations;
CREATE POLICY conversations_delete ON conversations
  FOR DELETE USING (is_account_member(account_id, 'owner'));
