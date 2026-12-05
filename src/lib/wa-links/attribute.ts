import type { SupabaseClient } from '@supabase/supabase-js';

import { extractLinkRef } from './link';

/**
 * Credit a new chat to the WhatsApp link whose ref code is in the
 * customer's message, and add the link's tag to the contact. Only the
 * first credit counts (the RPC checks conversations.source_link_id).
 * Best-effort; never throws.
 */
export async function attributeInboundToLink(
  db: SupabaseClient,
  args: { conversationId: string; contactId: string; text: string | null | undefined },
): Promise<boolean> {
  const code = extractLinkRef(args.text);
  if (!code) return false;
  try {
    const { data, error } = await db.rpc('wa_link_attribute', {
      p_conversation_id: args.conversationId,
      p_code: code,
    });
    if (error) {
      console.warn('[wa-links] attribution failed:', error.message);
      return false;
    }
    const row = Array.isArray(data) ? data[0] : null;
    if (!row?.out_link_id) return false;
    if (row.out_tag_id) {
      const { error: tagError } = await db
        .from('contact_tags')
        .upsert(
          { contact_id: args.contactId, tag_id: row.out_tag_id },
          { onConflict: 'contact_id,tag_id', ignoreDuplicates: true },
        );
      if (tagError) console.warn('[wa-links] tagging failed:', tagError.message);
    }
    return true;
  } catch (err) {
    console.warn('[wa-links] attribution threw:', err instanceof Error ? err.message : err);
    return false;
  }
}
