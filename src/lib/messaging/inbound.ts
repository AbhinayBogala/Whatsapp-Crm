// ============================================================
// Inbound-message handlers for opt-out keywords and away messages.
// Called from the WhatsApp webhook for every new customer message.
//
// Both handlers are best-effort: they never throw, and a failure only
// means the feature is skipped for that message. Both read their
// settings from the `accounts` row (migration 063); before that
// migration is applied the read fails and both features stay off.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { engineSendText } from '@/lib/automations/meta-send';
import { loadAiConfig } from '@/lib/ai/config';
import {
  AWAY_MESSAGE_COOLDOWN_HOURS,
  DEFAULT_AWAY_MESSAGE,
  isWithinBusinessHours,
  parseWeeklyHours,
  type WeeklyHours,
} from './business-hours';
import {
  DEFAULT_OPT_IN_REPLY,
  DEFAULT_OPT_OUT_REPLY,
  classifyOptKeyword,
} from './opt-out';

export interface MessagingSettings {
  optOutEnabled: boolean;
  optOutReply: string;
  optInReply: string;
  businessHoursEnabled: boolean;
  timezone: string;
  hours: WeeklyHours;
  awayMessage: string;
}

export const MESSAGING_SETTINGS_COLUMNS =
  'opt_out_enabled, opt_out_reply, opt_in_reply, business_hours_enabled, business_hours_timezone, business_hours, away_message';

interface SettingsRow {
  opt_out_enabled: boolean | null;
  opt_out_reply: string | null;
  opt_in_reply: string | null;
  business_hours_enabled: boolean | null;
  business_hours_timezone: string | null;
  business_hours: unknown;
  away_message: string | null;
}

export function settingsFromRow(row: SettingsRow): MessagingSettings {
  return {
    optOutEnabled: row.opt_out_enabled !== false,
    optOutReply: row.opt_out_reply?.trim() || DEFAULT_OPT_OUT_REPLY,
    optInReply: row.opt_in_reply?.trim() || DEFAULT_OPT_IN_REPLY,
    businessHoursEnabled: row.business_hours_enabled === true,
    timezone: row.business_hours_timezone || 'UTC',
    hours: parseWeeklyHours(row.business_hours),
    awayMessage: row.away_message?.trim() || DEFAULT_AWAY_MESSAGE,
  };
}

/** The account's opt-out and business-hours settings, or null if unavailable. */
export async function loadMessagingSettings(
  db: SupabaseClient,
  accountId: string,
): Promise<MessagingSettings | null> {
  try {
    const { data, error } = await db
      .from('accounts')
      .select(MESSAGING_SETTINGS_COLUMNS)
      .eq('id', accountId)
      .maybeSingle();
    if (error || !data) {
      if (error) console.warn('[messaging] settings unavailable:', error.message);
      return null;
    }
    return settingsFromRow(data as unknown as SettingsRow);
  } catch (err) {
    console.warn('[messaging] settings load threw:', err instanceof Error ? err.message : err);
    return null;
  }
}

interface InboundArgs {
  db: SupabaseClient;
  accountId: string;
  /** Sender of record for the bot's reply (the WhatsApp config owner). */
  userId: string;
  conversationId: string;
  contactId: string;
  settings: MessagingSettings | null;
}

/**
 * Handle a STOP / START message.
 *
 * Returns true when the message was an opt keyword that this handled,
 * so the caller skips flows, automations and the AI for it. START only
 * counts when the contact is currently opted out: plenty of bots use
 * "start" as a menu word, and those must keep working.
 */
export async function handleOptKeyword(
  args: InboundArgs & { text: string },
): Promise<boolean> {
  const { db, accountId, userId, conversationId, contactId, settings, text } = args;
  if (!settings?.optOutEnabled) return false;

  const keyword = classifyOptKeyword(text);
  if (!keyword) return false;

  try {
    const { data: contact, error } = await db
      .from('contacts')
      .select('opted_out_at')
      .eq('id', contactId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (error || !contact) return false;

    const alreadyOut = Boolean(contact.opted_out_at);

    if (keyword === 'opt_in' && !alreadyOut) return false;

    if (keyword === 'opt_out' && alreadyOut) {
      // Already unsubscribed: swallow the repeat quietly.
      return true;
    }

    const { error: updateErr } = await db
      .from('contacts')
      .update(
        keyword === 'opt_out'
          ? { opted_out_at: new Date().toISOString(), opt_out_source: 'keyword' }
          : { opted_out_at: null, opt_out_source: null },
      )
      .eq('id', contactId)
      .eq('account_id', accountId);
    if (updateErr) {
      console.error('[messaging] opt-out update failed:', updateErr.message);
      return false;
    }

    try {
      await engineSendText({
        accountId,
        userId,
        conversationId,
        contactId,
        text: keyword === 'opt_out' ? settings.optOutReply : settings.optInReply,
      });
    } catch (err) {
      // The opt-out itself is saved; only the confirmation failed.
      console.error(
        '[messaging] opt-out confirmation failed:',
        err instanceof Error ? err.message : err,
      );
    }
    return true;
  } catch (err) {
    console.error('[messaging] opt keyword handling threw:', err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * Send the away message when the business is closed.
 *
 * Skipped when business hours are off, when it's currently open, when
 * the AI agent is set to auto-reply (it already answers around the
 * clock), and when this conversation got an away message in the last
 * 12 hours. The 12-hour slot is claimed with one conditional UPDATE so
 * two messages arriving together only produce one away message.
 */
export async function maybeSendAwayMessage(
  args: InboundArgs & { now?: Date },
): Promise<boolean> {
  const { db, accountId, userId, conversationId, contactId, settings } = args;
  const now = args.now ?? new Date();
  if (!settings?.businessHoursEnabled) return false;
  if (isWithinBusinessHours(settings.hours, settings.timezone, now)) return false;

  try {
    const ai = await loadAiConfig(db, accountId).catch(() => null);
    if (ai?.autoReplyEnabled) return false;

    const cutoff = new Date(
      now.getTime() - AWAY_MESSAGE_COOLDOWN_HOURS * 60 * 60 * 1000,
    ).toISOString();
    const { data: claimed, error: claimErr } = await db
      .from('conversations')
      .update({ away_message_sent_at: now.toISOString() })
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .or(`away_message_sent_at.is.null,away_message_sent_at.lt.${cutoff}`)
      .select('id');
    if (claimErr) {
      console.warn('[messaging] away-message claim failed:', claimErr.message);
      return false;
    }
    if (!claimed || claimed.length === 0) return false;

    await engineSendText({
      accountId,
      userId,
      conversationId,
      contactId,
      text: settings.awayMessage,
    });
    return true;
  } catch (err) {
    console.error('[messaging] away message failed:', err instanceof Error ? err.message : err);
    return false;
  }
}
