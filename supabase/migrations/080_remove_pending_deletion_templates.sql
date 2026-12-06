-- ============================================================
-- 080_remove_pending_deletion_templates
--
-- Templates deleted from DevilX used to come back as "Pending deletion":
-- Meta keeps a deleted template in that state for a while and its status
-- webhook re-created the row. The webhook and "Sync from Meta" now drop
-- such templates instead; this removes the ones already stuck.
--
-- Idempotent: safe to run more than once.
-- ============================================================

DELETE FROM public.message_templates WHERE status = 'PENDING_DELETION';
