import { describe, expect, it } from 'vitest'
import {
  validateAutomation,
  validateOfficialApplication,
  validateProfile,
} from './business-profile'

describe('validateProfile', () => {
  it('tidies input into the body Meta expects', () => {
    const r = validateProfile({
      about: '  Fresh phones every day  ',
      email: 'hello@shop.in',
      websites: ['https://shop.in', '', 'https://instagram.com/shop'],
      vertical: 'retail',
    })
    expect(r).toEqual({
      ok: true,
      body: {
        messaging_product: 'whatsapp',
        about: 'Fresh phones every day',
        email: 'hello@shop.in',
        websites: ['https://shop.in', 'https://instagram.com/shop'],
        vertical: 'RETAIL',
      },
    })
  })

  it('allows clearing optional fields', () => {
    const r = validateProfile({ address: '', email: '', websites: [], vertical: '' })
    expect(r.ok).toBe(true)
  })

  it('refuses what Meta would refuse', () => {
    expect(validateProfile({ about: '   ' })).toMatchObject({ ok: false, error: 'aboutRequired' })
    expect(validateProfile({ about: 'x'.repeat(140) })).toMatchObject({
      ok: false,
      error: 'aboutTooLong',
      values: { max: 139 },
    })
    expect(validateProfile({ email: 'not-an-email' })).toMatchObject({ error: 'emailInvalid' })
    expect(validateProfile({ websites: ['shop.in'] })).toMatchObject({ error: 'websiteInvalid' })
    expect(
      validateProfile({ websites: ['https://a.in', 'https://b.in', 'https://c.in'] }),
    ).toMatchObject({ error: 'tooManyWebsites' })
    expect(validateProfile({ vertical: 'SPACESHIPS' })).toMatchObject({ error: 'categoryInvalid' })
    expect(validateProfile({ description: 'x'.repeat(513) })).toMatchObject({
      error: 'descriptionTooLong',
    })
  })
})

describe('validateAutomation', () => {
  it('drops blanks and a leading slash', () => {
    const r = validateAutomation({
      prompts: ['Opening hours?', ''],
      commands: [
        { command_name: '/menu', command_description: 'See our menu' },
        { command_name: '', command_description: '' },
      ],
    })
    expect(r).toEqual({
      ok: true,
      value: {
        prompts: ['Opening hours?'],
        commands: [{ command_name: 'menu', command_description: 'See our menu' }],
      },
    })
  })

  it('refuses emoji, duplicates and half-filled commands', () => {
    expect(validateAutomation({ prompts: ['Hi 👋'], commands: [] })).toMatchObject({ error: 'noEmoji' })
    expect(
      validateAutomation({
        prompts: [],
        commands: [
          { command_name: 'menu', command_description: 'a' },
          { command_name: 'MENU', command_description: 'b' },
        ],
      }),
    ).toMatchObject({ error: 'commandDuplicate' })
    expect(
      validateAutomation({ prompts: [], commands: [{ command_name: 'menu', command_description: '' }] }),
    ).toMatchObject({ error: 'commandIncomplete' })
    expect(
      validateAutomation({ prompts: [], commands: [{ command_name: 'my menu', command_description: 'x' }] }),
    ).toMatchObject({ error: 'commandNameInvalid' })
    expect(validateAutomation({ prompts: ['a', 'b', 'c', 'd', 'e'], commands: [] })).toMatchObject({
      error: 'tooManyPrompts',
    })
  })
})

describe('validateOfficialApplication', () => {
  it('needs a website and a country', () => {
    expect(
      validateOfficialApplication({ business_website_url: 'shop.in', primary_country_of_operation: 'India' }),
    ).toMatchObject({ error: 'websiteInvalid' })
    expect(
      validateOfficialApplication({ business_website_url: 'https://shop.in', primary_country_of_operation: ' ' }),
    ).toMatchObject({ error: 'countryRequired' })
  })

  it('takes 5 to 10 supporting links, or none', () => {
    const base = { business_website_url: 'https://shop.in', primary_country_of_operation: 'India' }
    expect(validateOfficialApplication({ ...base, supporting_links: ['https://a.in'] })).toMatchObject({
      error: 'linksCount',
    })
    const five = Array.from({ length: 5 }, (_, i) => `https://news${i}.in/story`)
    expect(validateOfficialApplication({ ...base, supporting_links: [...five, ''] })).toEqual({
      ok: true,
      body: { ...base, supporting_links: five },
    })
    expect(validateOfficialApplication(base)).toEqual({ ok: true, body: base })
  })
})
