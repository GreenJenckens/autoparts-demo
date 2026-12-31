/**
 * Типизированный клиент каталога проценки (`/api/v1/catalog`).
 *
 * Контракт: docs/contracts/catalog-contract.md. Деньги — целые копейки.
 * Закупка/маржа приходят только с правом `catalog:price_purchase`; поля физически
 * отсутствуют (не `null`), и UI не имеет права придумывать их из розничной цены.
 * Ответ от FAPI-аналогов цен не содержит — экран показывает только то, что есть.
 */

import { ApiError, apiFetch } from './api'

export const SUPPLIER_IDS = [
  'rossko',
  'voskhod',
  'unicon',
  'forum',
  'atrust',
  'tiss',
  'megaros',
  'armtek',
  'partkom',
  'partkom_alt',
] as const
export type SupplierId = (typeof SUPPLIER_IDS)[number]

/** Запасные подписи на время загрузки/если сервер не прислал `title`. */
export const SUPPLIER_FALLBACK_TITLES: Record<SupplierId, string> = {
  rossko: 'ROSSKO',
  voskhod: 'Восход-Авто',
  unicon: 'Юником',
  forum: 'Форум-Авто',
  atrust: 'А-Траст',
  tiss: 'TISS',
  megaros: 'Мегарос',
  armtek: 'АРМТЕК',
  partkom: 'ПартКом (пример A)',
  partkom_alt: 'ПартКом (пример B)',
}

export function supplierFallbackTitle(supplierId: string): string {
  return (SUPPLIER_FALLBACK_TITLES as Record<string, string>)[supplierId] ?? supplierId
}

export type SourceStatus = 'ready' | 'blocked_external' | 'error'
export type QuoteStatus = 'completed' | 'partial' | 'failed'

const QUOTE_STATUSES: readonly QuoteStatus[] = ['completed', 'partial', 'failed']
const SOURCE_STATUSES: readonly SourceStatus[] = ['ready', 'blocked_external', 'error']

export interface SupplierDto {
  id: string
  title: string
  status: SourceStatus | 'disabled'
  enabled: boolean
  settings?: Record<string, unknown> | null
  /** На сервере сохранён зашифрованный секрет (значение наружу не отдаётся). */
  secretConfigured: boolean
}

export interface QuoteSourceDto {
  supplierId: string
  title: string
  status: SourceStatus
  errorCode?: string | null
  errorMessage?: string | null
  offerCount: number
  durationMs: number
}

export interface SearchProfileDto {
  id: string
  name: string
  markupBp: number
  fixedKopecks: number
  rounding: string
  /** Версия профиля (обновлённый контракт среза 2). */
  version?: number
}

/** Кто подтвердил кросс: каталог FAPI или сам поставщик. */
export type CrossSource = 'fapi' | 'supplier'

/** Предложение поставщика. purchase/margin отсутствуют без права `catalog:price_purchase`. */
export interface OfferRouteDeliveryDto {
  mode: string
  minHours: number | null
  maxHours: number | null
  minDays: number | null
  maxDays: number | null
  text: string | null
}

/** presentation маршрута поставщика из настроек «Маршруты поставщиков». */
export interface OfferPresentationDto {
  routeId: string
  routeCode: string | null
  displayName: string
  /** Только валидный #RRGGBB; иначе null (без выдуманного цвета). */
  color: string | null
  delivery: OfferRouteDeliveryDto | null
}

export interface OfferDto {
  id: string
  supplierId: string
  supplierTitle: string
  brand: string
  article: string
  name: string
  quantity: number
  deliveryDays: number | null
  isOriginal: boolean
  /** Для аналога — происхождение кросса; у оригинала всегда null. */
  crossSource: CrossSource | null
  retailPriceKopecks: number
  purchasePriceKopecks?: number
  marginKopecks?: number
  marginPercentBp?: number
  /** task-123: склад/маршрут и цвет для блока «В наличии»; null/undefined — без метки. */
  presentation?: OfferPresentationDto | null
  /** task-124: рейтинг совместимости FAPI для аналога; null — FAPI не подтвердил. */
  crossRating?: FapiAnalogRatingDto | null
}

/** Автозапрос аналогов FAPI в рамках поиска. */
export interface FapiSummaryDto {
  status: 'ready' | 'blocked_external' | 'error'
  analogCount: number
  matchedCount: number
}

export interface AppliedFiltersDto {
  brand?: string | string[] | null
  minDeliveryDays?: number | null
  maxDeliveryDays?: number | null
  inStock?: boolean | null
  minPrice?: number | null
  maxPrice?: number | null
  kind?: string | null
  sort?: string | null
}

export interface QuoteSearchDto {
  id: string
  article: string
  brand: string | null
  exactOnly: boolean
  status: QuoteStatus
  createdAt: string
  completedAt: string | null
  profile: SearchProfileDto | null
  sources: QuoteSourceDto[]
  offers: OfferDto[]
  /** Количество предложений до применения фильтров. */
  totalOffers: number
  appliedFilters?: AppliedFiltersDto | null
  /** Автозапрос аналогов FAPI: статус и счётчики. */
  fapi: FapiSummaryDto | null
}

/** Элемент истории GET /catalog/quotes (SearchSummary). */
export interface QuoteHistoryItem {
  id: string
  article: string
  brand: string | null
  exactOnly: boolean
  status: QuoteStatus
  createdAt: string
  completedAt: string | null
  profile: SearchProfileDto | null
  totalOffers: number
  sourcesReady: number
  sourcesBlocked: number
  sourcesError: number
}

export interface PriceProfileDto extends SearchProfileDto {
  isDefault: boolean
  active: boolean
}

/** FAPI-аналог: только каталог, без цен/остатков/сроков. */
export type FapiAnalogRatingLevel = 'manufacturer' | 'suitable' | 'consultation'

export interface FapiAnalogRatingDto {
  positive: number
  negative: number
  manufacturerConfirmed: boolean
  level: FapiAnalogRatingLevel
}

export interface FapiAnalogDto {
  brand: string
  article: string
  articleOriginal?: string | null
  articleNormalized?: string | null
  name: string
  isOriginal: boolean
  /** task-120: рейтинг FAPI; отсутствует у старых кэшей — UI показывает нейтральный бейдж. */
  rating?: FapiAnalogRatingDto
}

export type FapiAnalogsResult =
  | { status: 'ready'; article?: string; items: FapiAnalogDto[] }
  | { status: 'blocked_external'; article?: string; reason: string; missing: string[] }
  | { status: 'error'; article?: string; error: { code: string; message: string; retryable?: boolean } }

export interface CreateQuoteInput {
  article: string
  brand?: string
  exactOnly?: boolean
  profileId?: string
  /** Идемпотентность: повторный POST с тем же id вернёт существующий поиск. */
  requestId?: string
}

const CATALOG_PATH = '/catalog'

// ── безопасный разбор ответов ───────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null
}

function asBool(value: unknown): boolean {
  return value === true
}

function asQuoteStatus(value: unknown): QuoteStatus {
  return typeof value === 'string' && (QUOTE_STATUSES as readonly string[]).includes(value)
    ? (value as QuoteStatus)
    : 'failed'
}

function asSourceStatus(value: unknown): SourceStatus {
  return typeof value === 'string' && (SOURCE_STATUSES as readonly string[]).includes(value)
    ? (value as SourceStatus)
    : 'error'
}

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function readItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload
  }
  const record = asRecord(payload)
  return record ? asArray(record['items']) : []
}

function normalizeProfile(value: unknown): SearchProfileDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const name = record ? asString(record['name']) : null
  if (!record || !id || !name) {
    return null
  }
  const profile: SearchProfileDto = {
    id,
    name,
    markupBp: asInt(record['markupBp']) ?? 0,
    fixedKopecks: asInt(record['fixedKopecks']) ?? 0,
    rounding: asString(record['rounding']) ?? 'none',
  }
  const version = asInt(record['version'])
  if (version !== null) {
    profile.version = version
  }
  return profile
}

export function normalizeQuoteSource(value: unknown): QuoteSourceDto | null {
  const record = asRecord(value)
  const supplierId = record ? asString(record['supplierId']) : null
  if (!record || !supplierId) {
    return null
  }
  return {
    supplierId,
    title: asString(record['title']) ?? supplierFallbackTitle(supplierId),
    status: asSourceStatus(record['status']),
    errorCode: asString(record['errorCode']),
    errorMessage: asString(record['errorMessage']),
    offerCount: asInt(record['offerCount']) ?? 0,
    durationMs: asInt(record['durationMs']) ?? 0,
  }
}

/**
 * Нормализует оффер. Предложение без валидной розничной цены отбрасывается:
 * показывать «0 ₽» или выдуманную цену запрещено.
 */
const PRESENTATION_COLOR = /^#[0-9a-f]{6}$/iu

function normalizeOfferPresentation(value: unknown): OfferPresentationDto | null {
  const record = asRecord(value)
  if (!record) return null
  const routeId = asString(record['routeId'])
  const displayName = asString(record['displayName'])
  if (!routeId || !displayName) return null
  const rawColor = asString(record['color'])
  const deliveryRecord = asRecord(record['delivery'])
  return {
    routeId,
    routeCode: asString(record['routeCode']),
    displayName,
    color: rawColor !== null && PRESENTATION_COLOR.test(rawColor) ? rawColor.toLowerCase() : null,
    delivery: deliveryRecord
      ? {
          mode: asString(deliveryRecord['mode']) ?? '',
          minHours: asInt(deliveryRecord['minHours']),
          maxHours: asInt(deliveryRecord['maxHours']),
          minDays: asInt(deliveryRecord['minDays']),
          maxDays: asInt(deliveryRecord['maxDays']),
          text: asString(deliveryRecord['text']),
        }
      : null,
  }
}

export function normalizeOffer(value: unknown, index: number): OfferDto | null {
  const record = asRecord(value)
  if (!record) {
    return null
  }

  const supplierId = asString(record['supplierId'])
  const brand = asString(record['brand'])
  const article = asString(record['article'])
  const name = asString(record['name'])
  const retailPriceKopecks = asInt(record['retailPriceKopecks'])

  if (!supplierId || !brand || !article || !name || retailPriceKopecks === null || retailPriceKopecks < 0) {
    return null
  }

  const crossSourceRaw = record['crossSource']
  const crossSource: CrossSource | null =
    crossSourceRaw === 'fapi' || crossSourceRaw === 'supplier' ? crossSourceRaw : null

  const days = asInt(record['deliveryDays'])
  const offer: OfferDto = {
    id: asString(record['id']) ?? `offer-${supplierId}-${article}-${index}`,
    supplierId,
    supplierTitle: asString(record['supplierTitle']) ?? supplierFallbackTitle(supplierId),
    brand,
    article,
    name,
    quantity: asInt(record['quantity']) ?? 0,
    deliveryDays: days !== null && days >= 0 ? days : null,
    isOriginal: asBool(record['isOriginal']),
    crossSource,
    retailPriceKopecks,
  }

  const purchasePriceKopecks = asInt(record['purchasePriceKopecks'])
  if (purchasePriceKopecks !== null && purchasePriceKopecks >= 0) {
    offer.purchasePriceKopecks = purchasePriceKopecks
  }
  const marginKopecks = asInt(record['marginKopecks'])
  if (marginKopecks !== null) {
    offer.marginKopecks = marginKopecks
  }
  const marginPercentBp = asInt(record['marginPercentBp'])
  if (marginPercentBp !== null) {
    offer.marginPercentBp = marginPercentBp
  }
  const presentation = normalizeOfferPresentation(record['presentation'])
  if (presentation !== null) {
    offer.presentation = presentation
  }
  if ('crossRating' in record) {
    const crossRating = normalizeFapiRating(record['crossRating'])
    offer.crossRating = crossRating ?? null
  }

  return offer
}

function normalizeFapiSummary(value: unknown): FapiSummaryDto | null {
  const record = asRecord(value)
  if (!record) {
    return null
  }
  const status = record['status']
  if (status !== 'ready' && status !== 'blocked_external' && status !== 'error') {
    return null
  }
  return {
    status,
    analogCount: Math.max(0, asInt(record['analogCount']) ?? 0),
    matchedCount: Math.max(0, asInt(record['matchedCount']) ?? 0),
  }
}

/** Разбирает SearchDto; некорректный ответ — честная ошибка, а не пустой экран. */
export function normalizeQuoteSearch(payload: unknown): QuoteSearchDto {
  const record = asRecord(payload)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    throw invalidResponse('Сервер вернул неожиданный ответ поиска. Обновите страницу.')
  }

  const sources = asArray(record['sources'])
    .map(normalizeQuoteSource)
    .filter((source): source is QuoteSourceDto => source !== null)

  const offers = asArray(record['offers'])
    .map((offer, index) => normalizeOffer(offer, index))
    .filter((offer): offer is OfferDto => offer !== null)

  const article = asString(record['article']) ?? ''
  const completedAt = asString(record['completedAt'])
  const totalOffers = asInt(record['totalOffers'])

  return {
    id,
    article,
    brand: asString(record['brand']),
    exactOnly: asBool(record['exactOnly']),
    status: asQuoteStatus(record['status']),
    createdAt: asString(record['createdAt']) ?? '',
    completedAt,
    profile: normalizeProfile(record['profile']),
    sources,
    offers,
    totalOffers: totalOffers !== null && totalOffers >= offers.length ? totalOffers : offers.length,
    appliedFilters: (asRecord(record['appliedFilters']) as AppliedFiltersDto | null) ?? null,
    fapi: normalizeFapiSummary(record['fapi']),
  }
}

function normalizeHistoryItem(value: unknown): QuoteHistoryItem | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const article = record ? asString(record['article']) : null
  // Без id и артикула элемент истории бесполезен для повтора поиска.
  if (!record || !id || !article) {
    return null
  }
  return {
    id,
    article,
    brand: asString(record['brand']),
    exactOnly: asBool(record['exactOnly']),
    status: asQuoteStatus(record['status']),
    createdAt: asString(record['createdAt']) ?? '',
    completedAt: asString(record['completedAt']),
    profile: normalizeProfile(record['profile']),
    totalOffers: asInt(record['totalOffers']) ?? 0,
    sourcesReady: asInt(record['sourcesReady']) ?? 0,
    sourcesBlocked: asInt(record['sourcesBlocked']) ?? 0,
    sourcesError: asInt(record['sourcesError']) ?? 0,
  }
}

function normalizeSupplier(value: unknown): SupplierDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id'] ?? record['supplierId']) : null
  if (!record || !id) {
    return null
  }
  const status = record['status']
  const enabled = record['enabled']
  return {
    id,
    title: asString(record['title']) ?? supplierFallbackTitle(id),
    status:
      status === 'ready' || status === 'blocked_external' || status === 'error' || status === 'disabled'
        ? status
        : 'disabled',
    enabled: enabled !== false,
    settings: asRecord(record['settings']) ?? null,
    secretConfigured: record['secretConfigured'] === true,
  }
}

export function normalizeFapiRating(value: unknown): FapiAnalogRatingDto | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  const positive = asInt(record['positive'])
  const negative = asInt(record['negative'])
  const level = asString(record['level'])
  if (
    positive === null ||
    positive < 0 ||
    negative === null ||
    negative < 0 ||
    typeof record['manufacturerConfirmed'] !== 'boolean' ||
    (level !== 'manufacturer' && level !== 'suitable' && level !== 'consultation')
  ) {
    // Битый/старый кэш не превращаем в выдуманный рейтинг.
    return undefined
  }
  return {
    positive,
    negative,
    manufacturerConfirmed: record['manufacturerConfirmed'],
    level,
  }
}

function normalizeAnalog(value: unknown): FapiAnalogDto | null {
  const record = asRecord(value)
  if (!record) {
    return null
  }
  const brand = asString(record['brand'])
  const article = asString(record['article'])
  if (!brand || !article) {
    return null
  }
  const rating = normalizeFapiRating(record['rating'])
  return {
    brand,
    article,
    articleOriginal: asString(record['articleOriginal']),
    articleNormalized: asString(record['articleNormalized']),
    name: asString(record['name']) ?? '',
    isOriginal: asBool(record['isOriginal']),
    ...(rating ? { rating } : {}),
  }
}

export function normalizeAnalogs(payload: unknown): FapiAnalogsResult {
  const record = asRecord(payload)
  const status = record ? asString(record['status']) : null
  const article = record ? (asString(record['article']) ?? undefined) : undefined

  if (!record || !status) {
    throw invalidResponse('Сервер вернул неожиданный ответ по аналогам. Повторите запрос.')
  }

  if (status === 'ready') {
    const items = asArray(record['items'])
      .map(normalizeAnalog)
      .filter((item): item is FapiAnalogDto => item !== null)
    return { status: 'ready', ...(article ? { article } : {}), items }
  }

  if (status === 'blocked_external') {
    const missing = asArray(record['missing'])
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
    return {
      status: 'blocked_external',
      ...(article ? { article } : {}),
      reason: asString(record['reason']) ?? 'Внешний сервис аналогов не настроен.',
      missing,
    }
  }

  if (status === 'error') {
    const error = asRecord(record['error'])
    return {
      status: 'error',
      ...(article ? { article } : {}),
      error: {
        code: (error ? asString(error['code']) : null) ?? 'ANALOGS_ERROR',
        message: (error ? asString(error['message']) : null) ?? 'Не удалось получить аналоги. Попробуйте позже.',
        retryable: error ? asBool(error['retryable']) : false,
      },
    }
  }

  throw invalidResponse('Сервер вернул неизвестный статус аналогов. Повторите запрос.')
}

// ── запросы ─────────────────────────────────────────────────────────────────

/** GET /catalog/suppliers — 8 источников без секретов. */
/** Подсказка брендов по артикулу (ничего не сохраняется). */
export async function fetchBrandSuggestions(article: string): Promise<string[]> {
  const payload = await apiFetch<unknown>(`${CATALOG_PATH}/brands?article=${encodeURIComponent(article)}`)
  const record = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : null
  const items = Array.isArray(record?.['items']) ? (record?.['items'] as unknown[]) : []
  return items
    .map((raw) => (typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)['brand'] : null))
    .filter((brand): brand is string => typeof brand === 'string' && brand.length > 0)
}

export async function listSuppliers(): Promise<SupplierDto[]> {
  const payload = await apiFetch<unknown>(`${CATALOG_PATH}/suppliers`)
  return readItems(payload)
    .map(normalizeSupplier)
    .filter((supplier): supplier is SupplierDto => supplier !== null)
}

/** POST /catalog/quotes — синхронный поиск по 8 источникам (до 8 с на источник). */
export async function createQuote(input: CreateQuoteInput): Promise<QuoteSearchDto> {
  const payload = await apiFetch<unknown>(`${CATALOG_PATH}/quotes`, {
    method: 'POST',
    json: {
      article: input.article,
      ...(input.brand ? { brand: input.brand } : {}),
      ...(input.exactOnly ? { exactOnly: true } : {}),
      ...(input.profileId ? { profileId: input.profileId } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
    },
  })
  return normalizeQuoteSearch(payload)
}

/** GET /catalog/quotes/:id с фильтрами (строка без `?`). */
export async function getQuote(id: string, query = ''): Promise<QuoteSearchDto> {
  const suffix = query.length > 0 ? `?${query}` : ''
  const payload = await apiFetch<unknown>(`${CATALOG_PATH}/quotes/${encodeURIComponent(id)}${suffix}`)
  return normalizeQuoteSearch(payload)
}

/** GET /catalog/quotes — история поисков, новые сверху. */
export async function listQuoteHistory(limit = 20): Promise<QuoteHistoryItem[]> {
  const safeLimit = Math.min(50, Math.max(1, Math.trunc(limit)))
  const payload = await apiFetch<unknown>(`${CATALOG_PATH}/quotes?limit=${safeLimit}`)
  return readItems(payload)
    .map(normalizeHistoryItem)
    .filter((item): item is QuoteHistoryItem => item !== null)
}

/** POST /catalog/quotes/:id/analogs — FAPI-аналоги (каталог без цен). */
export async function getQuoteAnalogs(id: string): Promise<FapiAnalogsResult> {
  const payload = await apiFetch<unknown>(`${CATALOG_PATH}/quotes/${encodeURIComponent(id)}/analogs`, {
    method: 'POST',
    // Пустое JSON-тело: сервер принимает POST только с application/json (иначе 415).
    json: {},
  })
  return normalizeAnalogs(payload)
}

/** GET /catalog/price-profiles — профили цен (для будущего экрана настроек). */
export async function listPriceProfiles(): Promise<PriceProfileDto[]> {
  const payload = await apiFetch<unknown>(`${CATALOG_PATH}/price-profiles`)
  return readItems(payload)
    .map((entry) => {
      const profile = normalizeProfile(entry)
      if (!profile) {
        return null
      }
      const record = asRecord(entry) ?? {}
      return { ...profile, isDefault: asBool(record['isDefault']), active: asBool(record['active']) }
    })
    .filter((profile): profile is PriceProfileDto => profile !== null)
}

/** Идемпотентный ключ запроса для повторного POST. Контракт: `requestId` — UUID. */
export function createRequestId(): string {
  const cryptoApi = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : undefined
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }
  // Fallback без crypto.randomUUID: собираем UUID v4 вручную (не полагаемся на Math.random как на источник качества).
  const bytes = new Uint8Array(16)
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes)
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256)
    }
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'))
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`
}
