import { describe, expect, it } from 'vitest'

import {
  availabilityNote,
  bestDeliveryOffer,
  bestPriceOffer,
  brandFacets,
  buildVisibleSections,
  defaultSearchFilters,
  deliveryBadge,
  deliveryTone,
  filterOffers,
  formatRubles,
  formatUpdatedTime,
  hasActiveFilters,
  activeFilterCount,
  parseSearchHash,
  pluralRu,
  priceRange,
  searchFiltersToHash,
  isRequestedArticle,
  sectionKeyOf,
  sortOffers,
  uniqueBrandCount,
  type SearchFilters,
} from './search-model'
import type { CatalogOffer } from './site-api'

function offer(overrides: Partial<CatalogOffer> = {}): CatalogOffer {
  return {
    brand: 'TOYOTA',
    article: '4851080494',
    name: 'Амортизатор подвески',
    retailPriceKopecks: 100000,
    quantity: 1,
    deliveryDays: 0,
    isOriginal: true,
    ...overrides,
  }
}

function withFilters(patch: Partial<SearchFilters>): SearchFilters {
  return { ...defaultSearchFilters(), ...patch }
}

describe('search-model: hash-состояние фильтров', () => {
  it('сериализует и читает все поля; бренды с ; и запятой кодируются', () => {
    const filters: SearchFilters = {
      brands: ['A;B', 'TOYOTA', 'Точка Опоры, "тест"'],
      deadline: 'd2',
      priceMin: 500,
      priceMax: 15000,
      availability: 3,
      kind: 'analog',
      sort: 'price-desc',
    }
    const hash = searchFiltersToHash(filters)
    expect(hash.startsWith('#')).toBe(true)
    expect(hash).not.toContain('A;B')
    expect(parseSearchHash(hash)).toEqual(filters)
  })

  it('по умолчанию hash пустой и фильтры нейтральны', () => {
    expect(searchFiltersToHash(defaultSearchFilters())).toBe('')
    expect(parseSearchHash('')).toEqual(defaultSearchFilters())
    expect(parseSearchHash('#')).toEqual(defaultSearchFilters())
    expect(hasActiveFilters(defaultSearchFilters())).toBe(false)
    expect(activeFilterCount(defaultSearchFilters())).toBe(0)
  })

  it('поддерживает частичные границы цены, игнорирует мусор и дубли брендов', () => {
    expect(parseSearchHash('#price=500-')).toMatchObject({ priceMin: 500, priceMax: null })
    expect(parseSearchHash('#price=-2000')).toMatchObject({ priceMin: null, priceMax: 2000 })
    expect(parseSearchHash('#price=-')).toEqual(defaultSearchFilters())
    expect(parseSearchHash('#price=abc-2000')).toEqual(defaultSearchFilters())
    expect(parseSearchHash('#deadline=bogus,kind=weird,sort=foo,availability=-2,price=1.5-2')).toEqual(
      defaultSearchFilters(),
    )
    expect(parseSearchHash('#availability=0')).toEqual(defaultSearchFilters())
    expect(parseSearchHash('#brands=TOYOTA;TOYOTA;;%20KYB%20')).toMatchObject({ brands: ['TOYOTA', 'KYB'] })
    // битый процентный код не роняет разбор
    expect(parseSearchHash('#brands=%E0%A4%A;KYB')).toMatchObject({ brands: ['%E0%A4%A', 'KYB'] })
    expect(parseSearchHash('deadline=stock,kind=original,sort=brand-asc')).toMatchObject({
      deadline: 'stock',
      kind: 'original',
      sort: 'brand-asc',
    })
  })

  it('считает активные группы фильтров (бренды — одна группа, сортировка не фильтр)', () => {
    const filters: SearchFilters = {
      ...defaultSearchFilters(),
      brands: ['TOYOTA', 'KYB'],
      deadline: 'today',
      priceMin: 100,
      availability: 2,
      kind: 'original',
      sort: 'price-asc',
    }
    expect(activeFilterCount(filters)).toBe(5)
    expect(hasActiveFilters(filters)).toBe(true)
    expect(hasActiveFilters(withFilters({ sort: 'price-asc' }))).toBe(false)
    expect(hasActiveFilters(withFilters({ priceMin: 0 }))).toBe(true)
  })
})

describe('search-model: фильтрация предложений', () => {
  const offers: CatalogOffer[] = [
    offer({ brand: 'TOYOTA', article: '1', retailPriceKopecks: 100000, quantity: 2, deliveryDays: 0, isOriginal: true }),
    offer({ brand: 'KYB', article: '2', retailPriceKopecks: 50000, quantity: 5, deliveryDays: 0, isOriginal: false }),
    offer({ brand: 'Febest', article: '3', retailPriceKopecks: 30000, quantity: 0, deliveryDays: 0, isOriginal: false }),
    offer({ brand: 'Febest', article: '4', retailPriceKopecks: 70000, quantity: 3, deliveryDays: 1, isOriginal: false }),
    offer({ brand: 'KYB', article: '5', retailPriceKopecks: 200000, quantity: 1, deliveryDays: 2, isOriginal: false }),
    offer({ brand: 'TOYOTA', article: '6', retailPriceKopecks: 300000, quantity: 1, deliveryDays: 3, isOriginal: true }),
    offer({ brand: 'GSP', article: '7', retailPriceKopecks: 40000, quantity: 10, deliveryDays: 4, isOriginal: false }),
    offer({ brand: 'MANN', article: '8', retailPriceKopecks: 150000, quantity: 0, deliveryDays: 7, isOriginal: false }),
  ]
  const articles = (filters: SearchFilters): string[] =>
    filterOffers(offers, filters).map((item) => item.article)

  it('«На складе» = quantity>0 (любой срок), «Сегодня» = deliveryDays===0', () => {
    expect(articles(withFilters({ deadline: 'stock' }))).toEqual(['1', '2', '4', '5', '6', '7'])
    expect(articles(withFilters({ deadline: 'today' }))).toEqual(['1', '2'])
    expect(articles(withFilters({ deadline: 'd1' }))).toEqual(['1', '2', '4'])
    expect(articles(withFilters({ deadline: 'd2' }))).toEqual(['1', '2', '4', '5'])
    expect(articles(withFilters({ deadline: 'd3' }))).toEqual(['1', '2', '4', '5', '6'])
    expect(articles(withFilters({ deadline: 'any' }))).toHaveLength(8)
  })

  it('бренды — multi (OR), тип — оригинал/аналоги, наличие — не меньше N шт', () => {
    expect(articles(withFilters({ brands: ['TOYOTA', 'GSP'] }))).toEqual(['1', '6', '7'])
    expect(articles(withFilters({ kind: 'original' }))).toEqual(['1', '6'])
    expect(articles(withFilters({ kind: 'analog' }))).toEqual(['2', '3', '4', '5', '7', '8'])
    expect(articles(withFilters({ availability: 5 }))).toEqual(['2', '7'])
    expect(articles(withFilters({ availability: 0 }))).toHaveLength(8)
  })

  it('цена в рублях включительно, копейки не теряются', () => {
    expect(articles(withFilters({ priceMin: 500 }))).toEqual(['1', '2', '4', '5', '6', '8'])
    expect(articles(withFilters({ priceMax: 1000 }))).toEqual(['1', '2', '3', '4', '7'])
    expect(articles(withFilters({ priceMin: 1000, priceMax: 1000 }))).toEqual(['1'])
    expect(articles(withFilters({ priceMin: 70000 }))).toEqual([])
    const kopecks = [offer({ article: 'k', retailPriceKopecks: 50050 })]
    expect(filterOffers(kopecks, withFilters({ priceMin: 500, priceMax: 501 }))).toHaveLength(1)
    expect(filterOffers(kopecks, withFilters({ priceMin: 500, priceMax: 500 }))).toHaveLength(0)
    expect(filterOffers(kopecks, withFilters({ priceMin: 501 }))).toHaveLength(0)
    // фильтры комбинируются по И
    expect(articles(withFilters({ brands: ['Febest'], deadline: 'stock' }))).toEqual(['4'])
    expect(articles(withFilters({ brands: ['Febest'], kind: 'analog', priceMax: 800 }))).toEqual(['3', '4'])
  })
})

describe('search-model: сортировка', () => {
  const offers: CatalogOffer[] = [
    offer({ brand: 'KYB', article: 'b', retailPriceKopecks: 50000, deliveryDays: 2 }),
    offer({ brand: 'Febest', article: 'c', retailPriceKopecks: 50000, deliveryDays: 0 }),
    offer({ brand: 'GSP', article: 'a', retailPriceKopecks: 90000, deliveryDays: 1 }),
    offer({ brand: 'Febest', article: 'd', retailPriceKopecks: 30000, deliveryDays: 4 }),
  ]
  const order = (sort: Parameters<typeof sortOffers>[1]): string[] =>
    sortOffers(offers, sort).map((item) => item.article)

  it('срок↑ (по умолчанию): deliveryDays asc, затем цена asc', () => {
    expect(order('deadline-asc')).toEqual(['c', 'a', 'b', 'd'])
  })

  it('цена↑ / цена↓ / бренд', () => {
    expect(order('price-asc')).toEqual(['d', 'c', 'b', 'a'])
    expect(order('price-desc')).toEqual(['a', 'c', 'b', 'd'])
    expect(order('brand-asc')).toEqual(['d', 'c', 'a', 'b'])
  })

  it('не мутирует исходный массив', () => {
    const source = [...offers]
    sortOffers(source, 'price-desc')
    expect(source).toEqual(offers)
  })
})

describe('search-model: секции и лимит показа', () => {
  const offers: CatalogOffer[] = [
    // в наличии: оригинал и аналог вместе, срок поставки любой
    offer({ brand: 'TOYOTA', article: 's-orig', isOriginal: true, quantity: 1, deliveryDays: 0, retailPriceKopecks: 90000 }),
    offer({ brand: 'Febest', article: 's-analog', isOriginal: false, quantity: 4, deliveryDays: 0, retailPriceKopecks: 30000 }),
    // оригинал под заказ: количество 0
    offer({ brand: 'TOYOTA', article: 'o-0', isOriginal: true, quantity: 0, deliveryDays: 0, retailPriceKopecks: 100000 }),
    // аналог под заказ
    offer({ brand: 'MANN', article: 'a-0', isOriginal: false, quantity: 0, deliveryDays: 0, retailPriceKopecks: 50000 }),
    // в наличии, но срок 1–3 дня
    offer({ brand: 'KYB', article: 'a-1', isOriginal: false, quantity: 2, deliveryDays: 2, retailPriceKopecks: 70000 }),
    offer({ brand: 'GSP', article: 'a-2', isOriginal: false, quantity: 1, deliveryDays: 1, retailPriceKopecks: 40000 }),
  ]

  it('раскладывает по секциям: наличие → искомый артикул под заказ → аналоги', () => {
    const stock = offers.filter((item) => sectionKeyOf(item) === 'stock').map((item) => item.article)
    expect(stock.sort()).toEqual(['a-1', 'a-2', 's-analog', 's-orig'])
    expect(sectionKeyOf(offers[2]!)).toBe('unavailable')
    expect(sectionKeyOf(offers[3]!)).toBe('unavailable')
  })

  it('запрошенный артикул попадает в «Искомый артикул», даже если поставщик не пометил его оригиналом', () => {
    const analogExact = offer({ brand: 'KYB', article: '48510-09280', isOriginal: false, quantity: 0, deliveryDays: 2 })
    expect(isRequestedArticle(analogExact, '4851009280')).toBe(true)
    expect(isRequestedArticle(analogExact, 'OTHER')).toBe(false)
  })

  it('лимит применяется к общему списку в порядке секций; счётчики — только видимые строки', () => {
    const all = buildVisibleSections(offers, defaultSearchFilters(), 30)
    expect(all.matched).toBe(6)
    expect(all.shown).toBe(6)
    expect(all.sections.map((section) => [section.meta.key, section.items.map((item) => item.article)])).toEqual([
      ['stock', ['s-analog', 's-orig', 'a-2', 'a-1']],
      ['unavailable', ['a-0', 'o-0']],
    ])

    const firstTwo = buildVisibleSections(offers, defaultSearchFilters(), 2)
    expect(firstTwo.shown).toBe(2)
    expect(firstTwo.matched).toBe(6)
    expect(firstTwo.sections.map((section) => [section.meta.key, section.items.map((item) => item.article)])).toEqual([
      ['stock', ['s-analog', 's-orig']],
    ])

    const firstThree = buildVisibleSections(offers, defaultSearchFilters(), 3)
    expect(firstThree.sections.map((section) => [section.meta.key, section.items.map((item) => item.article)])).toEqual([
      ['stock', ['s-analog', 's-orig', 'a-2']],
    ])
    expect(firstThree.sections[0]?.total).toBe(4)

    const limited = buildVisibleSections(offers, defaultSearchFilters(), 0)
    expect(limited.shown).toBe(0)
    expect(limited.sections).toEqual([])
  })

  it('фильтры применяются до разбиения по секциям; пустые секции скрываются', () => {
    const onlyOriginal = buildVisibleSections(offers, withFilters({ kind: 'original' }), 30)
    expect(onlyOriginal.matched).toBe(2)
    expect(onlyOriginal.sections.map((section) => section.meta.key)).toEqual(['stock', 'unavailable'])
    const none = buildVisibleSections(offers, withFilters({ brands: ['Нет такого'] }), 30)
    expect(none.matched).toBe(0)
    expect(none.shown).toBe(0)
    expect(none.sections).toEqual([])
  })

  it('порядок внутри секции зависит от выбранной сортировки', () => {
    const sorted = buildVisibleSections(offers, withFilters({ sort: 'price-desc' }), 30)
    expect(sorted.sections.map(section => section.meta.key)).toEqual(['sorted'])
    expect(sorted.sections.flatMap(section => section.items.map(o => o.article))).toEqual([
      'o-0', 's-orig', 'a-1', 'a-0', 'a-2', 's-analog',
    ])
  })
})

describe('search-model: фасеты, сводки и форматирование', () => {
  const offers: CatalogOffer[] = [
    offer({ brand: 'TOYOTA', article: '1', retailPriceKopecks: 250000, deliveryDays: 0, quantity: 2 }),
    offer({ brand: 'TOYOTA', article: '2', retailPriceKopecks: 198400, deliveryDays: 3, quantity: 0 }),
    offer({ brand: 'KYB', article: '3', retailPriceKopecks: 117840, deliveryDays: 0, quantity: 1 }),
    offer({ brand: 'Febest', article: '4', retailPriceKopecks: 68900, deliveryDays: 0, quantity: 5 }),
    offer({ brand: 'KYB', article: '5', retailPriceKopecks: 131200, deliveryDays: 2, quantity: 2 }),
  ]

  it('brandFacets: бренды по алфавиту и минимальная цена каждого', () => {
    expect(brandFacets(offers)).toEqual([
      { brand: 'Febest', minPriceKopecks: 68900 },
      { brand: 'KYB', minPriceKopecks: 117840 },
      { brand: 'TOYOTA', minPriceKopecks: 250000 },
    ])
    expect(brandFacets([offer({ brand: 'NONE', quantity: 0 })])).toEqual([{brand: 'NONE', minPriceKopecks: null}])
    expect(brandFacets([])).toEqual([])
    expect(uniqueBrandCount(offers)).toBe(3)
  })

  it('priceRange и лучшие предложения считаются из реальных offers', () => {
    expect(priceRange(offers)).toEqual({ minKopecks: 68900, maxKopecks: 250000 })
    expect(priceRange([])).toBeNull()
    expect(bestPriceOffer(offers)?.article).toBe('4')
    expect(bestDeliveryOffer(offers)?.article).toBe('4')
    expect(bestPriceOffer([])).toBeNull()
    expect(bestDeliveryOffer([])).toBeNull()
    const tie = [offer({ article: 'x', retailPriceKopecks: 5000, deliveryDays: 2 }), offer({ article: 'y', retailPriceKopecks: 5000, deliveryDays: 0, quantity: 1 })]
    expect(bestPriceOffer(tie)?.article).toBe('y')
    expect(bestDeliveryOffer(tie)?.article).toBe('y')
  })

  it('formatRubles: рубли без копеек и с копейками', () => {
    const plain = (value: string): string => value.replace(/[\u00a0\u202f]/g, ' ')
    expect(plain(formatRubles(38000))).toBe('380 ₽')
    expect(plain(formatRubles(134400))).toBe('1 344 ₽')
    expect(plain(formatRubles(1178400))).toBe('11 784 ₽')
    expect(plain(formatRubles(123456))).toBe('1 234,56 ₽')
    expect(plain(formatRubles(0))).toBe('0 ₽')
  })

  it('pluralRu: русские формы', () => {
    expect(pluralRu(1, 'предложение', 'предложения', 'предложений')).toBe('предложение')
    expect(pluralRu(2, 'предложение', 'предложения', 'предложений')).toBe('предложения')
    expect(pluralRu(4, 'предложение', 'предложения', 'предложений')).toBe('предложения')
    expect(pluralRu(5, 'предложение', 'предложения', 'предложений')).toBe('предложений')
    expect(pluralRu(11, 'предложение', 'предложения', 'предложений')).toBe('предложений')
    expect(pluralRu(21, 'предложение', 'предложения', 'предложений')).toBe('предложение')
    expect(pluralRu(112, 'предложение', 'предложения', 'предложений')).toBe('предложений')
    expect(pluralRu(0, 'предложение', 'предложения', 'предложений')).toBe('предложений')
  })

  it('deliveryBadge: зелёный «На складе» только при остатке и отгрузке сегодня, иначе янтарный срок', () => {
    expect(deliveryBadge(offer({ quantity: 2, deliveryDays: 0 }))).toEqual({ tone: 'stock', label: 'Сегодня' })
    expect(deliveryBadge(offer({ quantity: 0, deliveryDays: 0 }))).toEqual({ tone: 'wait', label: 'Нет остатка' })
    expect(deliveryBadge(offer({ quantity: 2, deliveryDays: 0, isOriginal: true }))).toEqual({ tone: 'stock', label: 'Сегодня' })
    expect(deliveryBadge(offer({ quantity: 2, deliveryDays: 3 }))).toEqual({ tone: 'wait', label: '3 дн' })
  })

  it('deliveryTone: 4 цветовых диапазона рельса', () => {
    expect([0, 1, 2, 3, 5, 6, 30].map(deliveryTone)).toEqual([1, 2, 2, 3, 3, 4, 4])
  })

  it('formatUpdatedTime: ЧЧ:ММ из fetchedAt, битое значение → запасное время', () => {
    const fallback = new Date(2026, 11, 18, 9, 5, 0)
    expect(formatUpdatedTime(null, fallback)).toBe('09:05')
    expect(formatUpdatedTime('not-a-date', fallback)).toBe('09:05')
    const valid = new Date(2026, 11, 18, 16, 47, 0).toISOString()
    expect(formatUpdatedTime(valid, fallback)).toBe('16:47')
  })

  it('availabilityNote описывает наличие и срок', () => {
    expect(availabilityNote(offer({ quantity: 4, deliveryDays: 0 }))).toBe('У поставщика 4 шт · поставка сегодня')
    expect(availabilityNote(offer({ quantity: 0, deliveryDays: 0 }))).toBe('Нет остатка у поставщика')
    expect(availabilityNote(offer({ quantity: 2, deliveryDays: 3 }))).toBe('У поставщика 2 шт · поставка 3 дн')
    expect(availabilityNote(offer({ quantity: 0, deliveryDays: 5 }))).toBe('Нет остатка у поставщика')
  })
})

it('0 → 2 → 8 across original/analog and paging; zero-stock never wins a summary', () => {
  const list = [offer({ deliveryDays: 8, article: 'eight', retailPriceKopecks: 100 }),
    offer({ deliveryDays: 2, article: 'expensive', retailPriceKopecks: 300 }),
    offer({ deliveryDays: 0, article: 'out', retailPriceKopecks: 1, quantity: 0 }),
    offer({ deliveryDays: 2, article: 'cheap', retailPriceKopecks: 200, isOriginal: false }),
    offer({ deliveryDays: 0, article: 'today', retailPriceKopecks: 400 })]
  const ids = (limit: number) => buildVisibleSections(list, defaultSearchFilters(), limit).sections.flatMap(g => g.items.map(o => o.article))
  expect(ids(2)).toEqual(['today', 'cheap'])
  expect(ids(30)).toEqual(['today', 'cheap', 'expensive', 'eight', 'out'])
  expect(bestPriceOffer(list)?.article).toBe('eight')
  expect(bestDeliveryOffer(list)?.article).toBe('today')
  expect(bestPriceOffer([list[2]!])).toBeNull()
})
