import { describe, expect, it } from 'vitest'
import { MetaApiError, metaErrorMessage, metaFailureText } from './meta-api'

describe('metaErrorMessage', () => {
  it('prefers the user-facing title and message over "Invalid parameter"', () => {
    expect(
      metaErrorMessage({
        message: 'Invalid parameter',
        error_user_title: 'Message template body has too many variables',
        error_user_msg: 'Reduce the number of variables or add more text.',
      }),
    ).toBe('Message template body has too many variables: Reduce the number of variables or add more text.')
  })

  it('falls back to the generic message', () => {
    expect(metaErrorMessage({ message: 'Invalid parameter' })).toBe('Invalid parameter')
    expect(metaErrorMessage(undefined)).toBeNull()
  })
})

describe('metaFailureText', () => {
  it('adds Meta details once', () => {
    const e = new MetaApiError('Invalid parameter', { httpStatus: 400, details: 'Button text too long' })
    expect(metaFailureText(e, 'x')).toBe('Invalid parameter (Button text too long)')
    expect(metaFailureText(new Error(''), 'fallback')).toBe('fallback')
  })
})
