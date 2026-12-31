/**
 * Клиент импорта прайсов поставщиков (10F1, /api/v1/supplier-prices/...).
 *
 * Прайс не применяется к проценке автоматически: источник → файл → preview →
 * версия (preview) → явная активация. Секретов/почты здесь нет (10F2 отдельно).
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asArray, asBool, asInt, asRecord, asString, readItems, readNested } from './parse'

export const PRICE_FORMATS = ['auto', 'csv', 'xml', 'html', 'xlsx'] as const
export type PriceFormat = (typeof PRICE_FORMATS)[number]

export const PRICE_ENCODINGS = ['auto', 'utf-8', 'cp1251', 'utf-16le'] as const
export type PriceEncoding = (typeof PRICE_ENCODINGS)[number]

export const PRICE_DELIMITERS = ['auto', ',', ';', '\t', '|'] as const
export type PriceDelimiter = (typeof PRICE_DELIMITERS)[number]

export const PRICE_SOURCE_KINDS = ['manual', 'url'] as const
export type PriceSourceKind = (typeof PRICE_SOURCE_KINDS)[number]

export const PRICE_VERSION_STATUSES = ['preview', 'active', 'archived'] as const
export type PriceVersionStatus = (typeof PRICE_VERSION_STATUSES)[number]

export const MAX_PRICE_FILE_BYTES = 5 * 1024 * 1024

export interface PriceColumnRef {
  index?: number
  name?: string
}

export interface PriceMappingDto {
  format?: PriceFormat
  encoding?: PriceEncoding
  delimiter?: PriceDelimiter
  sheet?: string | null
  xmlPath?: string | null
  htmlTable?: number | null
  headerRow?: number | null
  article: PriceColumnRef
  brand?: PriceColumnRef
  fixedBrand?: string | null
  price: PriceColumnRef
  name?: PriceColumnRef
  deliveryDays?: PriceColumnRef
  quantity?: PriceColumnRef
}

export const PRICE_SOURCE_CHANNELS = ['manual', 'url', 'mail'] as const
export type PriceSourceChannel = (typeof PRICE_SOURCE_CHANNELS)[number]

export interface PriceSourceMailDto {
  senders: string[]
  subjectFilter: string
  filenameFilter: string
}

export interface PriceSourceDto {
  id: string
  supplierId: string
  name: string
  kind: PriceSourceKind
  url: string | null
  enabled: boolean
  mapping: Record<string, unknown> | null
  activeVersionId: string | null
  createdAt: string
  updatedAt: string
  /** task-118: новые поля могут отсутствовать у старого API — тогда UI честно говорит «не поддерживается». */
  channel?: PriceSourceChannel | null
  automaticImport?: boolean
  /** task-118: актуальный backend отдаёт фильтры плоско; nested mail поддержан для совместимости. */
  mailSenders?: string[] | null
  mailSubjectFilter?: string | null
  mailFilenameFilter?: string | null
  mail?: PriceSourceMailDto | null
  lastMailAt?: string | null
}

export interface PriceFileDto {
  id: string
  sourceId: string
  filename: string
  sizeBytes: number
  sha256: string
  kind: PriceSourceKind
  status: string
  errorMessage: string | null
  createdAt: string
}

export interface PriceVersionDto {
  id: string
  sourceId: string
  fileId: string | null
  parserVersion: string
  rowCount: number
  errorCount: number
  status: PriceVersionStatus
  activatedAt: string | null
  createdAt: string
}

export interface PriceImportedOfferDto {
  id: string
  brand: string
  article: string
  priceKopecks: number
  currency: string
  deliveryDays: number | null
  quantity: number | null
}

export interface PricePreviewErrorDto {
  row: number
  field: string
  message: string
}

export interface PricePreviewDto {
  parserVersion: string
  format: string
  encoding: string
  delimiter: string | null
  sheet: string | null
  columns: string[]
  totalDataRows: number
  validCount: number
  errorCount: number
  rows: PriceImportedOfferDto[]
  errors: PricePreviewErrorDto[]
}

export interface PriceVersionOffersPageDto {
  items: PriceImportedOfferDto[]
  total: number
  version: PriceVersionDto
}

export interface CreatePriceSourceInput {
  supplierId: string
  name: string
  kind: PriceSourceKind
  url?: string | null
  enabled?: boolean
  mapping?: Record<string, unknown> | null
}

export interface UpdatePriceSourceInput {
  name?: string
  kind?: PriceSourceKind
  url?: string | null
  enabled?: boolean
  mapping?: Record<string, unknown> | null
  channel?: PriceSourceChannel
  automaticImport?: boolean
  mailSenders?: string[]
  mailSubjectFilter?: string | null
  mailFilenameFilter?: string | null
  mail?: PriceSourceMailDto | null
}

export interface UploadPriceFileInput {
  fileName: string
  contentBase64: string
}

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function normalizeSource(value: unknown): PriceSourceDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const name = record ? asString(record['name']) : null
  if (!record || !id || !name) return null
  return {
    id,
    supplierId: asString(record['supplierId']) ?? '',
    name,
    kind: record['kind'] === 'url' ? 'url' : 'manual',
    url: asString(record['url']),
    enabled: asBool(record['enabled']),
    mapping: asRecord(record['mapping']),
    activeVersionId: asString(record['activeVersionId']),
    createdAt: asString(record['createdAt']) ?? '',
    updatedAt: asString(record['updatedAt']) ?? '',
    ...('channel' in record
      ? { channel: record['channel'] === 'mail' || record['channel'] === 'url' || record['channel'] === 'manual' ? record['channel'] : null }
      : {}),
    ...('automaticImport' in record ? { automaticImport: asBool(record['automaticImport']) } : {}),
    ...('mailSenders' in record
      ? { mailSenders: asArray(record['mailSenders']).filter((item): item is string => typeof item === 'string') }
      : {}),
    ...('mailSubjectFilter' in record ? { mailSubjectFilter: asString(record['mailSubjectFilter']) } : {}),
    ...('mailFilenameFilter' in record ? { mailFilenameFilter: asString(record['mailFilenameFilter']) } : {}),
    ...('mail' in record ? { mail: normalizeSourceMail(record['mail']) } : {}),
    ...('lastMailAt' in record ? { lastMailAt: asString(record['lastMailAt']) } : {}),
  }
}

/** Фильтры почты: плоские поля нового API или nested mail старого/контрактного вида. */
export function sourceMailFromDto(source: PriceSourceDto): PriceSourceMailDto | null {
  if (source.mail) return source.mail
  if ('mailSenders' in source || 'mailSubjectFilter' in source || 'mailFilenameFilter' in source) {
    return {
      senders: source.mailSenders ?? [],
      subjectFilter: source.mailSubjectFilter ?? '',
      filenameFilter: source.mailFilenameFilter ?? '',
    }
  }
  return null
}

function normalizeSourceMail(value: unknown): PriceSourceMailDto | null {
  const record = asRecord(value)
  if (!record) return null
  return {
    senders: asArray(record['senders']).filter((item): item is string => typeof item === 'string'),
    subjectFilter: asString(record['subjectFilter']) ?? '',
    filenameFilter: asString(record['filenameFilter']) ?? '',
  }
}

function normalizeFile(value: unknown): PriceFileDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const filename = record ? asString(record['filename']) : null
  if (!record || !id || !filename) return null
  return {
    id,
    sourceId: asString(record['sourceId']) ?? '',
    filename,
    sizeBytes: asInt(record['sizeBytes']) ?? 0,
    sha256: asString(record['sha256']) ?? '',
    kind: record['kind'] === 'url' ? 'url' : 'manual',
    status: asString(record['status']) ?? 'received',
    errorMessage: asString(record['errorMessage']),
    createdAt: asString(record['createdAt']) ?? '',
  }
}

function normalizeVersion(value: unknown): PriceVersionDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) return null
  const status = record['status']
  return {
    id,
    sourceId: asString(record['sourceId']) ?? '',
    fileId: asString(record['fileId']),
    parserVersion: asString(record['parserVersion']) ?? '',
    rowCount: asInt(record['rowCount']) ?? 0,
    errorCount: asInt(record['errorCount']) ?? 0,
    status: status === 'active' ? 'active' : status === 'archived' ? 'archived' : 'preview',
    activatedAt: asString(record['activatedAt']),
    createdAt: asString(record['createdAt']) ?? '',
  }
}

function normalizeOffer(value: unknown): PriceImportedOfferDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) return null
  const price = asInt(record['priceKopecks'])
  if (price === null) return null
  return {
    id,
    brand: asString(record['brand']) ?? '',
    article: asString(record['article']) ?? '',
    priceKopecks: price,
    currency: asString(record['currency']) ?? 'RUB',
    deliveryDays: asInt(record['deliveryDays']),
    quantity: asInt(record['quantity']),
  }
}

function normalizePreview(value: unknown): PricePreviewDto {
  const record = asRecord(value)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ предпросмотра прайса.')
  return {
    parserVersion: asString(record['parserVersion']) ?? '',
    format: asString(record['format']) ?? '',
    encoding: asString(record['encoding']) ?? '',
    delimiter: asString(record['delimiter']),
    sheet: asString(record['sheet']),
    columns: asArray(record['columns']).filter((item): item is string => typeof item === 'string'),
    totalDataRows: asInt(record['totalDataRows']) ?? 0,
    validCount: asInt(record['validCount']) ?? 0,
    errorCount: asInt(record['errorCount']) ?? 0,
    rows: asArray(record['rows'])
      .map(normalizeOffer)
      .filter((row): row is PriceImportedOfferDto => row !== null),
    errors: asArray(record['errors'])
      .map((entry): PricePreviewErrorDto | null => {
        const row = asRecord(entry)
        if (!row) return null
        return {
          row: asInt(row['row']) ?? 0,
          field: asString(row['field']) ?? '',
          message: asString(row['message']) ?? '',
        }
      })
      .filter((entry): entry is PricePreviewErrorDto => entry !== null),
  }
}

function serializeMapping(mapping: PriceMappingDto): Record<string, unknown> {
  const { article, price, brand, name, deliveryDays, quantity, ...rest } = mapping
  return {
    ...(rest.format ? { format: rest.format } : {}),
    ...(rest.encoding ? { encoding: rest.encoding } : {}),
    ...(rest.delimiter ? { delimiter: rest.delimiter } : {}),
    ...(rest.sheet !== undefined ? { sheet: rest.sheet } : {}),
    ...(rest.xmlPath !== undefined ? { xmlPath: rest.xmlPath } : {}),
    ...(rest.htmlTable !== undefined ? { htmlTable: rest.htmlTable } : {}),
    ...(rest.headerRow !== undefined ? { headerRow: rest.headerRow } : {}),
    article,
    ...(brand !== undefined ? { brand } : {}),
    ...(rest.fixedBrand !== undefined ? { fixedBrand: rest.fixedBrand } : {}),
    price,
    ...(name !== undefined ? { name } : {}),
    ...(deliveryDays !== undefined ? { deliveryDays } : {}),
    ...(quantity !== undefined ? { quantity } : {}),
  }
}

export async function listPriceSources(supplierId?: string): Promise<PriceSourceDto[]> {
  const query = supplierId ? `?supplierId=${encodeURIComponent(supplierId)}` : ''
  const payload = await apiFetch<unknown>(`/supplier-prices/sources${query}`)
  return readItems(payload)
    .map(normalizeSource)
    .filter((source): source is PriceSourceDto => source !== null)
}

export async function createPriceSource(input: CreatePriceSourceInput): Promise<PriceSourceDto> {
  const payload = await apiFetch<unknown>('/supplier-prices/sources', {
    method: 'POST',
    json: {
      supplierId: input.supplierId,
      name: input.name,
      kind: input.kind,
      ...(input.kind === 'url' ? { url: input.url ?? null } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.mapping !== undefined ? { mapping: input.mapping } : {}),
    },
  })
  const source = normalizeSource(readNested(payload, 'source'))
  if (!source) throw invalidResponse('Сервер вернул неожиданный ответ по источнику прайса.')
  return source
}

export async function updatePriceSource(sourceId: string, patch: UpdatePriceSourceInput): Promise<PriceSourceDto> {
  const payload = await apiFetch<unknown>(`/supplier-prices/sources/${encodeURIComponent(sourceId)}`, {
    method: 'PATCH',
    json: {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.url !== undefined ? { url: patch.url } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.mapping !== undefined ? { mapping: patch.mapping } : {}),
      ...(patch.channel !== undefined ? { channel: patch.channel } : {}),
      ...(patch.automaticImport !== undefined ? { automaticImport: patch.automaticImport } : {}),
      ...(patch.mailSenders !== undefined ? { mailSenders: patch.mailSenders } : {}),
      ...(patch.mailSubjectFilter !== undefined ? { mailSubjectFilter: patch.mailSubjectFilter } : {}),
      ...(patch.mailFilenameFilter !== undefined ? { mailFilenameFilter: patch.mailFilenameFilter } : {}),
      ...(patch.mail !== undefined ? { mail: patch.mail } : {}),
    },
  })
  const source = normalizeSource(readNested(payload, 'source'))
  if (!source) throw invalidResponse('Сервер вернул неожиданный ответ по источнику прайса.')
  return source
}

export interface SourceMailCheckDto {
  found: boolean
  from?: string
  subject?: string
  receivedAt?: string
  filename?: string
  reason?: string
}

/** POST /supplier-prices/sources/:id/mail/check — read-only проверка ящика по фильтрам источника. */
export async function checkSourceMail(sourceId: string): Promise<SourceMailCheckDto> {
  const payload = await apiFetch<unknown>(`/supplier-prices/sources/${encodeURIComponent(sourceId)}/mail/check`, {
    method: 'POST',
  })
  const record = asRecord(payload)
  if (!record || typeof record['found'] !== 'boolean') {
    throw invalidResponse('Сервер вернул неожиданный ответ проверки почты источника.')
  }
  const result: SourceMailCheckDto = { found: record['found'] }
  const from = asString(record['from'])
  const subject = asString(record['subject'])
  const receivedAt = asString(record['receivedAt'])
  const filename = asString(record['filename'])
  const reason = asString(record['reason'])
  if (reason !== null) result.reason = reason
  if (from !== null) result.from = from
  if (subject !== null) result.subject = subject
  if (receivedAt !== null) result.receivedAt = receivedAt
  if (filename !== null) result.filename = filename
  return result
}

export async function deletePriceSource(sourceId: string): Promise<void> {
  await apiFetch<unknown>(`/supplier-prices/sources/${encodeURIComponent(sourceId)}`, { method: 'DELETE' })
}

/** Загрузка файла base64 (≤5 МиБ); API хранит файл, версия не создаётся. */
export async function uploadPriceFile(sourceId: string, input: UploadPriceFileInput): Promise<PriceFileDto> {
  const payload = await apiFetch<unknown>(`/supplier-prices/sources/${encodeURIComponent(sourceId)}/files`, {
    method: 'POST',
    json: { fileName: input.fileName, contentBase64: input.contentBase64 },
  })
  const file = normalizeFile(readNested(payload, 'file'))
  if (!file) throw invalidResponse('Сервер вернул неожиданный ответ по файлу прайса.')
  return file
}

export async function previewPriceFile(sourceId: string, fileId: string, mapping: PriceMappingDto): Promise<PricePreviewDto> {
  const payload = await apiFetch<unknown>(
    `/supplier-prices/sources/${encodeURIComponent(sourceId)}/files/${encodeURIComponent(fileId)}/preview`,
    { method: 'POST', json: { mapping: serializeMapping(mapping) } },
  )
  return normalizePreview(readNested(payload, 'preview'))
}

export async function createPriceVersion(sourceId: string, input: { fileId: string; mapping: PriceMappingDto }): Promise<PriceVersionDto> {
  const payload = await apiFetch<unknown>(`/supplier-prices/sources/${encodeURIComponent(sourceId)}/versions`, {
    method: 'POST',
    json: { fileId: input.fileId, mapping: serializeMapping(input.mapping) },
  })
  const version = normalizeVersion(readNested(payload, 'version'))
  if (!version) throw invalidResponse('Сервер вернул неожиданный ответ по версии прайса.')
  return version
}

export async function activatePriceVersion(versionId: string): Promise<PriceVersionDto> {
  const payload = await apiFetch<unknown>(`/supplier-prices/versions/${encodeURIComponent(versionId)}/activate`, {
    method: 'POST',
  })
  const version = normalizeVersion(readNested(payload, 'version'))
  if (!version) throw invalidResponse('Сервер вернул неожиданный ответ по активации версии.')
  return version
}

export async function listPriceVersions(sourceId: string): Promise<PriceVersionDto[]> {
  const payload = await apiFetch<unknown>(`/supplier-prices/sources/${encodeURIComponent(sourceId)}/versions`)
  return readItems(payload)
    .map(normalizeVersion)
    .filter((version): version is PriceVersionDto => version !== null)
}

export async function listPriceVersionOffers(
  versionId: string,
  pagination: { limit?: number; offset?: number } = {},
): Promise<PriceVersionOffersPageDto> {
  const query = new URLSearchParams()
  query.set('limit', String(Math.min(200, Math.max(1, Math.trunc(pagination.limit ?? 20)))))
  query.set('offset', String(Math.max(0, Math.trunc(pagination.offset ?? 0))))
  const payload = await apiFetch<unknown>(
    `/supplier-prices/versions/${encodeURIComponent(versionId)}/offers?${query.toString()}`,
  )
  const record = asRecord(payload)
  const version = normalizeVersion(record?.['version'])
  if (!record || !version) throw invalidResponse('Сервер вернул неожиданный ответ по офферам версии.')
  return {
    items: asArray(record['items'])
      .map(normalizeOffer)
      .filter((offer): offer is PriceImportedOfferDto => offer !== null),
    total: asInt(record['total']) ?? 0,
    version,
  }
}

// ── ошибки ─────────────────────────────────────────────────────────────────

const PRICE_ERROR_HINTS: Record<string, string> = {
  PRICE_FILE_TOO_LARGE: 'Файл больше 5 МиБ: разделите прайс или загрузите меньший файл.',
  PRICE_FILE_INVALID: 'Файл не удалось разобрать: проверьте формат/кодировку/разделитель и mapping.',
  PRICE_IMPORT_EMPTY: 'В файле нет валидных строк — версия не создана. Проверьте mapping и ошибки предпросмотра.',
  VALIDATION_ERROR: 'Сервер отклонил данные: проверьте поля и mapping.',
  CONFLICT: 'Конфликт: источник с таким названием уже существует.',
  NOT_FOUND: 'Источник, файл или версия не найдены.',
  FORBIDDEN: 'Недостаточно прав: прайсы настраивает владелец (settings:manage).',
}

export function describePriceError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && PRICE_ERROR_HINTS[error.code]) return PRICE_ERROR_HINTS[error.code] ?? error.message
    if (error.status === 403) return PRICE_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    if (error.status === 413) return PRICE_ERROR_HINTS['PRICE_FILE_TOO_LARGE'] ?? describeApiError(error)
    if (error.status === 409) return PRICE_ERROR_HINTS['CONFLICT'] ?? describeApiError(error)
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: действие с прайсом не выполнено. Проверьте API и повторите.'
  }
  return describeApiError(error)
}

export function isPriceImportEmpty(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'PRICE_IMPORT_EMPTY'
}
