-- ============================================================
-- 081_orders_survive_chat_delete
--
-- Orders used to be deleted together with their chat (and so with
-- their contact, whose chats are deleted with it). An order is a
-- business record: keep it, and only unlink it from the chat.
-- orders.contact_id already works this way (ON DELETE SET NULL).
-- ============================================================

DO $$
DECLARE
  v_name TEXT;
BEGIN
  -- Drop the existing foreign key on orders.conversation_id, whatever
  -- it is called.
  FOR v_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_attribute a
      ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.conrelid = 'public.orders'::regclass
      AND c.contype = 'f'
      AND a.attname = 'conversation_id'
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', v_name);
  END LOOP;
END $$;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_conversation_id_fkey
  FOREIGN KEY (conversation_id) REFERENCES public.conversations(id)
  ON DELETE SET NULL;
