import type { SupabaseClient } from '@supabase/supabase-js';

import { extractLinkRef, matchLinkByMessage } from './link';

/** The code of the account's link whose message the customer sent. */
async function findLinkCodeByMessage(
  db: SupabaseClient,
  conversationId: string,
  text: string | null | undefined,
): Promise<string | null> {
  if (!text?.trim()) return null;
  const { data: conv } = await db
    .from('conversations')
    .select('account_id')
    .eq('id', conversationId)
    .maybeSingle();
  const accountId = (conv as { account_id?: string } | null)?.account_id;
  if (!accountId) return null;
  const { data: links } = await db
    .from('wa_links')
    .select('code, message')
    .eq('account_id', accountId)
    .neq('message', '')
    .order('updated_at', { ascending: false })
    .limit(500);
  return matchLinkByMessage((links ?? []) as { code: string; message: string }[], text)?.code ?? null;
}

/**
 * Credit a new chat to the WhatsApp link it came from, and add the
 * link's tag to the contact. The link is the one whose pre-filled
 * message the customer sent (or, for older links, whose ref code is
 * in the message). Only the first credit counts (the RPC checks
 * conversations.source_link_id). Best-effort; never throws.
 */
export async function attributeInboundToLink(
  db: SupabaseClient,
  args: { conversationId: string; contactId: string; text: string | null | undefined },
): Promise<boolean> {
  try {
    const code =
      extractLinkRef(args.text) ?? (await findLinkCodeByMessage(db, args.conversationId, args.text));
    if (!code) return false;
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
