import { describe, expect, it } from 'vitest'

import {
  DEFAULT_SORT,
  EMPTY_FILTERS,
  activeFilterCount,
  deliverySummary,
  filtersFromSearch,
  formatPriceInput,
  formatPriceRange,
  hasActiveFilters,
  parseBrandList,
  parsePriceInput,
  parseProcenkaSearch,
  procenkaSearchFromForm,
  quoteStatusLabel,
  searchFormValuesFromSearch,
  searchWithFilters,
  toApiQuery,
  type ProcenkaSearch,
  type QuoteFilters,
} from './filters'

describe('parseProcenkaSearch: разбор URL', () => {
  it('разбирает все параметры экрана', () => {
    const search = parseProcenkaSearch({
      article: '  04465-33450 ',
      brand: ' BOSCH ',
      exact: true,
      q: 'quote-1',
      brands: 'BOSCH, MANN-FILTER,BOSCH',
      minDays: '1',
      maxDays: 7,
      stock: 'true',
      minPrice: '100000',
      maxPrice: 200000,
      kind: 'original',
      sort: 'price_desc',
    })

    expect(search).toEqual({
      article: '04465-33450',
      brand: 'BOSCH',
      exact: true,
      q: 'quote-1',
      brands: 'BOSCH,MANN-FILTER',
      minDays: 1,
      maxDays: 7,
      stock: true,
      minPrice: 100000,
      maxPrice: 200000,
      kind: 'original',
      sort: 'price_desc',
    })
  })

  it('отбрасывает мусор из ссылки, не роняя экран', () => {
    const search = parseProcenkaSearch({
      article: '   ',
      brand: '',
      exact: 'yes',
      q: '',
      brands: ',,,',
      minDays: '-2',
      maxDays: 'abc',
      stock: 'false',
      minPrice: 'NaN',
      maxPrice: 1.5,
      kind: 'аналог',
      sort: 'cheapest',
    })
    expect(search).toEqual({})
  })

  it('ограничивает sane-диапазоны', () => {
    const search = parseProcenkaSearch({ minDays: 999, maxDays: 30, minPrice: 10_000_000_000_00 })
    // 999 дней > 365 — параметр отброшен, цена > лимита — тоже.
    expect(search.minDays).toBeUndefined()
    expect(search.maxDays).toBe(30)
    expect(search.minPrice).toBeUndefined()
  })

  it('противоречивый диапазон срока/цены не применяется', () => {
    const search = parseProcenkaSearch({ minDays: 10, maxDays: 3, minPrice: 5000, maxPrice: 1000 })
    expect(search.minDays).toBeUndefined()
    expect(search.maxDays).toBeUndefined()
    expect(search.minPrice).toBeUndefined()
    expect(search.maxPrice).toBeUndefined()
  })

  it('принимает массивы брендов (программно собранные ссылки) и числа', () => {
    const search = parseProcenkaSearch({ brands: ['BOSCH', 'MANN-FILTER'], article: 12345 })
    expect(search.brands).toBe('BOSCH,MANN-FILTER')
    expect(search.article).toBe('12345')
  })
})

describe('подписи статуса поиска', () => {
  it('enum не показывается пользователю по-английски', () => {
    expect(quoteStatusLabel('completed')).toBe('полный')
    expect(quoteStatusLabel('partial')).toBe('частичный')
    expect(quoteStatusLabel('failed')).toBe('нет источников')
  })
})

describe('форма проценки ↔ URL: ссылка из ИИ-подбора сохраняет бренд и артикул', () => {
  it('переносит article и brand из /procenka?article=…&brand=… в начальные значения формы', () => {
    const search = parseProcenkaSearch({ article: ' 04465-33450 ', brand: ' BOSCH ', exact: true })
    expect(searchFormValuesFromSearch(search)).toEqual({
      article: '04465-33450',
      brand: 'BOSCH',
      exactOnly: true,
    })
  })

  it('после поиска возвращает article, brand, exact и q в URL, не теряя бренд', () => {
    const values = searchFormValuesFromSearch({ article: ' F-1 ', brand: ' BOSCH ', exact: true })
    expect(procenkaSearchFromForm(values, 'quote-42')).toEqual({
      article: 'F-1',
      brand: 'BOSCH',
      exact: true,
      q: 'quote-42',
    })
    expect(procenkaSearchFromForm({ article: ' ', brand: '', exactOnly: false })).toEqual({})
  })
})

describe('parseBrandList', () => {
  it('дедуплицирует и очищает значения', () => {
    expect(parseBrandList(' BOSCH , bosch,BOSCH , ,MANN')).toEqual(['BOSCH', 'bosch', 'MANN'])
    expect(parseBrandList(['A,B', 'C'])).toEqual(['A', 'B', 'C'])
    expect(parseBrandList(undefined)).toEqual([])
    expect(parseBrandList(42)).toEqual([])
  })
})

describe('фильтры ↔ URL', () => {
  const search: ProcenkaSearch = { article: '123', brand: 'BOSCH', exact: true, q: 'q-1' }

  it('по умолчанию: без брендов и наличия, сортировка по сроку', () => {
    expect(filtersFromSearch({})).toEqual({ brands: [], inStock: false, sort: DEFAULT_SORT })
  })

  it('переносит фильтры в URL и сохраняет форму поиска', () => {
    const filters: QuoteFilters = {
      brands: ['BOSCH', 'MANN-FILTER'],
      minDeliveryDays: 2,
      maxDeliveryDays: 7,
      inStock: true,
      minPriceKopecks: 100000,
      maxPriceKopecks: 500000,
      kind: 'original',
      sort: 'price_asc',
    }

    const next = searchWithFilters(search, filters)
    expect(next).toEqual({
      article: '123',
      brand: 'BOSCH',
      exact: true,
      q: 'q-1',
      brands: 'BOSCH,MANN-FILTER',
      minDays: 2,
      maxDays: 7,
      stock: true,
      minPrice: 100000,
      maxPrice: 500000,
      kind: 'original',
      sort: 'price_asc',
    })
  })

  it('не пишет в URL значения по умолчанию (чистая ссылка)', () => {
    const next = searchWithFilters(search, EMPTY_FILTERS)
    expect(next).toEqual({ article: '123', brand: 'BOSCH', exact: true, q: 'q-1' })
  })

  it('round-trip: URL → фильтры → URL', () => {
    const filters: QuoteFilters = {
      brands: ['MANN-FILTER', 'BOSCH'],
      maxDeliveryDays: 14,
      inStock: false,
      minPriceKopecks: 50000,
      sort: 'brand_asc',
    }
    const url = searchWithFilters(search, filters)
    expect(filtersFromSearch(url)).toEqual({ ...filters, inStock: false })
  })
})

describe('toApiQuery: контракт GET /quotes/:id', () => {
  it('пустые фильтры → только sort', () => {
    expect(toApiQuery(EMPTY_FILTERS)).toBe('sort=delivery_asc')
  })

  it('бренды передаются повторяющимся параметром brand (канонический формат)', () => {
    const query = toApiQuery({ ...EMPTY_FILTERS, brands: ['MANN-FILTER', 'BOSCH'] })
    const params = new URLSearchParams(query)
    expect(params.getAll('brand')).toEqual(['BOSCH', 'MANN-FILTER'])
    expect(query).toBe('brand=BOSCH&brand=MANN-FILTER&sort=delivery_asc')
  })

  it('собирает все фильтры с именами из контракта', () => {
    const query = toApiQuery({
      brands: ['BOSCH'],
      minDeliveryDays: 1,
      maxDeliveryDays: 7,
      inStock: true,
      minPriceKopecks: 10000,
      maxPriceKopecks: 20000,
      kind: 'analog',
      sort: 'delivery_desc',
    })
    const params = new URLSearchParams(query)
    expect(params.get('brand')).toBe('BOSCH')
    expect(params.get('minDeliveryDays')).toBe('1')
    expect(params.get('maxDeliveryDays')).toBe('7')
    expect(params.get('inStock')).toBe('true')
    expect(params.get('minPrice')).toBe('10000')
    expect(params.get('maxPrice')).toBe('20000')
    expect(params.get('kind')).toBe('analog')
    expect(params.get('sort')).toBe('delivery_desc')
  })

  it('порядок брендов не меняет ключ кэша', () => {
    const first = toApiQuery({ ...EMPTY_FILTERS, brands: ['MANN-FILTER', 'BOSCH'] })
    const second = toApiQuery({ ...EMPTY_FILTERS, brands: ['BOSCH', 'MANN-FILTER'] })
    expect(first).toBe(second)
  })
})

describe('счётчики и подписи фильтров', () => {
  it('считает активные группы фильтров', () => {
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0)
    expect(hasActiveFilters(EMPTY_FILTERS)).toBe(false)

    const filters: QuoteFilters = {
      brands: ['BOSCH'],
      maxDeliveryDays: 7,
      inStock: true,
      minPriceKopecks: 1000,
      kind: 'original',
      sort: 'price_desc',
    }
    expect(activeFilterCount(filters)).toBe(6)
    expect(hasActiveFilters(filters)).toBe(true)
  })

  it('срок и цена описываются по-человечески', () => {
    expect(deliverySummary({ ...EMPTY_FILTERS, maxDeliveryDays: 7 })).toBe('до 7 дн.')
    expect(deliverySummary({ ...EMPTY_FILTERS, minDeliveryDays: 2 })).toBe('от 2 дн.')
    expect(deliverySummary({ ...EMPTY_FILTERS, minDeliveryDays: 2, maxDeliveryDays: 7 })).toBe('2–7 дн.')
    expect(deliverySummary(EMPTY_FILTERS)).toBeNull()

    expect(formatPriceRange(undefined, undefined)).toBeNull()
    expect(formatPriceRange(100000, undefined)).toContain('от')
    expect(formatPriceRange(undefined, 500000)).toContain('до')
    expect(formatPriceRange(100000, 500000)).toContain('–')
  })
})

describe('рубли в полях цены (без float)', () => {
  it('разбирает рубли в копейки', () => {
    expect(parsePriceInput('')).toBeUndefined()
    expect(parsePriceInput('   ')).toBeUndefined()
    expect(parsePriceInput('0')).toBe(0)
    expect(parsePriceInput('1500')).toBe(150000)
    expect(parsePriceInput('1 500,50')).toBe(150050)
    expect(parsePriceInput('12,3 ₽')).toBe(1230)
  })

  it('отвергает нечисло, >2 знаков после запятой и отрицательные', () => {
    expect(parsePriceInput('abc')).toBeNull()
    expect(parsePriceInput('12.345')).toBeNull()
    expect(parsePriceInput('-100')).toBeNull()
    expect(parsePriceInput('1,234')).toBeNull()
  })

  it('форматирует копейки обратно в поле ввода без символа валюты', () => {
    expect(formatPriceInput(undefined)).toBe('')
    expect(formatPriceInput(123456)).toBe('1 234,56')
    expect(formatPriceInput(0)).toBe('0,00')
  })
})
