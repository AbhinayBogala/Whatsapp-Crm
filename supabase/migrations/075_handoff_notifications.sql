-- ============================================================
-- 075_handoff_notifications
--
-- A new notification type: 'handoff' — the AI agent or a flow handed a
-- chat to a person. The assigned agent, owners and admins (or the whole
-- team when nobody is assigned) get it in Notifications and as a push.
-- ============================================================

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'mention', 'snooze_ended', 'scheduled_failed', 'handoff'));
