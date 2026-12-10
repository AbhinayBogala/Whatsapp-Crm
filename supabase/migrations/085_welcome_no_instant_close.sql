-- ============================================================
-- 085_welcome_no_instant_close
--
-- A "welcome" automation (trigger: first message / new contact) with a
-- Close Conversation step and nothing that makes it wait closed every
-- new chat the moment it started, so the team never saw it. The
-- builder now refuses to activate that setup; this removes the step
-- from automations already saved that way.
--
-- Only touches automations that have NO Wait step and NO wait-for-reply
-- menu, i.e. where the close really runs straight away.
-- ============================================================

DELETE FROM public.automation_steps s
USING public.automations a
WHERE s.automation_id = a.id
  AND s.step_type = 'close_conversation'
  AND a.trigger_type IN ('first_inbound_message', 'new_contact_created')
  AND NOT EXISTS (
    SELECT 1
    FROM public.automation_steps w
    WHERE w.automation_id = a.id
      AND (
        w.step_type = 'wait'
        OR (
          w.step_type IN ('send_buttons', 'send_list')
          AND (w.step_config ->> 'wait_for_reply') = 'true'
        )
      )
  );
