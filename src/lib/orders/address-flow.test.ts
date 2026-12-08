import { beforeEach, describe, expect, it, vi } from 'vitest'

const send = vi.fn()
const loadOrder = vi.fn()
const loadPaymentSettings = vi.fn()
const autoBillNewOrder = vi.fn()
const sendOrderMessage = vi.fn()
const syncOrderToSheet = vi.fn()
const loadAiConfig = vi.fn()
const generateReply = vi.fn()

vi.mock('@/lib/whatsapp/send-message', () => ({ sendMessageToConversation: (...a: unknown[]) => send(...a) }))
vi.mock('@/lib/orders/sheets', () => ({ syncOrderToSheet: (...a: unknown[]) => syncOrderToSheet(...a) }))
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: (...a: unknown[]) => loadAiConfig(...a) }))
vi.mock('@/lib/ai/generate', () => ({ generateReply: (...a: unknown[]) => generateReply(...a) }))
vi.mock('@/lib/payments/server', () => {
  class PaymentFlowError extends Error {
    code: string
    status: number
    constructor(code: string, message: string, status = 400) {
      super(message)
      this.code = code
      this.status = status
    }
  }
  return {
    PaymentFlowError,
    loadOrder: (...a: unknown[]) => loadOrder(...a),
    loadPaymentSettings: (...a: unknown[]) => loadPaymentSettings(...a),
    autoBillNewOrder: (...a: unknown[]) => autoBillNewOrder(...a),
    sendOrderMessage: (...a: unknown[]) => sendOrderMessage(...a),
    valuesFor: (order: { order_number?: number; contact?: { name?: string } }) => ({
      name: order.contact?.name ?? null,
      order: `#${order.order_number}`,
      amount: 499,
      currency: 'INR',
      items: [],
    }),
  }
})

import { handleAddressInbound, requestOrderAddress, startOrderCheckout } from './address-flow'
import { ADDRESS_NEW_PREFIX, ADDRESS_SAME_PREFIX } from './address'

/** A tiny stand-in for the Supabase client: canned rows per table, updates recorded. */
function fakeDb(rows: { contacts?: Record<string, unknown> | null; pendingOrders?: unknown[] }) {
  const updates: { table: string; values: Record<string, unknown> }[] = []
  const db = {
    updates,
    from(table: string) {
      let mode: 'select' | 'update' = 'select'
      let values: Record<string, unknown> = {}
      const result = () => {
        if (mode === 'update') {
          updates.push({ table, values })
          if (table === 'orders') {
            return { data: { ...ORDER, ...values }, error: null }
          }
          return { data: null, error: null }
        }
        if (table === 'contacts') return { data: rows.contacts ?? null, error: null }
        if (table === 'orders') return { data: rows.pendingOrders ?? [], error: null }
        return { data: null, error: null }
      }
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        gte: () => builder,
        order: () => builder,
        limit: () => Promise.resolve(result()),
        update: (v: Record<string, unknown>) => {
          mode = 'update'
          values = v
          return builder
        },
        maybeSingle: () => Promise.resolve(result()),
        single: () => Promise.resolve(result()),
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
      }
      return builder
    },
  }
  return db
}

const ORDER = {
  id: 'ord-1',
  account_id: 'acc',
  contact_id: 'c1',
  conversation_id: 'conv-1',
  order_number: 1042,
  total: 499,
  payment_status: 'unpaid',
  address_status: 'requested',
  contact: { id: 'c1', name: 'Ravi', phone: '919876543210' },
}

const SAVED = { area: 'Madhapur', city: 'Hyderabad', pincode: '500081', full: 'Madhapur\nHyderabad - 500081' }
const SETTINGS = { provider: 'razorpay', auto_bill_on_order: true, ask_address: true }

beforeEach(() => {
  vi.clearAllMocks()
  send.mockResolvedValue({ messageId: 'm1' })
  loadPaymentSettings.mockResolvedValue(SETTINGS)
  autoBillNewOrder.mockResolvedValue({ sent: true })
  sendOrderMessage.mockResolvedValue({ via: 'message', messageId: 'm2' })
  syncOrderToSheet.mockResolvedValue({ synced: false })
  loadAiConfig.mockResolvedValue(null)
})

describe('startOrderCheckout', () => {
  it('asks for the address first when the setting is on', async () => {
    loadOrder.mockResolvedValue({ ...ORDER, address_status: 'none' })
    const db = fakeDb({ contacts: { saved_address: null } })
    const r = await startOrderCheckout(db as never, { accountId: 'acc', orderId: 'ord-1' })
    expect(r.step).toBe('address_requested')
    expect(autoBillNewOrder).not.toHaveBeenCalled()
    // Indian number, no saved address: WhatsApp's address form.
    expect(send.mock.calls[0][2]).toMatchObject({ messageType: 'address', addressForm: { country: 'IN' } })
    expect(db.updates).toContainEqual(expect.objectContaining({ table: 'orders', values: expect.objectContaining({ address_status: 'requested' }) }))
  })

  it('sends the bill straight away when the setting is off or before migration 084', async () => {
    loadPaymentSettings.mockResolvedValue({ provider: 'razorpay' })
    const r = await startOrderCheckout(fakeDb({}) as never, { accountId: 'acc', orderId: 'ord-1' })
    expect(r.step).toBe('billed')
    expect(send).not.toHaveBeenCalled()
  })
})

describe('requestOrderAddress', () => {
  it('offers Same / New address buttons for a saved address', async () => {
    const db = fakeDb({ contacts: { saved_address: SAVED } })
    const r = await requestOrderAddress(db as never, { accountId: 'acc', order: ORDER as never })
    expect(r.via).toBe('buttons')
    const payload = send.mock.calls[0][2].interactivePayload
    expect(payload.buttons.map((b: { id: string }) => b.id)).toEqual([`${ADDRESS_SAME_PREFIX}ord-1`, `${ADDRESS_NEW_PREFIX}ord-1`])
    expect(payload.body).toContain('Madhapur')
  })

  it('falls back to a text message when the form cannot be sent', async () => {
    send.mockRejectedValueOnce(new Error('not supported')).mockResolvedValueOnce({ messageId: 'm1' })
    const r = await requestOrderAddress(fakeDb({ contacts: {} }) as never, { accountId: 'acc', order: ORDER as never })
    expect(r.via).toBe('text')
    expect(send.mock.calls[1][2]).toMatchObject({ messageType: 'text' })
  })

  it('asks by text for numbers outside India', async () => {
    const order = { ...ORDER, contact: { ...ORDER.contact, phone: '14155550123' } }
    const r = await requestOrderAddress(fakeDb({ contacts: {} }) as never, { accountId: 'acc', order: order as never })
    expect(r.via).toBe('text')
  })
})

describe('handleAddressInbound', () => {
  it('"Same address" saves the saved address and sends the bill', async () => {
    loadOrder.mockResolvedValue(ORDER)
    const db = fakeDb({ contacts: { saved_address: SAVED } })
    const consumed = await handleAddressInbound(db as never, {
      accountId: 'acc',
      contactId: 'c1',
      message: { replyId: `${ADDRESS_SAME_PREFIX}ord-1` },
    })
    expect(consumed).toBe(true)
    const orderUpdate = db.updates.find((u) => u.table === 'orders')!
    expect(orderUpdate.values).toMatchObject({ address_status: 'received', shipping_address: expect.objectContaining({ city: 'Hyderabad', source: 'saved' }) })
    expect(autoBillNewOrder).toHaveBeenCalledWith(db, { accountId: 'acc', orderId: 'ord-1' })
    expect(syncOrderToSheet).toHaveBeenCalled()
  })

  it('"New address" asks with the form', async () => {
    loadOrder.mockResolvedValue(ORDER)
    const consumed = await handleAddressInbound(fakeDb({ contacts: { saved_address: SAVED } }) as never, {
      accountId: 'acc',
      contactId: 'c1',
      message: { replyId: `${ADDRESS_NEW_PREFIX}ord-1` },
    })
    expect(consumed).toBe(true)
    expect(send.mock.calls[0][2]).toMatchObject({ messageType: 'address' })
  })

  it('ignores a tap on another customer’s order', async () => {
    loadOrder.mockResolvedValue({ ...ORDER, contact_id: 'someone-else' })
    const db = fakeDb({ contacts: { saved_address: SAVED } })
    expect(await handleAddressInbound(db as never, { accountId: 'acc', contactId: 'c1', message: { replyId: `${ADDRESS_SAME_PREFIX}ord-1` } })).toBe(true)
    expect(db.updates).toHaveLength(0)
    expect(autoBillNewOrder).not.toHaveBeenCalled()
  })

  it('saves the WhatsApp form reply on the waiting order', async () => {
    const db = fakeDb({ pendingOrders: [ORDER] })
    const consumed = await handleAddressInbound(db as never, {
      accountId: 'acc',
      contactId: 'c1',
      message: { formResponse: JSON.stringify({ values: { address: 'Road 5, Madhapur', city: 'Hyderabad', in_pin_code: '500081' } }) },
    })
    expect(consumed).toBe(true)
    expect(db.updates.find((u) => u.table === 'orders')!.values.shipping_address).toMatchObject({ pincode: '500081', source: 'form' })
    expect(db.updates.some((u) => u.table === 'contacts')).toBe(true)
  })

  it('takes a typed address with a pincode (AI off) and thanks when the bill is not automatic', async () => {
    loadPaymentSettings.mockResolvedValue({ provider: 'none', ask_address: true })
    const db = fakeDb({ pendingOrders: [ORDER] })
    const consumed = await handleAddressInbound(db as never, {
      accountId: 'acc',
      contactId: 'c1',
      message: { text: 'H.No 4-56, Kukatpally, Hyderabad 500072' },
    })
    expect(consumed).toBe(true)
    expect(autoBillNewOrder).not.toHaveBeenCalled()
    expect(sendOrderMessage).toHaveBeenCalledWith(db, expect.objectContaining({ kind: 'address_received' }))
  })

  it('uses the AI to read a typed address when AI is on', async () => {
    loadAiConfig.mockResolvedValue({ provider: 'openai_compatible' })
    generateReply.mockResolvedValue({ text: '{"is_address": true, "area": "Kukatpally", "city": "Hyderabad", "pincode": ""}' })
    const db = fakeDb({ pendingOrders: [ORDER] })
    expect(await handleAddressInbound(db as never, { accountId: 'acc', contactId: 'c1', message: { text: 'kukatpally lo, hyderabad' } })).toBe(true)
    expect(db.updates.find((u) => u.table === 'orders')!.values.shipping_address).toMatchObject({ area: 'Kukatpally', city: 'Hyderabad' })
  })

  it('leaves questions and chats without a waiting order to the team / bot', async () => {
    loadAiConfig.mockResolvedValue({ provider: 'openai_compatible' })
    generateReply.mockResolvedValue({ text: '{"is_address": false}' })
    expect(await handleAddressInbound(fakeDb({ pendingOrders: [ORDER] }) as never, { accountId: 'acc', contactId: 'c1', message: { text: 'delivery eppudu?' } })).toBe(false)
    expect(await handleAddressInbound(fakeDb({ pendingOrders: [] }) as never, { accountId: 'acc', contactId: 'c1', message: { text: 'Kukatpally, Hyderabad 500072' } })).toBe(false)
    expect(autoBillNewOrder).not.toHaveBeenCalled()
  })
})
