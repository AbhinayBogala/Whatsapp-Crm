// ============================================================
// Delivery address before payment (migration 084).
//
//   Customer sends a cart
//     → saved address?  "Same address" / "New address" buttons
//       no saved one?   WhatsApp's address form (India) or a text ask
//     → the reply is saved on the order and on the contact
//     → the bill with "Pay now" goes out (or a thank-you, when the shop
//       has no payment method or sends the bill by hand)
//     → the order is copied to Google Sheets when one is connected
//
// Everything here is best-effort: a failure never loses the order,
// the team can always ask or type the address on the order.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import {
  ADDRESS_NEW_PREFIX,
  ADDRESS_SAME_PREFIX,
  ADDRESS_WAIT_MS,
  addressBlock,
  addressFromPlainText,
  buildAddressExtractPrompt,
  cleanAddress,
  parseAddressExtract,
  parseAddressFormReply,
  supportsAddressForm,
  type ShippingAddress,
} from '@/lib/orders/address'
import { syncOrderToSheet } from '@/lib/orders/sheets'
import { messageText } from '@/lib/payments/rules'
import {
  autoBillNewOrder,
  loadOrder,
  loadPaymentSettings,
  PaymentFlowError,
  sendOrderMessage,
  valuesFor,
  type OrderWithContact,
  type PaymentSettingsRow,
} from '@/lib/payments/server'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'

/** WhatsApp caps interactive message text at 1024 characters. */
const BODY_MAX = 1024

function fit(text: string): string {
  return text.length > BODY_MAX ? `${text.slice(0, BODY_MAX - 1)}…` : text
}

/**
 * A customer just sent a cart. With "Ask for the delivery address" on,
 * ask for it first; otherwise send the bill as before. Never throws.
 */
export async function startOrderCheckout(
  db: SupabaseClient,
  args: { accountId: string; orderId: string },
): Promise<{ step: 'address_requested' | 'billed' | 'none'; reason?: string }> {
  try {
    const settings = await loadPaymentSettings(db, args.accountId)
    // `ask_address` is undefined before migration 084: keep the old flow.
    if (settings?.ask_address === true) {
      const order = await loadOrder(db, args.accountId, args.orderId)
      if (order.address_status !== 'received') {
        await requestOrderAddress(db, { accountId: args.accountId, order, settings })
        await syncOrderToSheet(db, args)
        return { step: 'address_requested' }
      }
    }
    const billed = await autoBillNewOrder(db, args)
    await syncOrderToSheet(db, args)
    return billed.sent ? { step: 'billed' } : { step: 'none', reason: billed.reason }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    console.warn('[address] checkout start failed:', reason)
    return { step: 'none', reason }
  }
}

async function savedAddressOf(db: SupabaseClient, accountId: string, contactId: string | null): Promise<ShippingAddress | null> {
  if (!contactId) return null
  const { data } = await db
    .from('contacts')
    .select('saved_address')
    .eq('id', contactId)
    .eq('account_id', accountId)
    .maybeSingle()
  return cleanAddress((data as { saved_address?: unknown } | null)?.saved_address)
}

/**
 * Ask the customer for this order's delivery address: buttons when an
 * address is saved (unless `forceNew`), else WhatsApp's address form for
 * Indian numbers, else a text message. Throws PaymentFlowError when the
 * message can't be sent (the caller shows it to the team).
 */
export async function requestOrderAddress(
  db: SupabaseClient,
  args: {
    accountId: string
    order: OrderWithContact
    settings?: PaymentSettingsRow | null
    forceNew?: boolean
    senderId?: string | null
  },
): Promise<{ via: 'buttons' | 'form' | 'text' }> {
  const { accountId, order } = args
  if (!order.conversation_id) {
    throw new PaymentFlowError('no_conversation', 'This order has no WhatsApp chat to message.')
  }
  const settings = args.settings === undefined ? await loadPaymentSettings(db, accountId) : args.settings
  const values = valuesFor(order, settings)
  const saved = args.forceNew ? null : await savedAddressOf(db, accountId, order.contact_id)
  const senderId = args.senderId ?? null

  let via: 'buttons' | 'form' | 'text'
  if (saved) {
    await sendMessageToConversation(db, accountId, {
      conversationId: order.conversation_id,
      messageType: 'interactive',
      interactivePayload: {
        kind: 'buttons',
        body: fit(messageText('address_same', { ...values, address: addressBlock(saved) })),
        buttons: [
          { id: `${ADDRESS_SAME_PREFIX}${order.id}`, title: '✅ Same address' },
          { id: `${ADDRESS_NEW_PREFIX}${order.id}`, title: '📝 New address' },
        ],
      },
      senderId,
    })
    via = 'buttons'
  } else {
    const body = fit(messageText('address', values))
    const phone = order.contact?.phone ?? null
    let sentForm = false
    if (supportsAddressForm(phone)) {
      try {
        await sendMessageToConversation(db, accountId, {
          conversationId: order.conversation_id,
          messageType: 'address',
          addressForm: {
            body,
            country: 'IN',
            values: {
              ...(order.contact?.name ? { name: order.contact.name.slice(0, 80) } : {}),
              phone_number: `+${phone!.replace(/\D/g, '')}`,
            },
          },
          senderId,
        })
        sentForm = true
      } catch (err) {
        // Not every number can send the form: ask in a normal message.
        console.warn('[address] address form not sent, asking by text:', err instanceof Error ? err.message : err)
      }
    }
    if (!sentForm) {
      await sendMessageToConversation(db, accountId, {
        conversationId: order.conversation_id,
        messageType: 'text',
        contentText: body,
        senderId,
      })
    }
    via = sentForm ? 'form' : 'text'
  }

  const { error } = await db
    .from('orders')
    .update({ address_status: 'requested', address_requested_at: new Date().toISOString() })
    .eq('id', order.id)
    .eq('account_id', accountId)
  if (error) console.warn('[address] could not mark the order as waiting:', error.message)
  return { via }
}

/** Save an address on the order and as the customer's saved address. */
export async function saveOrderAddress(
  db: SupabaseClient,
  args: { accountId: string; orderId: string; contactId: string | null; address: ShippingAddress; remember?: boolean },
): Promise<OrderWithContact> {
  const { data, error } = await db
    .from('orders')
    .update({
      shipping_address: args.address,
      address_status: 'received',
      updated_at: new Date().toISOString(),
    })
    .eq('id', args.orderId)
    .eq('account_id', args.accountId)
    .select('*, contact:contacts(id, name, phone)')
    .single()
  if (error || !data) {
    if (error && /shipping_address|address_status/.test(error.message)) {
      throw new PaymentFlowError('needs_migration', 'Delivery addresses need migration 084. Run it in Supabase, then try again.', 409)
    }
    throw new PaymentFlowError('save_failed', `Could not save the address (${error?.message ?? 'not found'}).`, 500)
  }
  if (args.contactId && args.remember !== false) {
    const { source: _source, ...rest } = args.address
    void _source
    const { error: contactErr } = await db
      .from('contacts')
      .update({ saved_address: rest })
      .eq('id', args.contactId)
      .eq('account_id', args.accountId)
    if (contactErr) console.warn('[address] saved address not kept on the contact:', contactErr.message)
  }
  return data as OrderWithContact
}

/**
 * The address arrived: send the bill when the shop sends bills
 * automatically, else thank the customer. Then copy to the sheet.
 */
async function continueAfterAddress(db: SupabaseClient, accountId: string, order: OrderWithContact): Promise<void> {
  const settings = await loadPaymentSettings(db, accountId)
  let billed = false
  if (
    settings &&
    settings.provider !== 'none' &&
    settings.auto_bill_on_order !== false &&
    Number(order.total ?? 0) > 0 &&
    order.payment_status !== 'paid'
  ) {
    billed = (await autoBillNewOrder(db, { accountId, orderId: order.id })).sent
  }
  if (!billed) {
    try {
      await sendOrderMessage(db, { accountId, order, kind: 'address_received', settings })
    } catch (err) {
      console.warn('[address] thank-you not sent:', err instanceof Error ? err.message : err)
    }
  }
  await syncOrderToSheet(db, { accountId, orderId: order.id })
}

/** This customer's newest order still waiting for an address. */
async function pendingOrder(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  now: Date,
): Promise<OrderWithContact | null> {
  const { data, error } = await db
    .from('orders')
    .select('*, contact:contacts(id, name, phone)')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('address_status', 'requested')
    .gte('address_requested_at', new Date(now.getTime() - ADDRESS_WAIT_MS).toISOString())
    .order('address_requested_at', { ascending: false })
    .limit(1)
  // Before migration 084 the column doesn't exist: nothing is pending.
  if (error) return null
  return ((data ?? [])[0] as OrderWithContact | undefined) ?? null
}

/** Read a typed address: with the account's AI when it is on, else by pincode. */
async function addressFromText(db: SupabaseClient, accountId: string, text: string): Promise<ShippingAddress | null> {
  const trimmed = text.trim()
  if (trimmed.length < 8 || trimmed.length > 600) return null
  let config = null
  try {
    config = await loadAiConfig(db, accountId)
  } catch {
    config = null
  }
  if (config) {
    try {
      const { text: answer } = await generateReply({
        config,
        systemPrompt: buildAddressExtractPrompt(),
        messages: [{ role: 'user', content: trimmed }],
      })
      return parseAddressExtract(answer, trimmed)
    } catch (err) {
      console.warn('[address] AI could not read the address, using the pincode check:', err instanceof Error ? err.message : err)
    }
  }
  return addressFromPlainText(trimmed)
}

export interface InboundForAddress {
  /** The id of a tapped button / list row, if any. */
  replyId?: string | null
  /** WhatsApp address form reply (`nfm_reply.response_json`). */
  formResponse?: string | null
  /** Typed text, if any. */
  text?: string | null
}

/**
 * Called for every customer message. Returns true when the message was
 * about the delivery address (so flows, automations and the AI agent
 * leave it alone). Never throws.
 */
export async function handleAddressInbound(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; message: InboundForAddress; now?: Date },
): Promise<boolean> {
  const { accountId, contactId, message } = args
  const now = args.now ?? new Date()
  try {
    const replyId = message.replyId ?? ''
    if (replyId.startsWith(ADDRESS_SAME_PREFIX) || replyId.startsWith(ADDRESS_NEW_PREFIX)) {
      const same = replyId.startsWith(ADDRESS_SAME_PREFIX)
      const orderId = replyId.slice(same ? ADDRESS_SAME_PREFIX.length : ADDRESS_NEW_PREFIX.length)
      let order: OrderWithContact
      try {
        order = await loadOrder(db, accountId, orderId)
      } catch {
        return true
      }
      // Someone else's order id, or already done: nothing more to do.
      if (order.contact_id !== contactId || order.address_status === 'received') return true
      const saved = same ? await savedAddressOf(db, accountId, contactId) : null
      if (same && saved) {
        const updated = await saveOrderAddress(db, {
          accountId,
          orderId: order.id,
          contactId,
          address: { ...saved, source: 'saved' },
        })
        await continueAfterAddress(db, accountId, updated)
      } else {
        await requestOrderAddress(db, { accountId, order, forceNew: true })
      }
      return true
    }

    if (message.formResponse) {
      const address = parseAddressFormReply(message.formResponse)
      if (!address) return true
      const order = await pendingOrder(db, accountId, contactId, now)
      if (!order) {
        // No order waiting: still remember it for next time.
        const { source: _s, ...rest } = address
        void _s
        await db.from('contacts').update({ saved_address: rest }).eq('id', contactId).eq('account_id', accountId)
        return true
      }
      const updated = await saveOrderAddress(db, { accountId, orderId: order.id, contactId, address })
      await continueAfterAddress(db, accountId, updated)
      return true
    }

    const text = message.text?.trim()
    if (!text || replyId) return false
    const order = await pendingOrder(db, accountId, contactId, now)
    if (!order) return false
    const address = await addressFromText(db, accountId, text)
    if (!address) return false
    const updated = await saveOrderAddress(db, { accountId, orderId: order.id, contactId, address })
    await continueAfterAddress(db, accountId, updated)
    return true
  } catch (err) {
    console.warn('[address] inbound handling failed:', err instanceof Error ? err.message : err)
    return false
  }
}
