/**
 * Фильтры и URL-состояние экрана «Проценка».
 *
 * Контракт: docs/contracts/catalog-contract.md (§UI `/procenka`, фильтры GET /quotes/:id).
 * Деньги — целые копейки; рубли из полей ввода разбираются через `parseRubToKopecks`
 * из `@autopartsdemo/core` (никакой float-арифметики).
 *
 * URL-параметры (одна ссылка = один поиск с фильтрами):
 * - `article`, `brand`, `exact` — форма поиска;
 * - `q` — id активного поиска;
 * - `brands` — бренды через запятую (мультивыбор);
 * - `minDays`, `maxDays` — срок поставки, дни;
 * - `stock` — «только в наличии»;
 * - `minPrice`, `maxPrice` — розничная цена, копейки;
 * - `kind` — `original` | `analog`;
 * - `sort` — `price_asc` | `price_desc` | `delivery_asc` | `delivery_desc` | `brand_asc`.
 */

import { formatRub, parseRubToKopecks } from '@autopartsdemo/core'

import type { QuoteStatus } from '../../lib/catalog-api'

/** Человеческие подписи статуса поиска (enum не показываем в интерфейсе). */
export const QUOTE_STATUS_LABELS: Record<QuoteStatus, string> = {
  completed: 'полный',
  partial: 'частичный',
  failed: 'нет источников',
}

export const QUOTE_STATUS_TONES: Record<QuoteStatus, 'success' | 'warning' | 'danger'> = {
  completed: 'success',
  partial: 'warning',
  failed: 'danger',
}

export function quoteStatusLabel(status: QuoteStatus): string {
  return QUOTE_STATUS_LABELS[status]
}

export const QUOTE_SORTS = ['price_asc', 'price_desc', 'delivery_asc', 'delivery_desc', 'brand_asc'] as const
export type QuoteSort = (typeof QUOTE_SORTS)[number]

export const DEFAULT_SORT: QuoteSort = 'delivery_asc'

export const SORT_OPTIONS: readonly { value: QuoteSort; label: string }[] = [
  { value: 'price_asc', label: 'Цена: по возрастанию' },
  { value: 'price_desc', label: 'Цена: по убыванию' },
  { value: 'delivery_asc', label: 'Срок: быстрее' },
  { value: 'delivery_desc', label: 'Срок: дольше' },
  { value: 'brand_asc', label: 'Бренд: А→Я' },
]

export const KIND_OPTIONS: readonly { value: OfferKind | 'all'; label: string }[] = [
  { value: 'all', label: 'Все' },
  { value: 'original', label: 'Оригинал' },
  { value: 'analog', label: 'Аналог' },
]

export type OfferKind = 'original' | 'analog'

/** Срок поставки: быстрые пресеты для фильтра «до N дней». */
export const DELIVERY_MAX_OPTIONS: readonly number[] = [3, 7, 14, 30]

/** Ограничения на sane-значения из URL (защита от мусора в ссылке). */
const MAX_DELIVERY_DAYS = 365
const MAX_PRICE_KOPECKS = 1_000_000_000_00

/** Применяемые к офферам фильтры. `sort` всегда определён. */
export interface QuoteFilters {
  brands: string[]
  minDeliveryDays?: number
  maxDeliveryDays?: number
  inStock: boolean
  minPriceKopecks?: number
  maxPriceKopecks?: number
  kind?: OfferKind
  sort: QuoteSort
}

export const EMPTY_FILTERS: QuoteFilters = {
  brands: [],
  inStock: false,
  sort: DEFAULT_SORT,
}

/** URL-состояние экрана: форма поиска + активный поиск + фильтры. */
export interface ProcenkaSearch {
  article?: string
  brand?: string
  exact?: boolean
  q?: string
  brands?: string
  minDays?: number
  maxDays?: number
  stock?: boolean
  minPrice?: number
  maxPrice?: number
  kind?: OfferKind
  sort?: QuoteSort
}

/** Значения формы поиска проценки (совпадают с SearchFormValues). */
export interface ProcenkaFormValues {
  article: string
  brand: string
  exactOnly: boolean
}

/**
 * URL → начальные значения формы. Бренд из внешней ссылки (например,
 * «Проверить в проценке» из ИИ-подбора: ?article=…&brand=…) не теряется.
 */
export function searchFormValuesFromSearch(search: ProcenkaSearch): ProcenkaFormValues {
  return {
    article: search.article ?? '',
    brand: search.brand ?? '',
    exactOnly: search.exact === true,
  }
}

/** Форма → search-параметры после успешного поиска (article, brand, exact, q). */
export function procenkaSearchFromForm(values: ProcenkaFormValues, quoteId?: string): ProcenkaSearch {
  const next: ProcenkaSearch = {}
  const article = values.article.trim()
  const brand = values.brand.trim()
  if (article) next.article = article
  if (brand) next.brand = brand
  if (values.exactOnly) next.exact = true
  if (quoteId) next.q = quoteId
  return next
}

// ── разбор значений из URL ──────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function asPositiveInt(value: unknown, max: number): number | undefined {
  const raw = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN
  if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0 || raw > max) {
    return undefined
  }
  return raw
}

function asTrue(value: unknown): boolean | undefined {
  return value === true || value === 'true' || value === '1' ? true : undefined
}

function asKind(value: unknown): OfferKind | undefined {
  return value === 'original' || value === 'analog' ? value : undefined
}

function asSort(value: unknown): QuoteSort | undefined {
  return typeof value === 'string' && (QUOTE_SORTS as readonly string[]).includes(value) ? (value as QuoteSort) : undefined
}

/** Бренды из URL: строка через запятую или массив (если ссылку собрали программно). */
export function parseBrandList(value: unknown): string[] {
  const rawValues = Array.isArray(value) ? value : [value]
  const result: string[] = []

  for (const raw of rawValues) {
    if (typeof raw !== 'string') {
      continue
    }
    for (const part of raw.split(',')) {
      const brand = part.trim()
      if (brand.length > 0 && !result.includes(brand)) {
        result.push(brand)
      }
    }
  }

  return result
}

/**
 * Нормализует search-параметры маршрута. Неизвестные и некорректные значения
 * отбрасываются (битая ссылка не должна ронять экран); `false`/пустые не хранятся.
 */
export function parseProcenkaSearch(raw: Record<string, unknown>): ProcenkaSearch {
  const source = asRecord(raw) ?? {}
  const result: ProcenkaSearch = {}

  const article = asTrimmedString(source['article'])
  if (article) result.article = article

  const brand = asTrimmedString(source['brand'])
  if (brand) result.brand = brand

  if (asTrue(source['exact'])) result.exact = true

  const q = asTrimmedString(source['q'])
  if (q) result.q = q

  const brands = parseBrandList(source['brands'])
  if (brands.length > 0) result.brands = brands.join(',')

  const minDays = asPositiveInt(source['minDays'], MAX_DELIVERY_DAYS)
  const maxDays = asPositiveInt(source['maxDays'], MAX_DELIVERY_DAYS)
  if (minDays !== undefined && maxDays !== undefined && minDays > maxDays) {
    // Противоречивый диапазон в ссылке — игнорируем обе границы.
  } else {
    if (minDays !== undefined) result.minDays = minDays
    if (maxDays !== undefined) result.maxDays = maxDays
  }

  if (asTrue(source['stock'])) result.stock = true

  const minPrice = asPositiveInt(source['minPrice'], MAX_PRICE_KOPECKS)
  const maxPrice = asPositiveInt(source['maxPrice'], MAX_PRICE_KOPECKS)
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    // Противоречивый ценовой диапазон — игнорируем обе границы.
  } else {
    if (minPrice !== undefined) result.minPrice = minPrice
    if (maxPrice !== undefined) result.maxPrice = maxPrice
  }

  const kind = asKind(source['kind'])
  if (kind) result.kind = kind

  const sort = asSort(source['sort'])
  if (sort) result.sort = sort

  return result
}

// ── фильтры ↔ URL ↔ API ─────────────────────────────────────────────────────

export function filtersFromSearch(search: ProcenkaSearch): QuoteFilters {
  const brands = parseBrandList(search.brands)
  const filters: QuoteFilters = {
    brands,
    inStock: search.stock === true,
    sort: search.sort ?? DEFAULT_SORT,
  }

  if (search.minDays !== undefined) filters.minDeliveryDays = search.minDays
  if (search.maxDays !== undefined) filters.maxDeliveryDays = search.maxDays
  if (search.minPrice !== undefined) filters.minPriceKopecks = search.minPrice
  if (search.maxPrice !== undefined) filters.maxPriceKopecks = search.maxPrice
  if (search.kind) filters.kind = search.kind

  return filters
}

/** Переносит фильтры в search-параметры, сохраняя форму поиска и активный поиск. */
export function searchWithFilters(search: ProcenkaSearch, filters: QuoteFilters): ProcenkaSearch {
  const next: ProcenkaSearch = {}

  if (search.article) next.article = search.article
  if (search.brand) next.brand = search.brand
  if (search.exact) next.exact = true
  if (search.q) next.q = search.q

  if (filters.brands.length > 0) next.brands = filters.brands.join(',')
  if (filters.minDeliveryDays !== undefined) next.minDays = filters.minDeliveryDays
  if (filters.maxDeliveryDays !== undefined) next.maxDays = filters.maxDeliveryDays
  if (filters.inStock) next.stock = true
  if (filters.minPriceKopecks !== undefined) next.minPrice = filters.minPriceKopecks
  if (filters.maxPriceKopecks !== undefined) next.maxPrice = filters.maxPriceKopecks
  if (filters.kind) next.kind = filters.kind
  if (filters.sort !== DEFAULT_SORT) next.sort = filters.sort

  return next
}

/**
 * Query-строка для GET /catalog/quotes/:id (без ведущего `?`).
 * `sort` передаётся всегда, бренды — повторяющимся параметром `brand`
 * (канонический формат API; контракт подтверждён backend).
 * Бренды сортируются, чтобы одинаковый набор фильтров давал одинаковый ключ кэша.
 */
export function toApiQuery(filters: QuoteFilters): string {
  const params = new URLSearchParams()

  for (const brand of [...filters.brands].sort((left, right) => left.localeCompare(right, 'ru'))) {
    params.append('brand', brand)
  }
  if (filters.minDeliveryDays !== undefined) params.set('minDeliveryDays', String(filters.minDeliveryDays))
  if (filters.maxDeliveryDays !== undefined) params.set('maxDeliveryDays', String(filters.maxDeliveryDays))
  if (filters.inStock) params.set('inStock', 'true')
  if (filters.minPriceKopecks !== undefined) params.set('minPrice', String(filters.minPriceKopecks))
  if (filters.maxPriceKopecks !== undefined) params.set('maxPrice', String(filters.maxPriceKopecks))
  if (filters.kind) params.set('kind', filters.kind)
  params.set('sort', filters.sort)

  return params.toString()
}

/** Стабильный ключ кэша запросов для набора фильтров. */
export function filtersKey(filters: QuoteFilters): string {
  return toApiQuery(filters)
}

export function hasActiveFilters(filters: QuoteFilters): boolean {
  return activeFilterCount(filters) > 0
}

/** Сколько групп фильтров активно (для бейджа «Фильтры: N»). */
export function activeFilterCount(filters: QuoteFilters): number {
  let count = 0
  if (filters.brands.length > 0) count += 1
  if (filters.minDeliveryDays !== undefined || filters.maxDeliveryDays !== undefined) count += 1
  if (filters.inStock) count += 1
  if (filters.minPriceKopecks !== undefined || filters.maxPriceKopecks !== undefined) count += 1
  if (filters.kind) count += 1
  if (filters.sort !== DEFAULT_SORT) count += 1
  return count
}

// ── рубли в полях ввода цены ────────────────────────────────────────────────

/**
 * Разбирает ввод пользователя в копейки.
 * `undefined` — пусто (фильтр не задан), `null` — некорректное или отрицательное значение.
 */
export function parsePriceInput(input: string): number | undefined | null {
  const trimmed = input.trim()
  if (trimmed.length === 0) {
    return undefined
  }
  try {
    const kopecks = parseRubToKopecks(trimmed)
    return kopecks >= 0 && Number.isSafeInteger(kopecks) ? kopecks : null
  } catch {
    return null
  }
}

/** Показывает копейки в поле ввода без символа валюты: 123456 → «1 234,56». */
export function formatPriceInput(kopecks: number | undefined): string {
  if (kopecks === undefined) {
    return ''
  }
  try {
    return formatRub(kopecks).replace(/\s*₽\s*$/u, '')
  } catch {
    return ''
  }
}

export function formatPriceRange(min: number | undefined, max: number | undefined): string | null {
  if (min === undefined && max === undefined) {
    return null
  }
  try {
    if (min !== undefined && max !== undefined) return `${formatRub(min)} – ${formatRub(max)}`
    if (min !== undefined) return `от ${formatRub(min)}`
    return `до ${formatRub(max as number)}`
  } catch {
    return null
  }
}

export function deliverySummary(filters: QuoteFilters): string | null {
  if (filters.minDeliveryDays !== undefined && filters.maxDeliveryDays !== undefined) {
    return `${filters.minDeliveryDays}–${filters.maxDeliveryDays} дн.`
  }
  if (filters.maxDeliveryDays !== undefined) return `до ${filters.maxDeliveryDays} дн.`
  if (filters.minDeliveryDays !== undefined) return `от ${filters.minDeliveryDays} дн.`
  return null
}
