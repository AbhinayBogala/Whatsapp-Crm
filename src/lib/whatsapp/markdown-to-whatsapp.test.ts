import { describe, expect, it } from 'vitest'
import { markdownToWhatsApp } from './markdown-to-whatsapp'

describe('markdownToWhatsApp', () => {
  it('turns **bold** into WhatsApp *bold*', () => {
    expect(markdownToWhatsApp('Price is **₹499** today')).toBe('Price is *₹499* today')
  })

  it('handles several bold runs on one line', () => {
    expect(markdownToWhatsApp('**Name:** Ravi, **City:** Hyd')).toBe('*Name:* Ravi, *City:* Hyd')
  })

  it('turns __bold__ and ***bold italic***', () => {
    expect(markdownToWhatsApp('__hi__ and ***wow***')).toBe('*hi* and *_wow_*')
  })

  it('turns ~~strike~~ into ~strike~', () => {
    expect(markdownToWhatsApp('~~old~~ new')).toBe('~old~ new')
  })

  it('turns headings into bold lines', () => {
    expect(markdownToWhatsApp('## Our menu\nTea')).toBe('*Our menu*\nTea')
    expect(markdownToWhatsApp('### **Offers**')).toBe('*Offers*')
  })

  it('flattens Markdown links', () => {
    expect(markdownToWhatsApp('[Pay here](https://pay.example/x)')).toBe('Pay here: https://pay.example/x')
  })

  it('keeps WhatsApp formatting and bullet lists as they are', () => {
    const text = '*Bold* _italic_\n* one\n- two'
    expect(markdownToWhatsApp(text)).toBe(text)
  })

  it('never rewrites code', () => {
    expect(markdownToWhatsApp('Use `**x**` here')).toBe('Use `**x**` here')
  })

  it('drops a leftover unbalanced ** to a single *', () => {
    expect(markdownToWhatsApp('**open\nclose**')).toBe('*open\nclose*')
  })

  it('leaves plain text alone', () => {
    expect(markdownToWhatsApp('Namaste! Ela unnaru?')).toBe('Namaste! Ela unnaru?')
    expect(markdownToWhatsApp('')).toBe('')
  })
})
