import { describe, expect, it } from 'vitest'

import {
  addressBlock,
  addressFromPlainText,
  cleanAddress,
  findPincode,
  formatAddress,
  parseAddressExtract,
  parseAddressFormReply,
  supportsAddressForm,
} from './address'
import { orderSheetRow, isValidSheetsUrl, SHEET_HEADERS, SHEETS_APPS_SCRIPT } from './sheets'
import { messageText, renderMessage } from '@/lib/payments/rules'
import type { Order } from '@/types'

describe('parseAddressFormReply', () => {
  it('reads WhatsApp address form values', () => {
    const json = JSON.stringify({
      saved_address_id: 'x',
      values: {
        name: 'Ravi Kumar',
        phone_number: '+919876543210',
        in_pin_code: '500081',
        house_number: '12-3',
        floor_number: '2',
        building_name: 'Sai Residency',
        address: 'Road No 5, Madhapur',
        landmark_area: 'Near Inorbit Mall',
        city: 'Hyderabad',
        state: 'Telangana',
      },
    })
    const a = parseAddressFormReply(json)!
    expect(a).toMatchObject({
      name: 'Ravi Kumar',
      phone: '+919876543210',
      house: '12-3, Floor 2, Sai Residency',
      area: 'Road No 5, Madhapur',
      landmark: 'Near Inorbit Mall',
      city: 'Hyderabad',
      state: 'Telangana',
      pincode: '500081',
      source: 'form',
    })
    expect(a.full).toBe('12-3, Floor 2, Sai Residency\nRoad No 5, Madhapur\nLandmark: Near Inorbit Mall\nHyderabad, Telangana - 500081')
  })

  it('returns null for broken or empty replies', () => {
    expect(parseAddressFormReply('not json')).toBeNull()
    expect(parseAddressFormReply(JSON.stringify({ values: {} }))).toBeNull()
  })
})

describe('typed addresses', () => {
  it('finds a pincode, also with a space', () => {
    expect(findPincode('Ameerpet, Hyderabad 500016')).toBe('500016')
    expect(findPincode('pin 500 016')).toBe('500016')
    expect(findPincode('call me at 9876543210')).toBeNull()
  })

  it('keeps a typed address with a pincode when AI is off', () => {
    expect(addressFromPlainText('H.No 4-56, Kukatpally, Hyderabad 500072')).toEqual({
      full: 'H.No 4-56, Kukatpally, Hyderabad 500072',
      pincode: '500072',
      source: 'text',
    })
    expect(addressFromPlainText('price entha?')).toBeNull()
    expect(addressFromPlainText('order 123456')).toBeNull()
  })

  it('reads the AI answer, and refuses non-addresses', () => {
    const typed = 'naa address: 4-56 kukatpally hyd 500072'
    const a = parseAddressExtract(
      '```json\n{"is_address": true, "house": "4-56", "area": "Kukatpally", "city": "Hyderabad", "state": "Telangana", "pincode": "500072", "name": ""}\n```',
      typed,
    )!
    expect(a).toMatchObject({ house: '4-56', area: 'Kukatpally', city: 'Hyderabad', pincode: '500072', source: 'text' })
    expect(a.full).toContain('Kukatpally')
    expect(parseAddressExtract('{"is_address": false}', 'delivery eppudu?')).toBeNull()
    expect(parseAddressExtract('no idea', 'x')).toBeNull()
    expect(parseAddressExtract('{"is_address": true}', 'hello')).toBeNull()
  })
})

describe('cleanAddress / formatAddress', () => {
  it('trims, caps and rebuilds full from the fields', () => {
    const a = cleanAddress({ city: '  Pune ', pincode: '411 001', junk: 'x', full: 'ignored' })!
    expect(a).toEqual({ city: 'Pune', pincode: '411001', full: 'Pune - 411001' })
    expect(cleanAddress({ full: '  Somewhere 1 ' })!.full).toBe('Somewhere 1')
    expect(cleanAddress({})).toBeNull()
    expect(cleanAddress('x')).toBeNull()
  })

  it('formats name, phone and lines for a message', () => {
    const a = cleanAddress({ name: 'Ravi', phone: '+91 98765 43210', area: 'Madhapur', city: 'Hyderabad' })!
    expect(formatAddress(a)).toBe('Madhapur\nHyderabad')
    expect(addressBlock(a)).toBe('Ravi\n+91 98765 43210\nMadhapur\nHyderabad')
  })
})

describe('supportsAddressForm', () => {
  it('is for Indian numbers only', () => {
    expect(supportsAddressForm('919876543210')).toBe(true)
    expect(supportsAddressForm('+91 98765 43210')).toBe(true)
    expect(supportsAddressForm('14155550123')).toBe(false)
    expect(supportsAddressForm(null)).toBe(false)
  })
})

describe('address messages', () => {
  const base = { name: 'Ravi Kumar', order: '#1042', amount: 499, currency: 'INR' }

  it('asks for the address with the items', () => {
    const text = messageText('address', {
      ...base,
      items: [{ product_retailer_id: 'tee', name: 'T-shirt', quantity: 1, item_price: 499, currency: 'INR' }],
    })
    expect(text).toContain('#1042')
    expect(text).toContain('T-shirt')
    expect(text).toContain('*delivery address*')
  })

  it('shows the saved address, and drops the line when there is none', () => {
    expect(messageText('address_same', { ...base, address: 'Madhapur\nHyderabad' })).toContain('📍 Madhapur\nHyderabad')
    const shipped = messageText('shipped', { ...base, tracking: 'https://t.example/1' })
    expect(shipped).not.toContain('Delivering to')
    expect(renderMessage('Ship to: {address}', { ...base, address: 'Pune' })).toBe('Ship to: Pune')
  })

  it('has a packed message', () => {
    expect(messageText('packed', base)).toContain('packed')
  })
})

describe('Google Sheets', () => {
  it('accepts only Apps Script web app links', () => {
    expect(isValidSheetsUrl('https://script.google.com/macros/s/AKfycbx1234567890abcdefghij/exec')).toBe(true)
    expect(isValidSheetsUrl('https://script.google.com/macros/s/short/exec')).toBe(false)
    expect(isValidSheetsUrl('https://evil.example.com/macros/s/AKfycbx1234567890abcdefghij/exec')).toBe(false)
    expect(isValidSheetsUrl('http://script.google.com/macros/s/AKfycbx1234567890abcdefghij/exec')).toBe(false)
  })

  it('turns an order into a row with every heading', () => {
    const order = {
      id: 'o1',
      order_number: 1042,
      created_at: '2026-12-08T06:30:00Z',
      currency: 'INR',
      total: 539,
      status: 'confirmed',
      payment_status: 'paid',
      items: [{ product_retailer_id: 'tee', name: 'T-shirt', quantity: 2, item_price: 249.5, currency: 'INR' }],
      contact: { name: 'Ravi', phone: '919876543210' },
      shipping_address: { city: 'Hyderabad', pincode: '500081', full: 'Hyderabad - 500081' },
      tracking_url: null,
    } as unknown as Order
    const row = orderSheetRow(order, new Date('2026-12-08T07:00:00Z'))
    expect(Object.keys(row)).toEqual([...SHEET_HEADERS])
    expect(row).toMatchObject({
      Order: '#1042',
      Customer: 'Ravi',
      Phone: '+919876543210',
      Items: '2 × T-shirt',
      Payment: 'paid',
      Status: 'confirmed',
      City: 'Hyderabad',
      Pincode: '500081',
    })
    expect(row.Total).toContain('539')
  })

  it('ships a script with the same headings', () => {
    expect(SHEETS_APPS_SCRIPT).toContain(JSON.stringify(SHEET_HEADERS))
    expect(SHEETS_APPS_SCRIPT).toContain('function doPost(e)')
  })
})
