import { describe, expect, it } from 'vitest'
import { authStepHref, siteReturnTarget } from './site-return.js'

describe('public site post-login navigation', () => {
  it.each(['/checkout', '/vehicle', '/account', '/catalog/part/BOSCH/123-A', '/catalog/part/MANN/W%20610%2F9', '/ai-selection'])('preserves %s', path => {
    expect(siteReturnTarget(path)).toBe(path)
    expect(new URL(authStepHref('/verify/local-token', path), 'https://example.test').searchParams.get('returnTo')).toBe(path)
  })
  it('keeps only known search parameters; drops private fields', () => {
    expect(siteReturnTarget('/catalog/search?article=A1&brand=GAZ&email=private')).toBe('/catalog/search?article=A1&brand=GAZ')
    expect(siteReturnTarget('/vehicle?vin=secret')).toBe('/vehicle')
  })
  it.each([undefined, '//example.test', 'https://example.test', '/login', '/register', '/verify/token', '/reset/token', '/api', '/catalog/part/../A', '/catalog/part/MANN/W%2F..%2Fprofile', '/catalog/part/BRAND/%', '/\\other'])('drops unrecognised destinations', path => {
    expect(siteReturnTarget(path)).toBeNull()
    expect(authStepHref('/login', path)).toBe('/login')
  })
})
