import { describe, expect, it } from 'vitest'

import { formatMoneyInput, parseMoneyInput } from './money-input'

describe('parseMoneyInput', () => {
  it('понимает рубли с копейками, запятой и пробелами', () => {
    expect(parseMoneyInput('3000')).toBe(300_000)
    expect(parseMoneyInput('3000,00')).toBe(300_000)
    expect(parseMoneyInput('3000,5')).toBe(300_050)
    expect(parseMoneyInput('3 084,07')).toBe(308_407)
    expect(parseMoneyInput('0,01')).toBe(1)
    expect(parseMoneyInput('0')).toBe(0)
    expect(parseMoneyInput('  ')).toBeUndefined()
  })

  it('отклоняет мусор и отрицательные значения', () => {
    expect(parseMoneyInput('12,345')).toBeNull()
    expect(parseMoneyInput('-10')).toBeNull()
    expect(parseMoneyInput('1e6')).toBeNull()
    expect(parseMoneyInput('три тысячи')).toBeNull()
  })
})

describe('formatMoneyInput', () => {
  it('показывает копейки без символа валюты', () => {
    expect(formatMoneyInput(300_000)).toBe('3 000,00')
    expect(formatMoneyInput(308_407)).toBe('3 084,07')
    expect(formatMoneyInput(1)).toBe('0,01')
    expect(formatMoneyInput(undefined)).toBe('')
  })
})
