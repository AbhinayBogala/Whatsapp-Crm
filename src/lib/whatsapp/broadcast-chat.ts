// ============================================================
// Broadcast → chat.
//
// A broadcast used to exist only as `broadcast_recipients` rows: the
// template reached the customer's WhatsApp, but nothing was written to
// `messages`, so the contact's chat in the inbox showed no trace of it
// — and a customer replying to a broadcast appeared to be answering
// nothing.
//
// Every successful broadcast send now also becomes a normal outbound
// message in that contact's conversation (created when the contact has
// none), with the rendered template text, the Meta message id and the
// `sent` status. Because the row carries Meta's message id, the
// existing status webhook advances it to delivered / read / failed
// exactly as it does for a message sent from the inbox.
//
// Recording is best-effort by design: the message has ALREADY gone out
// when this runs, so a failure here is logged and reported to the
// caller as `false`, never thrown — it must not turn a delivered
// broadcast into a failed one.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { resolveAuditUserId } from '@/lib/api/v1/contacts';
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { applyPendingMessageStatuses } from '@/lib/whatsapp/message-status-sync';
import {
  templateBodyParams,
  templateContentText,
  templateHeaderMediaUrl,
} from '@/lib/whatsapp/template-body';
import type { MessageTemplate } from '@/types';

export interface BroadcastChatMessage {
  accountId: string;
  /** The contact the template was sent to. */
  contactId: string;
  /** Meta's id for the sent message (`wamid…`). */
  whatsappMessageId: string;
  templateName: string;
  /** Local template row — null when the account has no copy of it. */
  templateRow: MessageTemplate | null;
  /** Positional body values this recipient was sent. */
  params: string[];
  /** Structured per-send values (header media URL etc.), if any. */
  messageParams?: unknown;
  /** Who launched the broadcast; null for API / background sends. */
  senderId?: string | null;
  /**
   * `user_id` for a conversation row that has to be created. Resolved
   * from the account when omitted.
   */
  auditUserId?: string | null;
}

/**
 * The contact's conversation in this account, created if it has none.
 * One conversation per (account, contact) — a concurrent insert loses
 * the race on the unique index and reads the winner's row instead.
 */
async function findOrCreateConversation(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  auditUserId: string | null | undefined,
): Promise<string | null> {
  const find = async () => {
    const { data } = await db
      .from('conversations')
      .select('id')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .order('created_at', { ascending: true })
      .limit(1);
    return (data?.[0]?.id as string | undefined) ?? null;
  };

  const existing = await find();
  if (existing) return existing;

  const userId = auditUserId ?? (await resolveAuditUserId(db, accountId));
  const { data: created, error } = await db
    .from('conversations')
    .insert({ account_id: accountId, user_id: userId, contact_id: contactId })
    .select('id')
    .single();

  if (error) {
    if (isUniqueViolation(error)) return find();
    console.error('[broadcast-chat] conversation create failed:', error.message);
    return null;
  }
  return created.id as string;
}

/**
 * Write one successfully sent broadcast message into the contact's
 * chat. Returns true when the chat now holds the message (including
 * when it already did), false when it could not be recorded.
 *
 * Idempotent on (conversation, Meta message id): a batch that is
 * replayed, or a resume pass over an already-recorded send, inserts
 * nothing and leaves the conversation preview alone.
 */
export async function recordBroadcastMessageInChat(
  db: SupabaseClient,
  message: BroadcastChatMessage,
): Promise<boolean> {
  try {
    const conversationId = await findOrCreateConversation(
      db,
      message.accountId,
      message.contactId,
      message.auditUserId,
    );
    if (!conversationId) return false;

    // The text the customer actually received: the template body with
    // this recipient's values filled in.
    const text = templateContentText(
      message.templateRow,
      templateBodyParams(message.params, message.messageParams),
      null,
    );

    const { data: inserted, error } = await db
      .from('messages')
      .upsert(
        {
          conversation_id: conversationId,
          sender_type: 'agent',
          sender_id: message.senderId ?? null,
          content_type: 'template',
          content_text: text,
          media_url: templateHeaderMediaUrl(message.templateRow, message.messageParams),
          template_name: message.templateName,
          message_id: message.whatsappMessageId,
          status: 'sent',
        },
        { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
      )
      .select('id');

    if (error) {
      console.error('[broadcast-chat] message insert failed:', error.message);
      return false;
    }
    // Already in the chat — nothing else to do.
    if (!inserted || inserted.length === 0) return true;

    // A delivery report can beat this insert; apply any that is waiting.
    await applyPendingMessageStatuses(
      supabaseAdmin(),
      message.accountId,
      message.whatsappMessageId,
    );

    const now = new Date().toISOString();
    const { error: convError } = await db
      .from('conversations')
      .update({
        last_message_text: text || `[${message.templateName}]`,
        last_message_at: now,
        updated_at: now,
      })
      .eq('id', conversationId);
    if (convError) {
      console.error('[broadcast-chat] conversation preview update failed:', convError.message);
    }
    return true;
  } catch (err) {
    console.error(
      '[broadcast-chat] could not record broadcast message:',
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}

/**
 * Map the recipients of one dashboard send batch to contact ids.
 *
 * The browser sends the `contact_id` it read off each recipient row;
 * those are trusted only after confirming they belong to this account.
 * A recipient without one (the legacy phone-only request shape) is
 * matched to an existing contact by phone number.
 */
export async function resolveBroadcastContactIds(
  db: SupabaseClient,
  accountId: string,
  recipients: readonly { phone: string; contact_id?: unknown }[],
): Promise<Map<string, string>> {
  const byPhone = new Map<string, string>();

  const claimed = [
    ...new Set(
      recipients
        .map((r) => r.contact_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];
  const owned = new Set<string>();
  if (claimed.length > 0) {
    const { data, error } = await db
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .in('id', claimed);
    if (error) {
      console.error('[broadcast-chat] contact lookup failed:', error.message);
    }
    for (const row of data ?? []) owned.add(row.id as string);
  }

  for (const recipient of recipients) {
    if (typeof recipient.contact_id === 'string' && owned.has(recipient.contact_id)) {
      byPhone.set(recipient.phone, recipient.contact_id);
      continue;
    }
    const match = await findExistingContact(db, accountId, recipient.phone);
    if (match) byPhone.set(recipient.phone, match.id);
  }
  return byPhone;
}
