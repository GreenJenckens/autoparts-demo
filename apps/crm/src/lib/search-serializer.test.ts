import { describe, expect, it } from 'vitest'

import { parseProcenkaSearch } from '../features/catalog/filters'
import { parseSearchParams, stringifySearchParams } from './search-serializer'

describe('stringifySearchParams', () => {
  it('числовой артикул не превращается в JSON-строку с кавычками (регресс QA)', () => {
    expect(stringifySearchParams({ article: '77777' })).toBe('?article=77777')
    expect(stringifySearchParams({ article: '04465-33450' })).toBe('?article=04465-33450')
  })

  it('пишет примитивы без JSON и пропускает пустые значения', () => {
    expect(
      stringifySearchParams({ article: '123', exact: true, stock: undefined, q: 'quote-1', minPrice: 100000 }),
    ).toBe('?article=123&exact=true&q=quote-1&minPrice=100000')
    expect(stringifySearchParams({})).toBe('')
    expect(stringifySearchParams({ exact: false, brand: '' })).toBe('')
  })

  it('сложные значения кодирует через JSON', () => {
    const encoded = stringifySearchParams({ brands: ['BOSCH', 'MANN'] })
    expect(encoded.startsWith('?brands=')).toBe(true)
    expect(parseSearchParams(encoded)).toEqual({ brands: ['BOSCH', 'MANN'] })
  })
})

describe('parseSearchParams', () => {
  it('обычные значения остаются строками (типы приводит validateSearch)', () => {
    expect(parseSearchParams('?article=77777&exact=true&sort=price_desc')).toEqual({
      article: '77777',
      exact: 'true',
      sort: 'price_desc',
    })
  })

  it('round-trip: URL → результаты → URL для фильтров проценки', () => {
    const query = stringifySearchParams({
      article: '77777',
      brand: 'BOSCH',
      exact: true,
      q: '9a0f0a1e-3b4c-4b5d-8e9f-000000000001',
      brands: 'BOSCH,MANN-FILTER',
      minDays: 2,
      maxDays: 7,
      stock: true,
      minPrice: 100000,
      maxPrice: 500000,
      kind: 'analog',
      sort: 'delivery_asc',
    })
    const parsed = parseProcenkaSearch(parseSearchParams(query))
    expect(parsed).toEqual({
      article: '77777',
      brand: 'BOSCH',
      exact: true,
      q: '9a0f0a1e-3b4c-4b5d-8e9f-000000000001',
      brands: 'BOSCH,MANN-FILTER',
      minDays: 2,
      maxDays: 7,
      stock: true,
      minPrice: 100000,
      maxPrice: 500000,
      kind: 'analog',
      sort: 'delivery_asc',
    })
  })
})
