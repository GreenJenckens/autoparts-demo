/**
 * Клиент выгрузки Авито (10G1, /api/v1/avito-exports/...).
 *
 * Все browser-маршруты owner/settings:manage. XML — совместимый с образцом
 * черновик: contract.verified=false; официальная приёмка Авито не заявляется.
 * Scheduler — 10G2 (не реализован). Feed-токен показывается один раз.
 */

import {
  ApiError,
  ApiUnavailableError,
  apiDownloadFile,
  apiFetch,
  describeApiError,
  type DownloadedFile,
} from './api'
import { asArray, asBool, asInt, asRecord, asString, readItems } from './parse'

export const AVITO_FORMATS = ['ads', 'stock'] as const
export type AvitoFormat = (typeof AVITO_FORMATS)[number]

export const AVITO_GENERATION_STATUSES = ['candidate', 'active', 'archived', 'failed'] as const
export type AvitoGenerationStatus = (typeof AVITO_GENERATION_STATUSES)[number]

export const AVITO_DEDUP_MODES = ['price_stock_delivery', 'delivery_price_stock'] as const
export type AvitoDedupMode = (typeof AVITO_DEDUP_MODES)[number]

export interface AvitoCapabilityState {
  ready: boolean
  reason: string | null
}

export interface AvitoCapabilitiesDto {
  storage: AvitoCapabilityState
  scheduler: { ready: false; reason: string }
  publicFeed: AvitoCapabilityState
  contract: { verified: false; reason: string }
  maxRows: number
}

export interface AvitoDefinitionDto {
  priceProfileId: string
  priceProfileVersion: number
  sources: Array<{ sourceId: string; warehouseIds: string[] }>
  filters: {
    retailPriceMinKopecks?: number | null
    retailPriceMaxKopecks?: number | null
    brandsInclude: string[]
    brandsExclude: string[]
    minimumGuaranteedQuantity?: number | null
    maxSourceAgeHours?: number | null
  }
  dedup: { mode: AvitoDedupMode }
  content: {
    category: string
    goodsType: string
    adType: string
    condition: string
    availability: string
    titleTemplate: string
    descriptionTemplate: string
    managerName: string
    contactPhone: string
    address: string
    ownStockConfirmed: boolean
    photoSource: 'price' | 'library'
    requirePhotos: boolean
  }
  maxDropPercent: number
}

export interface AvitoProfileDto {
  id: string
  name: string
  format: AvitoFormat
  baseProfileId: string | null
  definition: Record<string, unknown>
  version: number
  activeGenerationId: string | null
  enabled: boolean
  sourceIds: string[]
  createdAt: string
  updatedAt: string
}

export interface AvitoGuardDto {
  code: string
  message: string
}

export interface AvitoIssueDto {
  rowId?: string
  code: string
  message: string
}

export interface AvitoPreviewItemDto {
  adId: string
  productKey: string
  price: string
  title?: string
  condition?: string
  availability?: string
  stock?: number | null
}

export interface AvitoDiffDto {
  added: number
  removed: number
  priceChanged: number
  previousCount: number
  dropPercent: number
}

export interface AvitoPhotoCountersDto {
  withPhotos: number
  photoMissing: number
  photoAmbiguous: number
  photoServerError: number
}

export interface AvitoReportDto {
  read: number
  eligible: number
  excluded: number
  invalid: number
  duplicates: number
  generated: number
  reasons: Record<string, number>
  issues: AvitoIssueDto[]
  preview: AvitoPreviewItemDto[]
  diff: AvitoDiffDto
  guards: AvitoGuardDto[]
  /** 10I2: счётчики фото; отсутствуют, пока backend 10I2 не отдаёт их. */
  photoCounters: AvitoPhotoCountersDto | null
}

export interface AvitoGenerationDto {
  id: string
  profileId: string
  profileVersion: number
  format: string
  requestId: string
  status: AvitoGenerationStatus
  xmlSha256: string | null
  xmlSizeBytes: number | null
  guards: AvitoGuardDto[]
  report: AvitoReportDto | null
  preview: AvitoPreviewItemDto[] | null
  failureMessage: string | null
  createdAt: string
  completedAt: string | null
  activatedAt: string | null
}

export interface AvitoFeedTokenStatusDto {
  enabled: boolean
  tokenVersion: number | null
  /** task-118: постоянная ссылка приходит из GET; undefined — старый API без поля. */
  url?: string | null
  permanent?: boolean
  reason?: string | null
}

export interface AvitoFeedTokenResultDto {
  version: number
  action: 'create' | 'rotate' | 'disable'
  feedTokenVersion: number
  enabled: boolean
  url?: string
  permanent?: boolean
}

export interface AvitoProfileDraftInput {
  name: string
  format: AvitoFormat
  baseProfileId?: string | null
  definition: AvitoDefinitionDto
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function normalizeCapabilities(payload: unknown): AvitoCapabilitiesDto {
  const record = asRecord(payload)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ возможностей Авито.')
  const state = (value: unknown): AvitoCapabilityState => {
    const row = asRecord(value)
    return { ready: asBool(row?.['ready']), reason: asString(row?.['reason']) }
  }
  const scheduler = asRecord(record['scheduler'])
  const contract = asRecord(record['contract'])
  return {
    storage: state(record['storage']),
    scheduler: { ready: false, reason: asString(scheduler?.['reason']) ?? '10G2 не реализован' },
    publicFeed: state(record['publicFeed']),
    contract: {
      verified: false,
      reason: asString(contract?.['reason']) ?? 'Официальный контракт Авито не подтверждён; XML — черновик',
    },
    maxRows: asInt(record['maxRows']) ?? 20_000,
  }
}

function normalizeGuard(value: unknown): AvitoGuardDto | null {
  const record = asRecord(value)
  const code = record ? asString(record['code']) : null
  if (!record || !code) return null
  return { code, message: asString(record['message']) ?? code }
}

function normalizeReport(value: unknown): AvitoReportDto | null {
  const record = asRecord(value)
  if (!record) return null
  const reasonsRecord = asRecord(record['reasons']) ?? {}
  const diffRecord = asRecord(record['diff'])
  return {
    read: asInt(record['read']) ?? 0,
    eligible: asInt(record['eligible']) ?? 0,
    excluded: asInt(record['excluded']) ?? 0,
    invalid: asInt(record['invalid']) ?? 0,
    duplicates: asInt(record['duplicates']) ?? 0,
    generated: asInt(record['generated']) ?? 0,
    reasons: Object.fromEntries(
      Object.entries(reasonsRecord)
        .map(([key, count]) => [key, asInt(count) ?? 0] as const)
        .filter(([, count]) => count > 0),
    ),
    issues: asArray(record['issues'])
      .map((entry): AvitoIssueDto | null => {
        const row = asRecord(entry)
        const code = row ? asString(row['code']) : null
        if (!row || !code) return null
        const rowId = asString(row['rowId'])
        return { code, message: asString(row['message']) ?? code, ...(rowId ? { rowId } : {}) }
      })
      .filter((entry): entry is AvitoIssueDto => entry !== null),
    preview: asArray(record['preview'])
      .map((entry): AvitoPreviewItemDto | null => {
        const row = asRecord(entry)
        const adId = row ? asString(row['adId']) : null
        if (!row || !adId) return null
        const title = asString(row['title'])
        const condition = asString(row['condition'])
        const availability = asString(row['availability'])
        return {
          adId,
          productKey: asString(row['productKey']) ?? '',
          price: asString(row['price']) ?? '0.00',
          ...(title ? { title } : {}),
          ...(condition ? { condition } : {}),
          ...(availability ? { availability } : {}),
          ...(row['stock'] !== undefined ? { stock: asInt(row['stock']) } : {}),
        }
      })
      .filter((entry): entry is AvitoPreviewItemDto => entry !== null),
    diff: {
      added: asInt(diffRecord?.['added']) ?? 0,
      removed: asInt(diffRecord?.['removed']) ?? 0,
      priceChanged: asInt(diffRecord?.['priceChanged']) ?? 0,
      previousCount: asInt(diffRecord?.['previousCount']) ?? 0,
      dropPercent: asNumber(diffRecord?.['dropPercent']) ?? 0,
    },
    guards: asArray(record['guards'])
      .map(normalizeGuard)
      .filter((guard): guard is AvitoGuardDto => guard !== null),
    photoCounters: normalizePhotoCounters(record),
  }
}

/** 10I2: отчёт может нести фото-счётчики; при отсутствии честно null (не выдумываем). */
function normalizePhotoCounters(record: Record<string, unknown>): AvitoPhotoCountersDto | null {
  const nested = asRecord(record['photoCounters']) ?? asRecord(record['photos'])
  const source = nested ?? record
  const withPhotos = asInt(source['withPhotos'])
  const photoMissing = asInt(source['photoMissing'])
  const photoAmbiguous = asInt(source['photoAmbiguous'])
  const photoServerError = asInt(source['photoServerError'])
  if (withPhotos === null && photoMissing === null && photoAmbiguous === null && photoServerError === null) return null
  return {
    withPhotos: withPhotos ?? 0,
    photoMissing: photoMissing ?? 0,
    photoAmbiguous: photoAmbiguous ?? 0,
    photoServerError: photoServerError ?? 0,
  }
}

function normalizeGeneration(value: unknown): AvitoGenerationDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) return null
  const status = record['status']
  const normalizedStatus: AvitoGenerationStatus =
    status === 'active' || status === 'archived' || status === 'failed' ? status : 'candidate'
  return {
    id,
    profileId: asString(record['profileId']) ?? '',
    profileVersion: asInt(record['profileVersion']) ?? 1,
    format: asString(record['format']) ?? 'ads',
    requestId: asString(record['requestId']) ?? '',
    status: normalizedStatus,
    xmlSha256: asString(record['xmlSha256']),
    xmlSizeBytes: asInt(record['xmlSizeBytes']),
    guards: asArray(record['guards'])
      .map(normalizeGuard)
      .filter((guard): guard is AvitoGuardDto => guard !== null),
    report: normalizeReport(record['report']),
    preview: asArray(record['preview'])
      .map((entry): AvitoPreviewItemDto | null => {
        const row = asRecord(entry)
        const adId = row ? asString(row['adId']) : null
        if (!row || !adId) return null
        const title = asString(row['title'])
        return { adId, productKey: asString(row['productKey']) ?? '', price: asString(row['price']) ?? '0.00', ...(title ? { title } : {}) }
      })
      .filter((entry): entry is AvitoPreviewItemDto => entry !== null),
    failureMessage: asString(record['failureMessage']),
    createdAt: asString(record['createdAt']) ?? '',
    completedAt: asString(record['completedAt']),
    activatedAt: asString(record['activatedAt']),
  }
}

function normalizeProfile(value: unknown): AvitoProfileDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const name = record ? asString(record['name']) : null
  if (!record || !id || !name) return null
  const format = record['format']
  return {
    id,
    name,
    format: format === 'stock' ? 'stock' : 'ads',
    baseProfileId: asString(record['baseProfileId']),
    definition: asRecord(record['definition']) ?? {},
    version: asInt(record['version']) ?? 1,
    activeGenerationId: asString(record['activeGenerationId']),
    enabled: asBool(record['enabled']),
    sourceIds: asArray(record['sourceIds']).filter((item): item is string => typeof item === 'string'),
    createdAt: asString(record['createdAt']) ?? '',
    updatedAt: asString(record['updatedAt']) ?? '',
  }
}

function readProfile(payload: unknown): AvitoProfileDto {
  const profile = normalizeProfile(payload)
  if (!profile) throw invalidResponse('Сервер вернул неожиданный ответ по профилю Авито.')
  return profile
}

function readGeneration(payload: unknown): AvitoGenerationDto {
  const generation = normalizeGeneration(payload)
  if (!generation) throw invalidResponse('Сервер вернул неожиданный ответ по генерации Авито.')
  return generation
}

export async function getAvitoCapabilities(): Promise<AvitoCapabilitiesDto> {
  return normalizeCapabilities(await apiFetch<unknown>('/avito-exports/capabilities'))
}

export async function listAvitoProfiles(): Promise<AvitoProfileDto[]> {
  const payload = await apiFetch<unknown>('/avito-exports/profiles')
  return readItems(payload)
    .map(normalizeProfile)
    .filter((profile): profile is AvitoProfileDto => profile !== null)
}

export async function getAvitoProfile(profileId: string): Promise<AvitoProfileDto> {
  return readProfile(await apiFetch<unknown>(`/avito-exports/profiles/${encodeURIComponent(profileId)}`))
}

export async function createAvitoProfile(input: { requestId: string; draft: AvitoProfileDraftInput }): Promise<AvitoProfileDto> {
  return readProfile(
    await apiFetch<unknown>('/avito-exports/profiles', {
      method: 'POST',
      json: { requestId: input.requestId, draft: input.draft },
    }),
  )
}

export async function updateAvitoProfile(profileId: string, input: { version: number; draft: Partial<AvitoProfileDraftInput> }): Promise<AvitoProfileDto> {
  return readProfile(
    await apiFetch<unknown>(`/avito-exports/profiles/${encodeURIComponent(profileId)}`, {
      method: 'PATCH',
      json: { version: input.version, draft: input.draft },
    }),
  )
}

export async function setAvitoProfileEnabled(profileId: string, input: { version: number; enabled: boolean }): Promise<AvitoProfileDto> {
  return readProfile(
    await apiFetch<unknown>(`/avito-exports/profiles/${encodeURIComponent(profileId)}/enable`, {
      method: 'POST',
      json: input,
    }),
  )
}

export async function copyAvitoProfile(profileId: string, input: { requestId: string; name: string }): Promise<AvitoProfileDto> {
  return readProfile(
    await apiFetch<unknown>(`/avito-exports/profiles/${encodeURIComponent(profileId)}/copy`, {
      method: 'POST',
      // Серверная схема .strict(): только {requestId, name}; profileId идёт в path.
      json: { requestId: input.requestId, name: input.name },
    }),
  )
}

export async function deleteAvitoProfile(profileId: string): Promise<void> {
  await apiFetch<unknown>(`/avito-exports/profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' })
}

export async function createAvitoGeneration(profileId: string, input: { version: number; requestId: string }): Promise<AvitoGenerationDto> {
  return readGeneration(
    await apiFetch<unknown>(`/avito-exports/profiles/${encodeURIComponent(profileId)}/generations`, {
      method: 'POST',
      // Серверная схема .strict(): только {version, requestId}; profileId идёт в path.
      json: { version: input.version, requestId: input.requestId },
    }),
  )
}

export async function listAvitoGenerations(profileId: string): Promise<AvitoGenerationDto[]> {
  const payload = await apiFetch<unknown>(`/avito-exports/profiles/${encodeURIComponent(profileId)}/generations`)
  return readItems(payload)
    .map(normalizeGeneration)
    .filter((generation): generation is AvitoGenerationDto => generation !== null)
}

export async function activateAvitoGeneration(profileId: string, generationId: string): Promise<AvitoProfileDto> {
  return readProfile(
    await apiFetch<unknown>(
      `/avito-exports/profiles/${encodeURIComponent(profileId)}/generations/${encodeURIComponent(generationId)}/activate`,
      { method: 'POST' },
    ),
  )
}

export async function downloadAvitoGenerationXml(profileId: string, generationId: string): Promise<DownloadedFile> {
  return apiDownloadFile(
    `/avito-exports/profiles/${encodeURIComponent(profileId)}/generations/${encodeURIComponent(generationId)}/xml`,
  )
}

export async function getAvitoFeedToken(profileId: string): Promise<AvitoFeedTokenStatusDto> {
  const payload = await apiFetch<unknown>(`/avito-exports/profiles/${encodeURIComponent(profileId)}/feed-token`)
  const record = asRecord(payload)
  const status: AvitoFeedTokenStatusDto = {
    enabled: asBool(record?.['enabled']),
    tokenVersion: asInt(record?.['tokenVersion']),
  }
  if (record && 'url' in record) status.url = asString(record['url'])
  if (record && 'permanent' in record) status.permanent = asBool(record['permanent'])
  if (record && 'reason' in record) status.reason = asString(record['reason'])
  return status
}

export async function changeAvitoFeedToken(
  profileId: string,
  input: { version: number; action: 'create' | 'rotate' | 'disable' },
): Promise<AvitoFeedTokenResultDto> {
  const payload = await apiFetch<unknown>(`/avito-exports/profiles/${encodeURIComponent(profileId)}/feed-token`, {
    method: 'POST',
    json: input,
  })
  const record = asRecord(payload)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ по feed-токену.')
  const action = record['action']
  return {
    version: asInt(record['version']) ?? input.version,
    action: action === 'create' || action === 'rotate' || action === 'disable' ? action : input.action,
    feedTokenVersion: asInt(record['feedTokenVersion']) ?? 1,
    enabled: asBool(record['enabled']),
    ...(asString(record['url']) ? { url: asString(record['url']) as string } : {}),
    ...('permanent' in record ? { permanent: asBool(record['permanent']) } : {}),
  }
}

/** Приватный feed по Bearer feed-токену; токен доступен только после create/rotate. */
export async function downloadPrivateAvitoFeed(profileId: string, rawToken: string): Promise<DownloadedFile> {
  return apiDownloadFile(`/avito-exports/profiles/${encodeURIComponent(profileId)}/feed`, {
    headers: { authorization: `Bearer ${rawToken}` },
    credentials: 'omit',
  })
}

/** Скачивание произвольного файла (XML/feed) в браузере. */
export async function saveDownloadedFile(file: DownloadedFile, fallbackName: string): Promise<void> {
  const filename = file.filename ?? fallbackName
  const url = URL.createObjectURL(file.blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
}

// ── ошибки ─────────────────────────────────────────────────────────────────

const AVITO_ERROR_HINTS: Record<string, string> = {
  VALIDATION_ERROR: 'Проверьте заполнение полей профиля.',
  WAREHOUSE_FILTER_UNSUPPORTED: 'Фильтр по складам не поддерживается: список складов должен быть пустым — в прайсе нет складов.',
  PHOTO_SOURCE_UNSUPPORTED: 'Фото из библиотеки пока недоступно для этого профиля: выберите вариант «Без фото».',
  TEMPLATE_VARIABLE_UNSUPPORTED: 'В шаблоне допустимы только переменные {article}, {brand}, {price}, {condition}, {availability}; переменная {name} не поддерживается.',
  VERSION_CONFLICT: 'Профиль уже изменён: обновите список и повторите.',
  CONFLICT: 'Конфликт: имя профиля занято или запрос повторно отправлен с другими данными.',
  FORMAT_IMMUTABLE: 'Формат профиля и базовый профиль у остатков нельзя изменить после создания.',
  ACTIVATION_BLOCKED: 'Активация запрещена: у кандидата есть запреты или нет XML.',
  GENERATION_STALE: 'Генерация устарела: изменился профиль/источники/ценовой профиль; сформируйте заново.',
  PROFILE_IN_USE: 'Профиль используется как базовый для профиля остатков: удаление запрещено.',
  XML_LIMIT_EXCEEDED: 'XML превысил лимит: действующий XML не изменён.',
  STORAGE_NOT_CONFIGURED: 'Хранилище XML не настроено (503): генерация недоступна.',
  PUBLIC_FEED_NOT_CONFIGURED: 'Публичная ссылка автозагрузки не настроена на сервере — создание ссылки вернёт ошибку 503.',
  MEMORY_GUARD: 'Недостаточно памяти для генерации; действующий XML сохранён.',
  FORBIDDEN: 'Доступ к выгрузке на Авито есть только у владельца.',
  NOT_FOUND: 'Профиль/генерация не найдены.',
}

export function describeAvitoError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && AVITO_ERROR_HINTS[error.code]) {
      return AVITO_ERROR_HINTS[error.code] ?? error.message
    }
    if (error.status === 403) return AVITO_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    if (error.status === 404) return AVITO_ERROR_HINTS['NOT_FOUND'] ?? describeApiError(error)
    if (error.status === 503) return `Сервис временно недоступен (503): ${error.message}`
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: действие с Авито-выгрузкой не выполнено. Проверьте API и повторите.'
  }
  return describeApiError(error)
}
