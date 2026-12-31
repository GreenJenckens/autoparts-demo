/**
 * Модель публичного поиска запчастей: фильтры, сортировка, секции выдачи,
 * фасеты и форматирование. Чистые функции без DOM — используются страницей
 * поиска и покрываются юнит-тестами.
 */
import type { CatalogOffer } from './site-api'

/** Сколько предложений показываем сразу и добавляем кнопкой «Показать ещё». */
export const SEARCH_PAGE_SIZE = 30

export type DeadlineFilter = 'any' | 'stock' | 'today' | 'd1' | 'd2' | 'd3'
export type KindFilter = 'all' | 'original' | 'analog'
export type SortKey = 'deadline-asc' | 'price-asc' | 'price-desc' | 'brand-asc'

export interface SearchFilters {
  /** Выбранные бренды; пустой список — все бренды. */
  brands: string[]
  deadline: DeadlineFilter
  /** Границы цены в рублях (целые), null — без ограничения. */
  priceMin: number | null
  priceMax: number | null
  /** Минимальное количество на складе, шт; null — без ограничения. */
  availability: number | null
  kind: KindFilter
  sort: SortKey
}

export function defaultSearchFilters(): SearchFilters {
  return {
    brands: [],
    deadline: 'any',
    priceMin: null,
    priceMax: null,
    availability: null,
    kind: 'all',
    sort: 'deadline-asc',
  }
}

export const DEADLINE_OPTIONS: ReadonlyArray<{ value: DeadlineFilter; label: string }> = [
  { value: 'any', label: 'Любой срок' },
  { value: 'stock', label: 'Есть у поставщика' },
  { value: 'today', label: 'Сегодня' },
  { value: 'd1', label: 'до 1 дн' },
  { value: 'd2', label: 'до 2 дн' },
  { value: 'd3', label: 'до 3 дн' },
]

export const KIND_OPTIONS: ReadonlyArray<{ value: KindFilter; label: string }> = [
  { value: 'all', label: 'Все' },
  { value: 'original', label: 'Оригинал' },
  { value: 'analog', label: 'Аналоги' },
]

export const SORT_OPTIONS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: 'deadline-asc', label: 'срок ↑' },
  { value: 'price-asc', label: 'цена ↑' },
  { value: 'price-desc', label: 'цена ↓' },
  { value: 'brand-asc', label: 'бренд' },
]

/**
 * Ключ бренда для группировки и сравнения: поставщики отдают «Febest», «febest»
 * и «FEBEST» как разные строки, а это один бренд.
 */
export function normalizeBrand(brand: string): string {
  return brand.normalize('NFC').replace(/\s+/gu, ' ').trim().toUpperCase()
}

/** Ключ артикула: регистр, пробелы и дефисы не должны мешать сопоставлению. */
export function normalizeArticle(article: string): string {
  return article.normalize('NFC').replace(/[\s\-–—_/.]/gu, '').trim().toUpperCase()
}

/**
 * Название из прайса поставщика приходит с разделителями «|» и хвостами.
 * Приводим к читаемому виду, не теряя содержательных частей.
 */
export function cleanOfferName(name: string): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/\s*\|\s*/gu, ' · ')
    .replace(/\s*·\s*(?:·\s*)+/gu, ' · ')
    .replace(/^[\s·|]+/u, '')
    .replace(/[\s·|]+$/u, '')
    .replace(/\s+/gu, ' ')
    .trim()
  return cleaned.length > 160 ? `${cleaned.slice(0, 157).trimEnd()}…` : cleaned
}

const DEADLINE_VALUES: ReadonlySet<string> = new Set(DEADLINE_OPTIONS.map((option) => option.value))
const KIND_VALUES: ReadonlySet<string> = new Set(KIND_OPTIONS.map((option) => option.value))
const SORT_VALUES: ReadonlySet<string> = new Set(SORT_OPTIONS.map((option) => option.value))

// ── hash-состояние фильтров ────────────────────────────────────────────────

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function parseRubAmount(raw: string | undefined): number | null {
  if (raw === undefined || raw === '') return null
  if (!/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

/**
 * Читает фильтры из hash вида
 * `#brands=TOYOTA;KYB,deadline=stock,price=500-2000,availability=2,kind=original,sort=price-asc`.
 * Некорректные ключи и значения молча игнорируются; бренды в значении `brands` закодированы
 * по одному через encodeURIComponent и разделены `;`.
 */
export function parseSearchHash(rawHash: string): SearchFilters {
  const filters = defaultSearchFilters()
  let raw = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash
  raw = raw.trim()
  if (raw.length === 0) return filters

  for (const part of raw.split(',')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq)
    const value = part.slice(eq + 1)
    switch (key) {
      case 'brands': {
        const brands: string[] = []
        for (const encoded of value.split(';')) {
          const brand = safeDecode(encoded).trim()
          if (brand.length > 0 && !brands.includes(brand)) brands.push(brand)
        }
        filters.brands = brands
        break
      }
      case 'deadline':
        if (DEADLINE_VALUES.has(value)) filters.deadline = value as DeadlineFilter
        break
      case 'price': {
        const match = /^(\d*)-(\d*)$/.exec(value)
        if (!match) break
        const min = parseRubAmount(match[1])
        const max = parseRubAmount(match[2])
        if (min !== null || max !== null) {
          filters.priceMin = min
          filters.priceMax = max
        }
        break
      }
      case 'availability': {
        if (/^\d+$/.test(value)) {
          const min = Number(value)
          if (Number.isSafeInteger(min) && min > 0) filters.availability = min
        }
        break
      }
      case 'kind':
        if (KIND_VALUES.has(value)) filters.kind = value as KindFilter
        break
      case 'sort':
        if (SORT_VALUES.has(value)) filters.sort = value as SortKey
        break
      default:
        break
    }
  }
  return filters
}

/** Сериализует фильтры в hash (с ведущим `#`; пустая строка, если активных условий и сортировки нет). */
export function searchFiltersToHash(filters: SearchFilters): string {
  const parts: string[] = []
  if (filters.brands.length > 0) {
    parts.push(`brands=${filters.brands.map((brand) => encodeURIComponent(brand)).join(';')}`)
  }
  if (filters.deadline !== 'any') parts.push(`deadline=${filters.deadline}`)
  if (filters.priceMin !== null || filters.priceMax !== null) {
    parts.push(`price=${filters.priceMin ?? ''}-${filters.priceMax ?? ''}`)
  }
  if (filters.availability !== null && filters.availability > 0) {
    parts.push(`availability=${filters.availability}`)
  }
  if (filters.kind !== 'all') parts.push(`kind=${filters.kind}`)
  if (filters.sort !== 'deadline-asc') parts.push(`sort=${filters.sort}`)
  return parts.length > 0 ? `#${parts.join(',')}` : ''
}

/** Число активных групп фильтров (бренд, срок, цена, наличие, тип) — для badge на мобильной кнопке. */
export function activeFilterCount(filters: SearchFilters): number {
  return (
    (filters.brands.length > 0 ? 1 : 0) +
    (filters.deadline !== 'any' ? 1 : 0) +
    (filters.priceMin !== null || filters.priceMax !== null ? 1 : 0) +
    (filters.availability !== null && filters.availability > 0 ? 1 : 0) +
    (filters.kind !== 'all' ? 1 : 0)
  )
}

export function hasActiveFilters(filters: SearchFilters): boolean {
  return activeFilterCount(filters) > 0
}

// ── фильтрация и сортировка ────────────────────────────────────────────────

/** Предложение есть на складе поставщика: количество больше нуля (срок при этом любой). */
export function isInStockOffer(offer: CatalogOffer): boolean {
  return offer.quantity > 0
}

export function matchesFilters(offer: CatalogOffer, filters: SearchFilters): boolean {
  if (filters.brands.length > 0) {
    const key = normalizeBrand(offer.brand)
    if (!filters.brands.some((brand) => normalizeBrand(brand) === key)) return false
  }
  if (filters.deadline !== 'any' && !isInStockOffer(offer)) return false
  switch (filters.deadline) {
    case 'stock':
      if (!isInStockOffer(offer)) return false
      break
    case 'today':
      if (offer.deliveryDays !== 0) return false
      break
    case 'd1':
      if (offer.deliveryDays > 1) return false
      break
    case 'd2':
      if (offer.deliveryDays > 2) return false
      break
    case 'd3':
      if (offer.deliveryDays > 3) return false
      break
    default:
      break
  }
  if (filters.priceMin !== null && offer.retailPriceKopecks < filters.priceMin * 100) return false
  if (filters.priceMax !== null && offer.retailPriceKopecks > filters.priceMax * 100) return false
  if (filters.availability !== null && filters.availability > 0 && offer.quantity < filters.availability) {
    return false
  }
  if (filters.kind === 'original' && !offer.isOriginal) return false
  if (filters.kind === 'analog' && offer.isOriginal) return false
  return true
}

export function filterOffers(offers: readonly CatalogOffer[], filters: SearchFilters): CatalogOffer[] {
  return offers.filter((offer) => matchesFilters(offer, filters))
}

function compareBrand(a: CatalogOffer, b: CatalogOffer): number {
  return a.brand.localeCompare(b.brand, 'ru') || a.retailPriceKopecks - b.retailPriceKopecks
}

export function sortOffers(offers: readonly CatalogOffer[], sort: SortKey): CatalogOffer[] {
  const copy = [...offers]
  switch (sort) {
    case 'price-asc':
      copy.sort(
        (a, b) =>
          a.retailPriceKopecks - b.retailPriceKopecks ||
          a.deliveryDays - b.deliveryDays ||
          compareBrand(a, b) ||
          a.article.localeCompare(b.article, 'ru'),
      )
      break
    case 'price-desc':
      copy.sort(
        (a, b) =>
          b.retailPriceKopecks - a.retailPriceKopecks ||
          a.deliveryDays - b.deliveryDays ||
          compareBrand(a, b) ||
          a.article.localeCompare(b.article, 'ru'),
      )
      break
    case 'brand-asc':
      copy.sort((a, b) => compareBrand(a, b) || a.article.localeCompare(b.article, 'ru'))
      break
    case 'deadline-asc':
    default:
      copy.sort(
        (a, b) =>
          Number(isInStockOffer(b)) - Number(isInStockOffer(a)) ||
          a.deliveryDays - b.deliveryDays ||
          a.retailPriceKopecks - b.retailPriceKopecks ||
          compareBrand(a, b) ||
          a.article.localeCompare(b.article, 'ru'),
      )
      break
  }
  return copy
}

// ── секции выдачи ──────────────────────────────────────────────────────────

export type SectionKey = 'stock' | 'unavailable' | 'sorted'

export interface SearchSectionMeta {
  key: SectionKey
  title: string
  tag: string
}

const SECTION_META: Record<SectionKey, SearchSectionMeta> = {
  stock: { key: 'stock', title: 'Доступно у поставщиков', tag: 'по сроку поставки' },
  unavailable: { key: 'unavailable', title: 'Нет в наличии', tag: 'заказ недоступен' },
  sorted: { key: 'sorted', title: 'Предложения', tag: 'ваша сортировка' },
}

export function sectionKeyOf(offer: CatalogOffer): SectionKey {
  return isInStockOffer(offer) ? 'stock' : 'unavailable'
}

export function isRequestedArticle(offer: CatalogOffer, query: string): boolean {
  return offer.isOriginal || normalizeArticle(offer.article) === normalizeArticle(query)
}

export interface VisibleSection {
  meta: SearchSectionMeta
  /** Предложения секции, попавшие в текущий лимит показа (в выбранной сортировке). */
  items: CatalogOffer[]
  /** Всего подходящих предложений в секции (без учёта лимита). */
  total: number
}

export interface VisibleSectionsResult {
  sections: VisibleSection[]
  matched: number
  shown: number
}

// Sort the entire filtered list before paging. Captions must never reorder rows.
export function buildVisibleSections(
  offers: readonly CatalogOffer[], filters: SearchFilters, limit: number,
): VisibleSectionsResult {
  const sorted = sortOffers(filterOffers(offers, filters), filters.sort)
  const visible = sorted.slice(0, Math.max(0, Math.trunc(limit)))
  const keyOf = (item: CatalogOffer) => filters.sort === 'deadline-asc' ? sectionKeyOf(item) : 'sorted'
  const totals = new Map<SectionKey, number>()
  for (const item of sorted) totals.set(keyOf(item), (totals.get(keyOf(item)) ?? 0) + 1)
  const sections: VisibleSection[] = []
  for (const item of visible) {
    const key = keyOf(item)
    const previous = sections[sections.length - 1]
    if (previous?.meta.key === key) previous.items.push(item)
    else sections.push({ meta: SECTION_META[key], items: [item], total: totals.get(key)! })
  }
  return { sections, matched: sorted.length, shown: visible.length }
}

// ── фасеты и сводки ────────────────────────────────────────────────────────

export interface BrandFacet {
  brand: string
  /** Минимальная цена доступного предложения; null, если остатка нет. */
  minPriceKopecks: number | null
}

export function brandFacets(offers: readonly CatalogOffer[]): BrandFacet[] {
  // Один бренд в разных регистрах — один фасет; показываем самое частое написание.
  const minByBrand = new Map<string, number>()
  const spellingCounts = new Map<string, Map<string, number>>()
  for (const offer of offers) {
    const key = normalizeBrand(offer.brand)
    if (key.length === 0) continue
    const current = minByBrand.get(key)
    if (isInStockOffer(offer) && (current === undefined || offer.retailPriceKopecks < current)) {
      minByBrand.set(key, offer.retailPriceKopecks)
    }
    const spellings = spellingCounts.get(key) ?? new Map<string, number>()
    const spelling = offer.brand.trim()
    spellings.set(spelling, (spellings.get(spelling) ?? 0) + 1)
    spellingCounts.set(key, spellings)
  }
  return [...spellingCounts.entries()]
    .map(([key, spellings]) => {
      const minPriceKopecks = minByBrand.get(key) ?? null
      let brand = key
      let best = -1
      for (const [spelling, count] of spellings ?? []) {
        if (count > best) {
          best = count
          brand = spelling
        }
      }
      return { brand, minPriceKopecks }
    })
    .sort((a, b) => a.brand.localeCompare(b.brand, 'ru'))
}

export function priceRange(offers: readonly CatalogOffer[]): { minKopecks: number; maxKopecks: number } | null {
  if (offers.length === 0) return null
  let min = offers[0]!.retailPriceKopecks
  let max = offers[0]!.retailPriceKopecks
  for (const offer of offers) {
    if (offer.retailPriceKopecks < min) min = offer.retailPriceKopecks
    if (offer.retailPriceKopecks > max) max = offer.retailPriceKopecks
  }
  return { minKopecks: min, maxKopecks: max }
}

export function uniqueBrandCount(offers: readonly CatalogOffer[]): number {
  const keys = new Set<string>()
  for (const offer of offers) {
    const key = normalizeBrand(offer.brand)
    if (key.length > 0) keys.add(key)
  }
  return keys.size
}

export function bestPriceOffer(offers: readonly CatalogOffer[]): CatalogOffer | null {
  return sortOffers(offers.filter(isInStockOffer), 'price-asc')[0] ?? null
}

export function bestDeliveryOffer(offers: readonly CatalogOffer[]): CatalogOffer | null {
  return sortOffers(offers.filter(isInStockOffer), 'deadline-asc')[0] ?? null
}

// ── форматирование и подписи ───────────────────────────────────────────────

/** Русская плюрализация: 1 предложение / 2 предложения / 5 предложений. */
export function pluralRu(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(count)) % 100
  const last = abs % 10
  if (abs > 10 && abs < 20) return many
  if (last === 1) return one
  if (last >= 2 && last <= 4) return few
  return many
}

/** Цена из копеек в рублях: «1 344 ₽» (при ненулевых копейках — с двумя знаками). */
export function formatRubles(kopecks: number): string {
  const rubles = kopecks / 100
  const fractionDigits = kopecks % 100 === 0 ? 0 : 2
  let formatted: string
  try {
    formatted = new Intl.NumberFormat('ru-RU', {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(rubles)
  } catch {
    formatted = fractionDigits === 0 ? String(Math.round(rubles)) : rubles.toFixed(2)
  }
  return `${formatted}\u00A0₽`
}

export interface DeliveryBadgeInfo {
  tone: 'stock' | 'wait'
  label: string
}

/**
 * Бейдж срока: зелёный «На складе» — есть в наличии и отгрузка сегодня,
 * иначе янтарный срок. При нулевом остатке «На складе» не показываем даже
 * при нулевом сроке — это была бы неправда.
 */
export function deliveryBadge(offer: CatalogOffer): DeliveryBadgeInfo {
  if (!isInStockOffer(offer)) return { tone: 'wait', label: 'Нет остатка' }
  if (offer.deliveryDays === 0) return { tone: 'stock', label: 'Сегодня' }
  return { tone: 'wait', label: `${offer.deliveryDays} дн` }
}

/** Цвет рельса срока: 1 — сегодня, 2 — 1–2 дня, 3 — 3–5 дней, 4 — 6+ дней. */
export function deliveryTone(days: number): 1 | 2 | 3 | 4 {
  if (days <= 0) return 1
  if (days <= 2) return 2
  if (days <= 5) return 3
  return 4
}

export const DELIVERY_LEGEND: ReadonlyArray<{ tone: 1 | 2 | 3 | 4; label: string }> = [
  { tone: 1, label: 'Сегодня — срок поставки по данным поставщика' },
  { tone: 2, label: '1–2 дня — ближайший транзит' },
  { tone: 3, label: '3–5 дней — поставка под заказ' },
  { tone: 4, label: '6+ дней — дальняя поставка' },
]

export function formatDeliveryDays(days: number): string {
  return days === 0 ? 'сегодня' : `${days} дн`
}

/** Время обновления выдачи «ЧЧ:ММ» из fetchedAt (или текущее, если поле пустое/битое). */
export function formatUpdatedTime(fetchedAt: string | null, fallback: Date = new Date()): string {
  let date = fallback
  if (fetchedAt) {
    const parsed = new Date(fetchedAt)
    if (!Number.isNaN(parsed.getTime())) date = parsed
  }
  try {
    return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  } catch {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }
}

/** Краткое описание наличия для сводных карточек. */
export function availabilityNote(offer: CatalogOffer): string {
  if (!isInStockOffer(offer)) return 'Нет остатка у поставщика'
  return `У поставщика ${offer.quantity} шт · поставка ${formatDeliveryDays(offer.deliveryDays)}`
}
