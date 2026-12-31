import { describe, expect, it } from 'vitest'

import type { OfferDto } from '../../lib/catalog-api'
import { formatMarginPercent, formatMarkupPercent, pluralOffers, purchaseDetailsFor, safeFormatRub } from './purchase'

function makeOffer(overrides: Partial<OfferDto> = {}): OfferDto {
  return {
    id: 'offer-1',
    supplierId: 'rossko',
    supplierTitle: 'ROSSKO',
    brand: 'BOSCH',
    article: '04465-33450',
    name: 'Колодки тормозные',
    quantity: 4,
    deliveryDays: 2,
    isOriginal: false,
    crossSource: null,
    retailPriceKopecks: 123456,
    ...overrides,
  }
}

describe('маскировка закупки и маржи по праву', () => {
  it('владелец и менеджер видят закупку, если сервер её прислал', () => {
    const offer = makeOffer({ purchasePriceKopecks: 90000, marginKopecks: 33456, marginPercentBp: 3717 })

    for (const role of ['owner', 'manager'] as const) {
      expect(purchaseDetailsFor(role, offer)).toEqual({
        purchasePriceKopecks: 90000,
        marginKopecks: 33456,
        marginPercentBp: 3717,
      })
    }
  })

  it('бухгалтер не видит закупку даже при наличии полей в объекте (защита в глубину)', () => {
    const offer = makeOffer({ purchasePriceKopecks: 90000, marginKopecks: 33456 })
    expect(purchaseDetailsFor('accountant', offer)).toBeNull()
  })

  it('если сервер не прислал закупку — UI не придумывает её из розничной цены', () => {
    const offer = makeOffer()
    expect(purchaseDetailsFor('owner', offer)).toBeNull()
    expect(purchaseDetailsFor('manager', offer)).toBeNull()
    // Розничная цена не превращается в «закупку».
    expect(offer.retailPriceKopecks).toBe(123456)
  })

  it('некорректные числа не показываются', () => {
    expect(purchaseDetailsFor('owner', makeOffer({ purchasePriceKopecks: -1 }))).toBeNull()
    expect(purchaseDetailsFor('owner', makeOffer({ purchasePriceKopecks: 10.5 }))).toBeNull()
  })

  it('маржа без закупки не выводится', () => {
    expect(purchaseDetailsFor('owner', makeOffer({ marginKopecks: 1000, marginPercentBp: 500 }))).toBeNull()
  })

  it('закупка без маржи показывается только закупкой', () => {
    expect(purchaseDetailsFor('owner', makeOffer({ purchasePriceKopecks: 90000 }))).toEqual({
      purchasePriceKopecks: 90000,
    })
  })
})

describe('formatMarginPercent: базисные пункты без float-хвостов', () => {
  it('2550 bp = 25,50 %', () => {
    expect(formatMarginPercent(2550)).toBe('25,50 %')
  })

  it('целые проценты без дробной части', () => {
    expect(formatMarginPercent(2500)).toBe('25 %')
    expect(formatMarginPercent(0)).toBe('0 %')
    expect(formatMarginPercent(100)).toBe('1 %')
  })

  it('дробные и отрицательные значения', () => {
    expect(formatMarginPercent(1234)).toBe('12,34 %')
    expect(formatMarginPercent(1)).toBe('0,01 %')
    expect(formatMarginPercent(-500)).toBe('-5 %')
  })

  it('фактическая наценка к закупке 1400/1401 bp → «14 %» / «14,01 %»', () => {
    expect(formatMarginPercent(1400)).toBe('14 %')
    expect(formatMarginPercent(1401)).toBe('14,01 %')
  })
})

describe('formatMarkupPercent: наценка профиля без лишних нулей', () => {
  it('1400 bp = 14 %, 1401 bp = 14,01 %, дробная 1450 bp = 14,5 %', () => {
    expect(formatMarkupPercent(1400)).toBe('14 %')
    expect(formatMarkupPercent(1401)).toBe('14,01 %')
    expect(formatMarkupPercent(1450)).toBe('14,5 %')
  })

  it('ноль, сотые и отрицательные значения', () => {
    expect(formatMarkupPercent(0)).toBe('0 %')
    expect(formatMarkupPercent(100)).toBe('1 %')
    expect(formatMarkupPercent(1405)).toBe('14,05 %')
    expect(formatMarkupPercent(1410)).toBe('14,1 %')
    expect(formatMarkupPercent(-500)).toBe('-5 %')
  })
})

describe('safeFormatRub и склонения', () => {
  it('копейки → рубли; невалидное значение не роняет экран', () => {
    expect(safeFormatRub(123456)).toBe('1 234,56 ₽')
    expect(safeFormatRub(0)).toBe('0,00 ₽')
    expect(safeFormatRub(10.5)).toBe('—')
  })

  it('склоняет «предложение» по-русски', () => {
    expect(pluralOffers(0)).toBe('0 предложений')
    expect(pluralOffers(1)).toBe('1 предложение')
    expect(pluralOffers(2)).toBe('2 предложения')
    expect(pluralOffers(4)).toBe('4 предложения')
    expect(pluralOffers(5)).toBe('5 предложений')
    expect(pluralOffers(11)).toBe('11 предложений')
    expect(pluralOffers(21)).toBe('21 предложение')
    expect(pluralOffers(111)).toBe('111 предложений')
  })
})
