import { describe, expect, it } from 'vitest'

import type { OfferDto } from '../../lib/catalog-api'
import { crossBadgeFor, isQuickStock } from './group-offers'

function offer(overrides: Partial<OfferDto> = {}): OfferDto {
  return {
    id: 'offer-1',
    supplierId: 'rossko',
    supplierTitle: 'ROSSKO',
    brand: 'BOSCH',
    article: '04465-33450',
    name: 'Колодки',
    quantity: 1,
    deliveryDays: 2,
    isOriginal: false,
    crossSource: null,
    retailPriceKopecks: 10000,
    ...overrides,
  }
}

describe('быстрый остаток', () => {
  it('требует и положительного остатка, и подтверждённого срока до суток', () => {
    expect(isQuickStock(offer({ deliveryDays: 1 }))).toBe(true)
    expect(isQuickStock(offer({ quantity: 0, deliveryDays: 0 }))).toBe(false)
    expect(isQuickStock(offer({ deliveryDays: null }))).toBe(false)
    expect(isQuickStock(offer({ deliveryDays: 2 }))).toBe(false)
  })
})

describe('crossBadgeFor', () => {
  it('у оригинала метки кросса нет', () => {
    expect(crossBadgeFor(offer({ isOriginal: true, crossSource: null }))).toBeNull()
  })

  it('FAPI — основной источник, поставщик — резервный', () => {
    expect(crossBadgeFor(offer({ crossSource: 'fapi' }))?.label).toBe('кросс FAPI')
    expect(crossBadgeFor(offer({ crossSource: 'supplier' }))?.label).toBe('кросс поставщика')
  })

  it('без известного источника — без метки, а не с выдуманной', () => {
    expect(crossBadgeFor(offer({ crossSource: null }))).toBeNull()
  })
})
