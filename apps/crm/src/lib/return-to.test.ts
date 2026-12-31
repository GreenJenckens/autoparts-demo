import { afterEach, describe, expect, it, vi } from 'vitest'

import { consumeReturnTo, isSafeReturnPath, saveReturnTo } from './return-to'

afterEach(() => {
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('возврат после входа', () => {
  it('сохраняет и отдаёт внутренний адрес, затем очищает его', () => {
    saveReturnTo('/orders?q=123#details')
    expect(consumeReturnTo()).toBe('/orders?q=123#details')
    expect(consumeReturnTo()).toBe('/')
  })

  it('без сохранённого адреса возвращает /', () => {
    expect(consumeReturnTo()).toBe('/')
  })

  it('не принимает protocol-relative и абсолютные адреса (open redirect)', () => {
    expect(isSafeReturnPath('//evil.example/login')).toBe(false)
    expect(isSafeReturnPath('https://evil.example')).toBe(false)
    expect(isSafeReturnPath('javascript:alert(1)')).toBe(false)
    expect(isSafeReturnPath('/finance')).toBe(true)

    saveReturnTo('//evil.example')
    expect(consumeReturnTo()).toBe('/')
  })

  it('переживает недоступный sessionStorage', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(() => saveReturnTo('/orders')).not.toThrow()

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(consumeReturnTo()).toBe('/')
  })
})
