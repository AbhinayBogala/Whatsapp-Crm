import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const applyPendingMessageStatuses = vi.hoisted(() => vi.fn(async () => []));

vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => ({}) }));
vi.mock('@/lib/whatsapp/message-status-sync', () => ({ applyPendingMessageStatuses }));
vi.mock('@/lib/api/v1/contacts', () => ({
  resolveAuditUserId: vi.fn(async () => 'owner-1'),
}));

import {
  recordBroadcastMessageInChat,
  resolveBroadcastContactIds,
} from './broadcast-chat';
import type { MessageTemplate } from '@/types';

interface State {
  conversations: { id: string; account_id: string; contact_id: string }[];
  /** Keyed by `${conversation_id}|${message_id}` — the unique index. */
  messages: Map<string, Record<string, unknown>>;
  conversationInserts: Record<string, unknown>[];
  conversationUpdates: Record<string, unknown>[];
  contacts: { id: string; account_id: string; phone: string; phone_normalized: string }[];
}

let state: State;

function makeDb(): SupabaseClient {
  return {
    from(table: string) {
      if (table === 'conversations') {
        const filters: Record<string, unknown> = {};
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: (col: string, val: unknown) => {
            filters[col] = val;
            return chain;
          },
          order: () => chain,
          limit: () =>
            Promise.resolve({
              data: state.conversations.filter(
                (c) =>
                  c.account_id === filters.account_id && c.contact_id === filters.contact_id,
              ),
              error: null,
            }),
          insert: (row: { account_id: string; contact_id: string }) => {
            state.conversationInserts.push(row);
            const created = { id: `conv-${state.conversations.length + 1}`, ...row };
            state.conversations.push(created);
            return {
              select: () => ({
                single: () => Promise.resolve({ data: { id: created.id }, error: null }),
              }),
            };
          },
          update: (patch: Record<string, unknown>) => {
            state.conversationUpdates.push(patch);
            return { eq: () => Promise.resolve({ error: null }) };
          },
        };
        return chain;
      }
      if (table === 'messages') {
        return {
          upsert: (row: Record<string, unknown>, options: Record<string, unknown>) => {
            expect(options).toMatchObject({
              onConflict: 'conversation_id,message_id',
              ignoreDuplicates: true,
            });
            const key = `${row.conversation_id}|${row.message_id}`;
            const duplicate = state.messages.has(key);
            if (!duplicate) state.messages.set(key, row);
            return {
              select: () =>
                Promise.resolve({ data: duplicate ? [] : [{ id: 'm-1' }], error: null }),
            };
          },
        };
      }
      if (table === 'contacts') {
        const filters: Record<string, unknown> = {};
        let ids: string[] | null = null;
        let phones: string[] | null = null;
        const chain: Record<string, unknown> & PromiseLike<unknown> = {
          select: () => chain,
          eq: (col: string, val: unknown) => {
            filters[col] = val;
            return chain;
          },
          in: (col: string, vals: string[]) => {
            if (col === 'id') ids = vals;
            else phones = vals;
            return chain;
          },
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve({
              data: state.contacts.filter(
                (c) =>
                  c.account_id === filters.account_id &&
                  (ids ? ids.includes(c.id) : true) &&
                  (phones ? phones.includes(c.phone_normalized) : true),
              ),
              error: null,
            }).then(resolve),
        } as Record<string, unknown> & PromiseLike<unknown>;
        return chain;
      }
      throw new Error(`unexpected table: ${table}`);
    },
  } as unknown as SupabaseClient;
}

const template = {
  name: 'order_update',
  body_text: 'Hi {{1}}, your order {{2}} has shipped.',
  header_type: null,
} as unknown as MessageTemplate;

const base = {
  accountId: 'acct-1',
  contactId: 'contact-1',
  whatsappMessageId: 'wamid.ABC',
  templateName: 'order_update',
  templateRow: template,
  params: ['Asha', 'A123'],
  senderId: 'user-1',
  auditUserId: 'user-1',
};

beforeEach(() => {
  applyPendingMessageStatuses.mockClear();
  state = {
    conversations: [],
    messages: new Map(),
    conversationInserts: [],
    conversationUpdates: [],
    contacts: [],
  };
});

describe('recordBroadcastMessageInChat', () => {
  it("stores the sent template in the contact's existing chat", async () => {
    state.conversations.push({ id: 'conv-1', account_id: 'acct-1', contact_id: 'contact-1' });

    const ok = await recordBroadcastMessageInChat(makeDb(), base);

    expect(ok).toBe(true);
    expect(state.conversationInserts).toHaveLength(0);
    expect([...state.messages.values()]).toEqual([
      expect.objectContaining({
        conversation_id: 'conv-1',
        sender_type: 'agent',
        sender_id: 'user-1',
        content_type: 'template',
        // The text the customer received — variables filled in.
        content_text: 'Hi Asha, your order A123 has shipped.',
        template_name: 'order_update',
        message_id: 'wamid.ABC',
        status: 'sent',
      }),
    ]);
    // The inbox list shows it as the conversation's latest message.
    expect(state.conversationUpdates).toEqual([
      expect.objectContaining({
        last_message_text: 'Hi Asha, your order A123 has shipped.',
        last_message_at: expect.any(String),
      }),
    ]);
    // A delivery report that arrived first is applied.
    expect(applyPendingMessageStatuses).toHaveBeenCalledWith({}, 'acct-1', 'wamid.ABC');
  });

  it('opens a conversation for a contact that has none', async () => {
    const ok = await recordBroadcastMessageInChat(makeDb(), base);

    expect(ok).toBe(true);
    expect(state.conversationInserts).toEqual([
      { account_id: 'acct-1', user_id: 'user-1', contact_id: 'contact-1' },
    ]);
    expect(state.messages.size).toBe(1);
  });

  it('never duplicates a message that is already in the chat', async () => {
    const db = makeDb();
    await recordBroadcastMessageInChat(db, base);
    const again = await recordBroadcastMessageInChat(db, base);

    expect(again).toBe(true);
    expect(state.messages.size).toBe(1);
    // The replay leaves the conversation preview alone.
    expect(state.conversationUpdates).toHaveLength(1);
    expect(applyPendingMessageStatuses).toHaveBeenCalledTimes(1);
  });

  it('reports false instead of throwing when the chat cannot be written', async () => {
    const db = {
      from() {
        throw new Error('db down');
      },
    } as unknown as SupabaseClient;

    await expect(recordBroadcastMessageInChat(db, base)).resolves.toBe(false);
  });
});

describe('resolveBroadcastContactIds', () => {
  it("accepts a contact id only when it belongs to the caller's account", async () => {
    state.contacts.push(
      { id: 'mine', account_id: 'acct-1', phone: '+14155550123', phone_normalized: '14155550123' },
      { id: 'theirs', account_id: 'acct-2', phone: '+14155550199', phone_normalized: '14155550199' },
    );

    const map = await resolveBroadcastContactIds(makeDb(), 'acct-1', [
      { phone: '+14155550123', contact_id: 'mine' },
      { phone: '+14155550199', contact_id: 'theirs' },
    ]);

    expect(map.get('+14155550123')).toBe('mine');
    // Another account's contact id is ignored, and no contact of ours
    // has that number, so the message is filed nowhere.
    expect(map.has('+14155550199')).toBe(false);
  });
});
