import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { OfferDto } from '../../lib/catalog-api'

vi.mock('./photo-lookup-queries', () => ({
  useOfferPhotoLookupQuery: () => ({ data: undefined, isPending: true, isError: false }),
}))

vi.mock('./fapi-photo-queries', () => ({
  useFapiPhotoCacheQuery: () => ({ data: undefined, isPending: false, isError: false, error: null }),
  useRequestFapiPhotoMutation: () => ({ mutateAsync: vi.fn(), isPending: false, data: undefined }),
}))

import { OfferList } from './OfferList'
import { isQuickStock } from './group-offers'

afterEach(() => cleanup())

const PRESENTATION = {
  routeId: 'route-1',
  routeCode: 'DEMO_CITY',
  displayName: 'Склад Примероград, Демонстрационная',
  color: '#2e7d32',
  delivery: { mode: 'supplier', minHours: 2, maxHours: 4, minDays: 0, maxDays: 1, text: null },
}

function offer(overrides: Partial<OfferDto> = {}): OfferDto {
  return {
    id: 'o1',
    supplierId: 'rossko',
    supplierTitle: 'ROSSKO',
    brand: 'BOSCH',
    article: '04465-33450',
    name: 'Колодки тормозные передние',
    quantity: 4,
    deliveryDays: 0,
    isOriginal: true,
    crossSource: null,
    retailPriceKopecks: 123456,
    presentation: PRESENTATION,
    ...overrides,
  }
}

function rowOf(article: string): HTMLElement {
  return screen.getByText(article).closest('li') as HTMLElement
}

describe('OfferList: цветовые метки складов только в «В наличии»', () => {
  it('цветной тинт и левая полоса только для available (deliveryDays ≤ 1)', () => {
    const offers = [
      offer({ id: 'available', article: 'AVAIL-1', deliveryDays: 1 }),
      offer({ id: 'exact', article: 'EXACT-1', deliveryDays: 2, presentation: { ...PRESENTATION, color: '#c2185b' } }),
      offer({ id: 'analog', article: 'ANALOG-1', deliveryDays: 5, isOriginal: false, presentation: { ...PRESENTATION, color: '#f9a825' } }),
    ]
    expect(offers.filter(isQuickStock).map((o) => o.id)).toEqual(['available'])
    render(<OfferList offers={offers} totalOffers={offers.length} role="manager" filtered={false} />)

    const available = rowOf('AVAIL-1')
    expect(available.style.borderLeft).toContain('3px solid')
    expect(available.style.borderLeft).toContain('46, 125, 50')
    expect(available.style.background).toContain('color-mix')
    const exact = rowOf('EXACT-1')
    expect(exact.style.borderLeft).toBe('')
    expect(exact.style.background).toBe('')
    const analog = rowOf('ANALOG-1')
    expect(analog.style.borderLeft).toBe('')
    expect(analog.style.background).toBe('')
  })

  it('displayName склада виден у available и не показывается у exact/analog', () => {
    render(
      <OfferList
        offers={[
          offer({ id: 'a', article: 'AVAIL-1' }),
          offer({ id: 'e', article: 'EXACT-1', deliveryDays: 2, presentation: { ...PRESENTATION, displayName: 'Склад Пермь' } }),
        ]}
        totalOffers={2}
        role="manager"
        filtered={false}
      />,
    )
    expect(screen.getByText('Склад Примероград, Демонстрационная')).toBeTruthy()
    expect(screen.queryByText('Склад Пермь')).toBeNull()
  })

  it('без presentation/цвета — нейтральная строка; невалидный цвет не применяется', () => {
    render(
      <OfferList
        offers={[
          offer({ id: 'none', article: 'NO-PRESENTATION', presentation: null }),
          offer({ id: 'nocolor', article: 'NO-COLOR', presentation: { ...PRESENTATION, color: null } }),
          offer({ id: 'bad', article: 'BAD-COLOR', presentation: { ...PRESENTATION, color: 'red' as unknown as string } }),
        ]}
        totalOffers={3}
        role="manager"
        filtered={false}
      />,
    )
    for (const article of ['NO-PRESENTATION', 'NO-COLOR', 'BAD-COLOR']) {
      expect(rowOf(article).style.borderLeft).toBe('')
    }
  })

  it('длинный displayName не растягивает строку; цена и корзина на месте', () => {
    render(
      <OfferList
        offers={[offer({ presentation: { ...PRESENTATION, displayName: 'Очень длинное название склада '.repeat(12) } })]}
        totalOffers={1}
        role="owner"
        filtered={false}
        canAddToCart
        onAddToCart={() => undefined}
      />,
    )
    const row = rowOf('04465-33450')
    expect(within(row).getByTitle(/Очень длинное название склада/)).toBeTruthy()
    expect(within(row).getByText('1 234,56 ₽')).toBeTruthy()
    expect(within(row).getByRole('button', { name: /В корзину/ })).toBeTruthy()
  })
})
