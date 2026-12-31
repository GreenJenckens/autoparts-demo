import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { OfferDto, QuoteSearchDto, SearchProfileDto } from '../lib/catalog-api'

const hoisted = vi.hoisted(() => ({
  role: 'manager' as 'owner' | 'manager' | 'accountant',
  search: { q: 'q-1' } as Record<string, unknown>,
  navigate: vi.fn(),
  quote: null as unknown,
}))

vi.mock('@tanstack/react-router', async () => {
  const { createElement } = await import('react')
  return {
    Link: ({ to, children, ...rest }: { to: string; children?: ReactNode; [key: string]: unknown }) =>
      createElement('a', { href: to, ...rest }, children),
    useNavigate: () => hoisted.navigate,
    useSearch: () => hoisted.search,
  }
})

vi.mock('../lib/session', () => ({
  useSession: () => ({ status: 'authenticated', user: { role: hoisted.role } }),
}))

vi.mock('../features/catalog/queries', () => ({
  useSuppliersQuery: () => ({ data: undefined, isPending: true, isError: false, error: null, refetch: vi.fn() }),
  useQuoteHistoryQuery: () => ({ data: [], isPending: false, isFetching: false, error: null, refetch: vi.fn() }),
  useQuoteQuery: () => ({ data: hoisted.quote, isPending: false, isFetching: false, error: null, refetch: vi.fn() }),
  useQuoteAnalogsQuery: () => ({ data: undefined, isFetching: false, isError: false, error: null, refetch: vi.fn() }),
  useCreateQuoteMutation: () => ({ isPending: false, error: null, mutate: vi.fn() }),
}))

vi.mock('../features/orders/queries', () => ({
  useCartQuery: () => ({ data: undefined, isPending: false, isFetching: false, error: null, refetch: vi.fn() }),
  useAddCartItemMutation: () => ({ isPending: false, mutate: vi.fn() }),
}))

vi.mock('../features/orders/ManualItem', () => ({
  ManualItemDialog: () => null,
  useManualCartItem: () => ({ pending: false, error: null, submit: vi.fn(), resetError: vi.fn() }),
}))

vi.mock('../features/catalog/fapi-photo-queries', () => ({
  useFapiPhotoCacheQuery: () => ({ data: undefined, isPending: false, isError: false, error: null }),
  useRequestFapiPhotoMutation: () => ({ mutateAsync: vi.fn(), isPending: false, data: undefined }),
}))

vi.mock('../features/catalog/photo-lookup-queries', () => ({
  useOfferPhotoLookupQuery: () => ({ data: undefined, isPending: true, isError: false }),
}))

import { ProcenkaPage } from './procenka'

const MARKUP_TITLE = 'Наценка по ценовому профилю; фактический процент в строке — с учётом округления'
const PROFILE_TITLE = 'Ценовой профиль, по которому посчитана розничная цена'

function makeOffer(overrides: Partial<OfferDto> = {}): OfferDto {
  return {
    id: 'offer-1',
    supplierId: 'rossko',
    supplierTitle: 'ROSSKO',
    brand: 'BOSCH',
    article: '04465-33450',
    name: 'Колодки тормозные передние',
    quantity: 4,
    deliveryDays: 2,
    isOriginal: false,
    crossSource: null,
    retailPriceKopecks: 642732,
    purchasePriceKopecks: 563800,
    marginKopecks: 78932,
    marginPercentBp: 1400,
    ...overrides,
  }
}

function makeProfile(overrides: Partial<SearchProfileDto> = {}): SearchProfileDto {
  return {
    id: 'profile-base',
    name: 'Базовая',
    markupBp: 1400,
    fixedKopecks: 0,
    rounding: 'none',
    version: 1,
    ...overrides,
  }
}

function makeQuote(overrides: Partial<QuoteSearchDto> = {}): QuoteSearchDto {
  return {
    id: 'q-1',
    article: '04465-33450',
    brand: null,
    exactOnly: false,
    status: 'completed',
    createdAt: '2026-12-18T09:00:00.000Z',
    completedAt: '2026-12-18T09:00:02.000Z',
    profile: makeProfile(),
    sources: [
      { supplierId: 'rossko', title: 'ROSSKO', status: 'ready', offerCount: 1, durationMs: 120 },
    ],
    offers: [makeOffer()],
    totalOffers: 1,
    fapi: null,
    ...overrides,
  }
}

beforeEach(() => {
  hoisted.role = 'manager'
  hoisted.search = { q: 'q-1' }
  hoisted.navigate.mockReset()
  hoisted.quote = makeQuote()
})

afterEach(() => {
  cleanup()
})

describe('Procenka: наценка к закупке в мета-строке профиля', () => {
  it('показывает профиль «Базовая» и наценку 14 % к закупке из markupBp 1400', () => {
    render(<ProcenkaPage />)

    const meta = screen.getByText('профиль «Базовая» · наценка 14 % к закупке')
    expect(meta.getAttribute('title')).toBe(MARKUP_TITLE)

    // В проценке нет прежней «маржи»: колонка, метка и процент — про наценку к закупке.
    expect(screen.getByText('Наценка, ₽')).toBeTruthy()
    expect(screen.getByText('наценка к закупке')).toBeTruthy()
    expect(screen.getByText('14 %')).toBeTruthy()
    expect(screen.getByText('789,32 ₽')).toBeTruthy()
    expect(screen.queryByText(/маржа/i)).toBeNull()
    expect(screen.queryByText('Маржа, ₽')).toBeNull()
  })

  it('дробный markupBp 1450 выводится как «14,5 %» без лишнего нуля', () => {
    hoisted.quote = makeQuote({ profile: makeProfile({ name: 'Интернет цена', markupBp: 1450 }) })
    render(<ProcenkaPage />)

    const meta = screen.getByText('профиль «Интернет цена» · наценка 14,5 % к закупке')
    expect(meta.getAttribute('title')).toBe(MARKUP_TITLE)
  })

  it('markupBp 1401 выводится как «14,01 %»', () => {
    hoisted.quote = makeQuote({
      profile: makeProfile({ markupBp: 1401 }),
      offers: [makeOffer({ marginPercentBp: 1401 })],
    })
    render(<ProcenkaPage />)

    expect(screen.getByText('профиль «Базовая» · наценка 14,01 % к закупке')).toBeTruthy()
    expect(screen.getByText('14,01 %')).toBeTruthy()
  })

  it('нулевая наценка профиля — это «0 %», а не пропуск значения', () => {
    hoisted.quote = makeQuote({ profile: makeProfile({ markupBp: 0 }) })
    render(<ProcenkaPage />)

    expect(screen.getByText('профиль «Базовая» · наценка 0 % к закупке')).toBeTruthy()
  })

  it('без markupBp показывает только имя профиля, как раньше, и не падает', () => {
    const oldProfile = {
      id: 'profile-old',
      name: 'Старая',
      fixedKopecks: 0,
      rounding: 'none',
    } as unknown as SearchProfileDto
    hoisted.quote = makeQuote({ profile: oldProfile })
    render(<ProcenkaPage />)

    const meta = screen.getByText('профиль «Старая»')
    expect(meta.textContent).toBe('профиль «Старая»')
    expect(meta.getAttribute('title')).toBe(PROFILE_TITLE)
    expect(meta.textContent).not.toMatch(/наценка/u)
  })

  it('без профиля мета-строка не содержит ни профиля, ни наценки профиля', () => {
    hoisted.quote = makeQuote({ profile: null })
    render(<ProcenkaPage />)

    const metaLine = screen.getByText(/Статус поиска:/u).closest('p')
    expect(metaLine).toBeTruthy()
    expect(metaLine?.textContent).toContain('1 предложение до фильтров')
    expect(metaLine?.textContent).not.toContain('профиль «')
    expect(metaLine?.textContent).not.toContain('наценка')
    expect(screen.queryByTitle(MARKUP_TITLE)).toBeNull()
  })

  it('справка в рейке говорит о наценке к закупке для сотрудника с доступом', () => {
    render(<ProcenkaPage />)
    expect(
      screen.getByText(/Закупочные цены и наценка к закупке видны вам как сотруднику с доступом к закупке\./u),
    ).toBeTruthy()
  })
})
