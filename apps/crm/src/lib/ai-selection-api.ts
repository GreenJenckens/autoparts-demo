/**
 * Типизированный клиент ИИ-подбора запчастей для сотрудников CRM.
 *
 * Контракт: staff cookie-сессия + CSRF (`apiFetch`), маршруты
 * GET  /ai-selection/status  → доступность, модель и лимиты ввода;
 * POST /ai-selection         → подбор по VIN или фото СТС.
 *
 * Модель всегда DeepSeek Flash 4.1 (через OpenCode Go на сервере). Цены и
 * наличие приходят только в подтверждённых офферах поставщиков; клиент ничего
 * не досчитывает и не придумывает. Фото передаётся base64 без data-префикса.
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asArray, asInt, asRecord, asString } from './parse'

export const AI_MODEL_LABEL = 'DeepSeek Flash 4.1' as const
export const AI_SELECTION_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

export type AiSelectionMediaType = (typeof AI_SELECTION_MEDIA_TYPES)[number]
export type AiSelectionInputType = 'vin' | 'photo'
export type AiSelectionConfidence = 'high' | 'medium' | 'low'
export type AiSelectionKind = 'oem' | 'aftermarket' | 'unknown'
export type AiSelectionAvailability = 'in_stock' | 'order' | 'unknown'

export const AI_DEFAULT_MAX_PHOTO_BYTES = 8 * 1024 * 1024
export const AI_DEFAULT_QUERY_MIN_LENGTH = 2
export const AI_DEFAULT_QUERY_MAX_LENGTH = 300

export interface AiSelectionStatus {
  available: boolean
  model: string
  modelLabel: typeof AI_MODEL_LABEL
  inputModes: AiSelectionInputType[]
  photo: {
    maxBytes: number
    mediaTypes: AiSelectionMediaType[]
  }
  query: {
    minLength: number
    maxLength: number
  }
}

export interface AiSelectionOffer {
  brand: string
  article: string
  name: string
  retailPriceKopecks: number
  quantity: number
  deliveryDays: number
  isOriginal: boolean
}

export interface AiSelectionItemPhoto {
  sha256: string
  mime: string
}

export interface AiSelectionItem {
  id: string
  brand: string
  article: string
  name: string
  kind: AiSelectionKind
  reason: string
  confidence: AiSelectionConfidence
  availability: AiSelectionAvailability
  offers: AiSelectionOffer[]
  bestOffer: AiSelectionOffer
  photo: AiSelectionItemPhoto | null
  yandexUrl: string | null
}

export interface AiSelectionVehicle {
  vinMasked: string | null
  make: string | null
  model: string | null
  year: number | null
  engine: string | null
  bodyType: string | null
  confidence: AiSelectionConfidence
  notes: string[]
}

/** Известные инструменты агентного ИИ-подбора (контракт backend). */
export const AI_RESEARCH_TOOLS = ['decode_vin', 'web_search', 'web_fetch', 'fapi_get_crosses', 'check_offers'] as const
export type AiResearchTool = (typeof AI_RESEARCH_TOOLS)[number]

/** Публичный источник из веб-поиска/чтения страниц. */
export interface AiResearchSource {
  title: string
  url: string
}

/**
 * Безопасная сводка «как шёл подбор»: без chain-of-thought, промпта и аргументов инструментов.
 * Приходит только от backend; клиент дополнительно валидирует и чистит поля.
 */
export interface AiResearchTrace {
  reasoningEnabled: true
  /** Число обращений к модели, включая финальное. */
  steps: number
  /** Число реально исполненных инструментов. */
  toolCalls: number
  /** Уникальные имена реально вызванных инструментов из известного набора. */
  toolsUsed: string[]
  /** До 8 http(s)-источников; заголовок обрезан, URL проверен. */
  sources: AiResearchSource[]
  reasoningTokens: number
  fapiCredits: number
}

export type AiAnalogsStatus = 'ready' | 'blocked_external' | 'error'
export type AiAnalogRatingLevel = 'manufacturer' | 'suitable' | 'consultation'

export interface AiAnalogRating {
  positive: number
  negative: number
  manufacturerConfirmed: boolean
  level: AiAnalogRatingLevel
}

/** Аналог оригинального номера из FAPI: только каталог, без цен/наличия. */
export interface AiAnalog {
  brand: string
  article: string
  articleOriginal?: string
  name: string
  rating: AiAnalogRating | null
  isOriginal?: false
}

/** Группа «оригинальный номер → аналоги FAPI» — приходит в новом ответе backend. */
export interface AiAnalogGroup {
  id: string
  /** Ссылка на items[].id, если по оригиналу есть подтверждённые офферы; иначе null. */
  itemId: string | null
  brand: string
  article: string
  name: string | null
  reason: string
  confidence: AiSelectionConfidence
  analogsStatus: AiAnalogsStatus
  analogs: AiAnalog[]
  analogsTotal: number
  analogsTruncated: boolean
  warning?: string
}

export interface AiSelectionResult {
  requestId: string
  model: string
  modelLabel: typeof AI_MODEL_LABEL
  inputType: AiSelectionInputType
  vehicle: AiSelectionVehicle
  query: string
  items: AiSelectionItem[]
  warnings: string[]
  fetchedAt: string
  /** Опционально для обратной совместимости со старыми ответами без research. */
  research?: AiResearchTrace
  /**
   * Опционально для обратной совместимости: старые ответы без поля рендерятся
   * как раньше (legacy items). Новый backend присылает массив (пустой допустим).
   */
  analogGroups?: AiAnalogGroup[]
}

export type CrmAiSelectionInput =
  | {
      inputType: 'vin'
      vin: string
      query: string
      consent: true
    }
  | {
      inputType: 'photo'
      image: { mediaType: AiSelectionMediaType; dataBase64: string }
      query: string
      consent: true
    }

export interface AiSelectionRequestOptions {
  signal?: AbortSignal
}

export interface AiSelectionErrorInfo {
  kind:
    | 'auth'
    | 'forbidden'
    | 'rate-limit'
    | 'not-configured'
    | 'provider'
    | 'timeout'
    | 'invalid-response'
    | 'photo'
    | 'validation'
    | 'network'
    | 'unknown'
  title: string
  message: string
  code?: string
}

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function normalizeMediaType(value: unknown): AiSelectionMediaType | null {
  return typeof value === 'string' && (AI_SELECTION_MEDIA_TYPES as readonly string[]).includes(value)
    ? (value as AiSelectionMediaType)
    : null
}

function readConfidence(value: unknown): AiSelectionConfidence {
  return value === 'high' || value === 'medium' ? value : 'low'
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return (value as unknown[]).flatMap((item) => {
    if (typeof item !== 'string') return []
    const trimmed = item.trim()
    return trimmed.length > 0 ? [trimmed] : []
  })
}

function readHttpUrl(value: unknown): string | null {
  const raw = asString(value)
  if (!raw) return null
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:' ? raw : null
  } catch {
    return null
  }
}

/** VIN в API: верхний регистр, без пробельных символов (валидация — на экране). */
export function normalizeCrmVin(value: string): string {
  return value.replace(/\s+/gu, '').toUpperCase()
}

/** Base64 для API: убираем возможный data-URL префикс и переводы строк. */
export function stripBase64DataUrl(value: string): string {
  return value.replace(/^data:[^,]*;base64,/iu, '').replace(/\s+/gu, '')
}

/**
 * Нормализует статус доступности. Модель и подпись всегда фиксированные:
 * интерфейс не должен показывать другую модель даже при неожиданном ответе.
 */
export function normalizeAiSelectionStatus(payload: unknown): AiSelectionStatus {
  const record = asRecord(payload)
  if (!record || typeof record['available'] !== 'boolean') {
    throw invalidResponse('Сервер не вернул статус ИИ-подбора.')
  }

  const modes: AiSelectionInputType[] = []
  for (const raw of asArray(record['inputModes'])) {
    if ((raw === 'vin' || raw === 'photo') && !modes.includes(raw)) {
      modes.push(raw)
    }
  }
  const inputModes: AiSelectionInputType[] = modes.length > 0 ? modes : ['vin', 'photo']

  const photoRecord = asRecord(record['photo'])
  const maxBytesRaw = photoRecord ? asInt(photoRecord['maxBytes']) : null
  const maxBytes = maxBytesRaw !== null && maxBytesRaw > 0 ? maxBytesRaw : AI_DEFAULT_MAX_PHOTO_BYTES

  const mediaTypes: AiSelectionMediaType[] = []
  if (photoRecord) {
    for (const raw of asArray(photoRecord['mediaTypes'])) {
      const mediaType = normalizeMediaType(raw)
      if (mediaType && !mediaTypes.includes(mediaType)) {
        mediaTypes.push(mediaType)
      }
    }
  }

  const queryRecord = asRecord(record['query'])
  const minRaw = queryRecord ? asInt(queryRecord['minLength']) : null
  const maxRaw = queryRecord ? asInt(queryRecord['maxLength']) : null
  const minLength = minRaw !== null && minRaw >= 1 ? minRaw : AI_DEFAULT_QUERY_MIN_LENGTH
  const maxLength = maxRaw !== null && maxRaw >= minLength ? maxRaw : Math.max(AI_DEFAULT_QUERY_MAX_LENGTH, minLength)

  return {
    available: record['available'],
    model: asString(record['model']) ?? '',
    modelLabel: AI_MODEL_LABEL,
    inputModes,
    photo: {
      maxBytes,
      mediaTypes: mediaTypes.length > 0 ? mediaTypes : [...AI_SELECTION_MEDIA_TYPES],
    },
    query: { minLength, maxLength },
  }
}

export function normalizeAiSelectionOffer(value: unknown): AiSelectionOffer | null {
  const record = asRecord(value)
  if (!record) return null
  const brand = asString(record['brand'])
  const article = asString(record['article'])
  const retailPriceKopecks = asInt(record['retailPriceKopecks'])
  const quantity = asInt(record['quantity'])
  const deliveryDays = asInt(record['deliveryDays'])
  if (
    !brand ||
    !article ||
    retailPriceKopecks === null ||
    retailPriceKopecks < 0 ||
    quantity === null ||
    quantity < 0 ||
    deliveryDays === null ||
    deliveryDays < 0
  ) {
    return null
  }
  return {
    brand,
    article,
    name: asString(record['name']) ?? `${brand} ${article}`,
    retailPriceKopecks,
    quantity,
    deliveryDays,
    isOriginal: record['isOriginal'] === true,
  }
}

export function normalizeAiSelectionItem(value: unknown): AiSelectionItem | null {
  const record = asRecord(value)
  if (!record) return null
  const id = asString(record['id'])
  const brand = asString(record['brand'])
  const article = asString(record['article'])
  if (!id || !brand || !article) return null

  const offers = asArray(record['offers'])
    .map(normalizeAiSelectionOffer)
    .filter((offer): offer is AiSelectionOffer => offer !== null)
  const bestOffer = normalizeAiSelectionOffer(record['bestOffer']) ?? offers[0] ?? null
  if (!bestOffer) return null

  const kind = record['kind']
  const availability = record['availability']
  const photoRecord = asRecord(record['photo'])
  const photoSha = photoRecord ? asString(photoRecord['sha256']) : null
  const photoMime = photoRecord ? asString(photoRecord['mime']) : null

  return {
    id,
    brand,
    article,
    name: asString(record['name']) ?? bestOffer.name,
    kind: kind === 'oem' || kind === 'aftermarket' ? kind : 'unknown',
    reason: asString(record['reason']) ?? '',
    confidence: readConfidence(record['confidence']),
    availability: availability === 'in_stock' || availability === 'order' ? availability : 'unknown',
    offers,
    bestOffer,
    photo: photoSha && photoMime ? { sha256: photoSha, mime: photoMime } : null,
    yandexUrl: readHttpUrl(record['yandexUrl']),
  }
}

export function normalizeAiSelectionVehicle(record: Record<string, unknown>): AiSelectionVehicle {
  const year = asInt(record['year'])
  return {
    vinMasked: asString(record['vinMasked']),
    make: asString(record['make']),
    model: asString(record['model']),
    year: year !== null && year > 1800 && year < 2100 ? year : null,
    engine: asString(record['engine']),
    bodyType: asString(record['bodyType']),
    confidence: readConfidence(record['confidence']),
    notes: readStringList(record['notes']),
  }
}

const AI_RESEARCH_TOOL_SET: ReadonlySet<string> = new Set(AI_RESEARCH_TOOLS)
const AI_RESEARCH_MAX_TOOLS = 10
const AI_RESEARCH_MAX_SOURCES = 8
const AI_RESEARCH_TITLE_MAX_LENGTH = 200
const AI_RESEARCH_URL_MAX_LENGTH = 2048

function readResearchCounter(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.trunc(value)
}

/**
 * Очищает URL источника: только абсолютный http(s) без учётных данных и управляющих символов.
 * `javascript:`, `data:`, `ftp:` и относительные адреса возвращают null.
 */
export function normalizeResearchUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (raw.length === 0 || raw.length > AI_RESEARCH_URL_MAX_LENGTH) return null
  if (/[\u0000-\u0020\u007f]/u.test(raw)) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username.length > 0 || url.password.length > 0) return null
    return raw
  } catch {
    return null
  }
}

function researchSourceTitle(value: unknown, url: string): string {
  let title = typeof value === 'string' ? value : ''
  title = title.normalize('NFC').replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim()
  if (title.length === 0) {
    try {
      title = new URL(url).hostname
    } catch {
      title = 'Источник'
    }
  }
  return title.slice(0, AI_RESEARCH_TITLE_MAX_LENGTH)
}

/**
 * Валидирует и чистит `research`. Любое некорректное поле счётчиков или
 * `reasoningEnabled !== true` → undefined, чтобы старый/битый ответ не ломал результат.
 */
export function normalizeAiResearch(value: unknown): AiResearchTrace | undefined {
  const record = asRecord(value)
  if (!record || record['reasoningEnabled'] !== true) return undefined
  const steps = readResearchCounter(record['steps'])
  const toolCalls = readResearchCounter(record['toolCalls'])
  const reasoningTokens = readResearchCounter(record['reasoningTokens'])
  const fapiCredits = readResearchCounter(record['fapiCredits'])
  if (steps === null || toolCalls === null || reasoningTokens === null || fapiCredits === null) return undefined

  const toolsUsed: string[] = []
  for (const raw of asArray(record['toolsUsed'])) {
    if (toolsUsed.length >= AI_RESEARCH_MAX_TOOLS) break
    if (typeof raw !== 'string') continue
    const tool = raw.trim()
    if (!AI_RESEARCH_TOOL_SET.has(tool) || toolsUsed.includes(tool)) continue
    toolsUsed.push(tool)
  }

  const sources: AiResearchSource[] = []
  const seenUrls = new Set<string>()
  for (const raw of asArray(record['sources'])) {
    if (sources.length >= AI_RESEARCH_MAX_SOURCES) break
    const source = asRecord(raw)
    if (!source) continue
    const url = normalizeResearchUrl(source['url'])
    if (!url || seenUrls.has(url)) continue
    seenUrls.add(url)
    sources.push({ title: researchSourceTitle(source['title'], url), url })
  }

  return { reasoningEnabled: true, steps, toolCalls, toolsUsed, sources, reasoningTokens, fapiCredits }
}

const AI_ANALOG_BRAND_MAX_LENGTH = 120
const AI_ANALOG_ARTICLE_MAX_LENGTH = 120
const AI_ANALOG_NAME_MAX_LENGTH = 200
const AI_ANALOG_REASON_MAX_LENGTH = 300
const AI_ANALOG_WARNING_MAX_LENGTH = 300
const AI_ANALOG_ID_MAX_LENGTH = 64

function cleanAnalogText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return ''
  return value
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, maxLength)
}

/** Счётчик рейтинга/итогов: целое ≥ 0; отрицательное обрезается до 0, нечисло → null. */
function readAnalogCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : null
}

/** Рейтинг FAPI; при невалидном уровне/счётчиках → null («Рейтинг недоступен»). */
export function normalizeAiAnalogRating(value: unknown): AiAnalogRating | null {
  const record = asRecord(value)
  if (!record) return null
  const level = record['level']
  if (level !== 'manufacturer' && level !== 'suitable' && level !== 'consultation') return null
  const positive = readAnalogCount(record['positive'])
  const negative = readAnalogCount(record['negative'])
  if (positive === null || negative === null) return null
  return { positive, negative, manufacturerConfirmed: record['manufacturerConfirmed'] === true, level }
}

/** Валидный аналог: обязательны непустые brand/article; остальные поля чистятся. */
export function normalizeAiAnalog(value: unknown): AiAnalog | null {
  const record = asRecord(value)
  if (!record) return null
  const brand = cleanAnalogText(record['brand'], AI_ANALOG_BRAND_MAX_LENGTH)
  const article = cleanAnalogText(record['article'], AI_ANALOG_ARTICLE_MAX_LENGTH)
  if (!brand || !article) return null
  const articleOriginal = cleanAnalogText(record['articleOriginal'], AI_ANALOG_ARTICLE_MAX_LENGTH)
  return {
    brand,
    article,
    ...(articleOriginal ? { articleOriginal } : {}),
    name: cleanAnalogText(record['name'], AI_ANALOG_NAME_MAX_LENGTH),
    rating: normalizeAiAnalogRating(record['rating']),
    isOriginal: false,
  }
}

/**
 * Группа оригинального номера и его аналогов. Невалидная группа (без id/brand/article)
 * отбрасывается; статус вне union → 'error'; analogsTotal не меньше числа аналогов.
 */
export function normalizeAiAnalogGroup(value: unknown): AiAnalogGroup | null {
  const record = asRecord(value)
  if (!record) return null
  const id = cleanAnalogText(record['id'], AI_ANALOG_ID_MAX_LENGTH)
  const brand = cleanAnalogText(record['brand'], AI_ANALOG_BRAND_MAX_LENGTH)
  const article = cleanAnalogText(record['article'], AI_ANALOG_ARTICLE_MAX_LENGTH)
  if (!id || !brand || !article) return null
  const rawItemId = record['itemId']
  const itemId =
    typeof rawItemId === 'string'
      ? cleanAnalogText(rawItemId, AI_ANALOG_ID_MAX_LENGTH) || null
      : null
  const name = cleanAnalogText(record['name'], AI_ANALOG_NAME_MAX_LENGTH) || null
  const reason = cleanAnalogText(record['reason'], AI_ANALOG_REASON_MAX_LENGTH)
  const rawStatus = record['analogsStatus']
  const analogsStatus: AiAnalogsStatus =
    rawStatus === 'ready' || rawStatus === 'blocked_external' || rawStatus === 'error' ? rawStatus : 'error'
  const analogs = asArray(record['analogs'])
    .map(normalizeAiAnalog)
    .filter((item): item is AiAnalog => item !== null)
  const analogsTotal = Math.max(readAnalogCount(record['analogsTotal']) ?? analogs.length, analogs.length)
  const analogsTruncated = record['analogsTruncated'] === true || analogsTotal > analogs.length
  const warning = cleanAnalogText(record['warning'], AI_ANALOG_WARNING_MAX_LENGTH)
  return {
    id,
    itemId,
    brand,
    article,
    name,
    reason,
    confidence: readConfidence(record['confidence']),
    analogsStatus,
    analogs,
    analogsTotal,
    analogsTruncated,
    ...(warning ? { warning } : {}),
  }
}

/** `analogGroups` отсутствует/не массив → undefined (legacy); массив (в т.ч. пустой) сохраняется. */
export function normalizeAiAnalogGroups(value: unknown): AiAnalogGroup[] | undefined {
  if (!Array.isArray(value)) return undefined
  return (value as unknown[])
    .map(normalizeAiAnalogGroup)
    .filter((group): group is AiAnalogGroup => group !== null)
}

export function normalizeAiSelectionResult(
  payload: unknown,
  fallbackInputType: AiSelectionInputType,
): AiSelectionResult {
  const record = asRecord(payload)
  const vehicleRecord = record ? asRecord(record['vehicle']) : null
  if (!record || !vehicleRecord || !Array.isArray(record['items'])) {
    throw invalidResponse('Сервер вернул неполный результат ИИ-подбора. Повторите попытку.')
  }

  const rawItems = record['items'] as unknown[]
  const research = normalizeAiResearch(record['research'])
  const analogGroups = normalizeAiAnalogGroups(record['analogGroups'])
  return {
    requestId: asString(record['requestId']) ?? '',
    model: asString(record['model']) ?? '',
    modelLabel: AI_MODEL_LABEL,
    inputType:
      record['inputType'] === 'vin' || record['inputType'] === 'photo' ? record['inputType'] : fallbackInputType,
    vehicle: normalizeAiSelectionVehicle(vehicleRecord),
    query: typeof record['query'] === 'string' ? record['query'] : '',
    items: rawItems
      .map(normalizeAiSelectionItem)
      .filter((item): item is AiSelectionItem => item !== null),
    warnings: readStringList(record['warnings']),
    fetchedAt: asString(record['fetchedAt']) ?? '',
    ...(research ? { research } : {}),
    ...(analogGroups !== undefined ? { analogGroups } : {}),
  }
}

function requestOptions(options: AiSelectionRequestOptions): { signal?: AbortSignal } {
  return options.signal === undefined ? {} : { signal: options.signal }
}

/** GET /ai-selection/status — доступность, модель и лимиты ввода из статуса. */
export async function getCrmAiSelectionStatus(
  options: AiSelectionRequestOptions = {},
): Promise<AiSelectionStatus> {
  const payload = await apiFetch<unknown>('/ai-selection/status', requestOptions(options))
  return normalizeAiSelectionStatus(payload)
}

/** POST /ai-selection — запуск подбора; фото уходит base64 без data-префикса. */
export async function runCrmAiSelection(
  input: CrmAiSelectionInput,
  options: AiSelectionRequestOptions = {},
): Promise<AiSelectionResult> {
  const query = input.query.trim()
  const json: CrmAiSelectionInput =
    input.inputType === 'vin'
      ? {
          inputType: 'vin',
          vin: normalizeCrmVin(input.vin),
          query,
          consent: true,
        }
      : {
          inputType: 'photo',
          image: {
            mediaType: input.image.mediaType,
            dataBase64: stripBase64DataUrl(input.image.dataBase64),
          },
          query,
          consent: true,
        }

  const payload = await apiFetch<unknown>('/ai-selection', {
    method: 'POST',
    json,
    ...requestOptions(options),
  })
  return normalizeAiSelectionResult(payload, input.inputType)
}

/** Человеческие тексты ошибок ИИ-подбора для role="alert" и карточек состояния. */
export function describeAiSelectionError(error: unknown): AiSelectionErrorInfo {
  if (error instanceof ApiError) {
    const code = error.code
    if (error.status === 401 || code === 'UNAUTHORIZED') {
      return {
        kind: 'auth',
        title: 'Сессия истекла',
        message: 'Войдите в CRM заново и повторите подбор. Введённые данные останутся в форме до обновления страницы.',
        code,
      }
    }
    if (error.status === 403 || code === 'FORBIDDEN') {
      return {
        kind: 'forbidden',
        title: 'Недостаточно прав',
        message:
          'Для ИИ-подбора нужно право на чтение каталога (catalog:read). Обратитесь к владельцу, если доступ нужен по работе.',
        code,
      }
    }
    if (code === 'AI_NOT_CONFIGURED') {
      return {
        kind: 'not-configured',
        title: 'ИИ-подбор временно недоступен',
        message: 'Сервис ИИ-подбора сейчас не настроен или отключён. Повторите позже или обратитесь к владельцу.',
        code,
      }
    }
    if (code === 'AI_TIMEOUT' || error.status === 504) {
      return {
        kind: 'timeout',
        title: 'ИИ-сервис не ответил вовремя',
        message: 'Запрос занял слишком много времени. Проверьте соединение и повторите подбор.',
        code,
      }
    }
    if (
      error.status === 429 ||
      code === 'RATE_LIMITED' ||
      code === 'AI_PROVIDER_RATE_LIMITED' ||
      code === 'AI_PROVIDER_RATE_LIMIT'
    ) {
      return {
        kind: 'rate-limit',
        title: 'Слишком много запросов',
        message: 'ИИ-сервис просит подождать. Повторите подбор через минуту.',
        code,
      }
    }
    if (code === 'AI_SUPPLIER_CHECK_FAILED' || code === 'SERVICE_UNAVAILABLE') {
      return {
        kind: 'provider',
        title: 'Не удалось проверить предложения поставщиков',
        message:
          code === 'SERVICE_UNAVAILABLE'
            ? 'Сервис CRM временно недоступен. Повторите подбор чуть позже.'
            : 'Поставщики не ответили на запрос проверки. Цены и наличие не подтверждены — повторите подбор чуть позже.',
        code,
      }
    }
    if (code === 'AI_INVALID_RESPONSE' || code === 'INVALID_RESPONSE') {
      return {
        kind: 'invalid-response',
        title: 'ИИ-сервис вернул некорректный ответ',
        message: 'Подбор не выполнен. Повторите попытку; если ошибка повторится — сообщите администратору.',
        code,
      }
    }
    if (error.status === 503 || error.status === 502 || code.startsWith('AI_PROVIDER_')) {
      return {
        kind: 'provider',
        title: 'ИИ-сервис временно недоступен',
        message: 'Провайдер ИИ не ответил. Подождите немного и повторите попытку — запросы не отправляются повторно автоматически.',
        code,
      }
    }
    if (code === 'PAYLOAD_TOO_LARGE' || error.status === 413) {
      return {
        kind: 'photo',
        title: 'Запрос слишком большой',
        message: 'Уменьшите фото СТС или сократите запрос и повторите отправку.',
        code,
      }
    }
    if (error.status >= 500) {
      return {
        kind: 'unknown',
        title: 'Сервис CRM временно недоступен',
        message: 'Внутренняя ошибка сервера. Подождите немного и повторите попытку.',
        code,
      }
    }
    if (code === 'AI_PHOTO_INVALID') {
      return {
        kind: 'photo',
        title: 'Фото не удалось обработать',
        message: error.message || 'Загрузите другой снимок СТС: JPEG, PNG или WebP до 8 МБ.',
        code,
      }
    }
    if (code === 'VALIDATION_ERROR') {
      return {
        kind: 'validation',
        title: 'Проверьте данные запроса',
        message: error.message || 'Сервер не принял параметры подбора. Исправьте поля и повторите.',
        code,
      }
    }
    return {
      kind: 'unknown',
      title: 'Не удалось выполнить ИИ-подбор',
      message: error.message || 'Повторите попытку.',
      code,
    }
  }

  if (error instanceof ApiUnavailableError) {
    return {
      kind: 'network',
      title: 'Нет связи с сервером',
      message: 'Не удалось связаться с CRM. Проверьте подключение и повторите попытку.',
      code: error.code,
    }
  }

  return {
    kind: 'unknown',
    title: 'Не удалось выполнить ИИ-подбор',
    message: describeApiError(error),
  }
}
