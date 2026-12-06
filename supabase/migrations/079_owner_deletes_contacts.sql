-- ============================================================
-- 079_owner_deletes_contacts
--
-- Only the business owner may delete contacts. Admins can still add and
-- edit them (078); agents and viewers only look. Deleting chats was
-- already owner-only (061) and stays that way.
--
-- Not affected: service-role code paths and the account-deletion
-- cascade.
--
-- Idempotent: safe to run more than once.
-- ============================================================

DROP POLICY IF EXISTS contacts_delete ON contacts;
CREATE POLICY contacts_delete ON contacts
  FOR DELETE USING (is_account_member(account_id, 'owner'));
