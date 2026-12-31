/**
 * Типизированный клиент документов (`/api/v1/documents`).
 *
 * Контракт: docs/contracts/documents-contract.md. Выпуск строит неизменяемый снимок
 * и файл; reprint возвращает тот же файл/SHA-256. Не реализованные формы не выпускаются
 * (`TEMPLATE_NOT_IMPLEMENTED`), неподдерживаемый формат — `FORMAT_NOT_SUPPORTED`,
 * ошибка рендера — `RENDER_FAILED` (в списке остаётся документ со статусом `failed`).
 */

import { apiDownloadFile, apiFetch, type DownloadedFile } from './api'
import { describeApiError } from './api'
import { asArray, asInt, asRecord, asString, readItems, readNested } from './parse'

export const DOCUMENT_FORMATS = ['pdf', 'docx', 'xlsx'] as const
export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number]

export const DOCUMENT_FORMAT_LABELS: Record<DocumentFormat, string> = {
  pdf: 'PDF',
  docx: 'DOCX',
  xlsx: 'XLSX',
}

export const DOCUMENT_EXTENSIONS: Record<DocumentFormat, string> = {
  pdf: 'pdf',
  docx: 'docx',
  xlsx: 'xlsx',
}

export const TEMPLATE_STATUSES = [
  'implemented',
  'not_started',
  'requires_legal_review',
  'blocked_dataset',
] as const
export type TemplateStatus = (typeof TEMPLATE_STATUSES)[number]

export const TEMPLATE_STATUS_META: Record<TemplateStatus, { label: string; tone: 'success' | 'neutral' | 'warning' | 'danger' }> = {
  implemented: { label: 'Реализована', tone: 'success' },
  not_started: { label: 'Не реализована', tone: 'neutral' },
  requires_legal_review: { label: 'Требует юридической проверки', tone: 'warning' },
  blocked_dataset: { label: 'Нет данных для формы', tone: 'danger' },
}

export const DOCUMENT_ENTITY_TYPES = ['order', 'receipt', 'issue', 'refund', 'report_sales'] as const
export type DocumentEntityType = (typeof DOCUMENT_ENTITY_TYPES)[number]

export const DOCUMENT_ENTITY_LABELS: Record<DocumentEntityType, string> = {
  order: 'Заказ',
  receipt: 'Приёмка',
  issue: 'Выдача',
  refund: 'Возврат денег',
  report_sales: 'Отчёт по продажам',
}

export interface PrintTemplateDto {
  code: string
  name: string
  base: string
  formats: DocumentFormat[]
  status: TemplateStatus
  version: number
}

export interface PrintDocumentDto {
  id: string
  number: string
  templateCode: string
  entityType: DocumentEntityType
  entityId: string | null
  format: DocumentFormat
  status: 'ready' | 'failed'
  fileSha256: string | null
  fileSize: number | null
  errorMessage: string | null
  createdAt: string
  createdByName: string | null
}

export interface CreateDocumentInput {
  templateCode: string
  entityType: DocumentEntityType
  entityId?: string
  format: DocumentFormat
  params?: Record<string, string>
}

export interface DocumentListParams {
  entityType?: DocumentEntityType
  entityId?: string
  limit?: number
}

function isFormat(value: unknown): value is DocumentFormat {
  return typeof value === 'string' && (DOCUMENT_FORMATS as readonly string[]).includes(value)
}

function isTemplateStatus(value: unknown): value is TemplateStatus {
  return typeof value === 'string' && (TEMPLATE_STATUSES as readonly string[]).includes(value)
}

function isEntityType(value: unknown): value is DocumentEntityType {
  return typeof value === 'string' && (DOCUMENT_ENTITY_TYPES as readonly string[]).includes(value)
}

export function normalizeTemplate(value: unknown): PrintTemplateDto | null {
  const record = asRecord(value)
  const code = record ? asString(record['code']) : null
  const name = record ? asString(record['name']) : null
  if (!record || !code || !name) {
    return null
  }
  return {
    code,
    name,
    base: asString(record['base']) ?? '',
    formats: asArray(record['formats'])
      .filter(isFormat)
      .filter((format, index, list) => list.indexOf(format) === index),
    status: isTemplateStatus(record['status']) ? record['status'] : 'not_started',
    version: asInt(record['version']) ?? 1,
  }
}

export function normalizeDocument(value: unknown): PrintDocumentDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const templateCode = record ? asString(record['templateCode']) : null
  if (!record || !id || !templateCode) {
    return null
  }
  const entityValue = record['entityType']
  const actor = asRecord(record['createdBy'])
  return {
    id,
    number: asString(record['number']) ?? String(asInt(record['number']) ?? '—'),
    templateCode,
    entityType: isEntityType(entityValue) ? entityValue : 'order',
    entityId: asString(record['entityId']),
    format: isFormat(record['format']) ? record['format'] : 'pdf',
    status: record['status'] === 'failed' ? 'failed' : 'ready',
    fileSha256: asString(record['fileSha256']),
    fileSize: asInt(record['fileSize']),
    errorMessage: asString(record['errorMessage']),
    createdAt: asString(record['createdAt']) ?? '',
    createdByName: actor ? asString(actor['name']) : asString(record['createdByName']),
  }
}

/** GET /documents/templates — каталог 56 форм. */
export async function listDocumentTemplates(): Promise<PrintTemplateDto[]> {
  const payload = await apiFetch<unknown>('/documents/templates')
  return readItems(payload)
    .map(normalizeTemplate)
    .filter((template): template is PrintTemplateDto => template !== null)
    .sort((left, right) => left.code.localeCompare(right.code, 'ru'))
}

/** POST /documents — выпуск документа (снимок + файл). */
export async function createDocument(input: CreateDocumentInput): Promise<PrintDocumentDto> {
  const payload = await apiFetch<unknown>('/documents', {
    method: 'POST',
    json: {
      templateCode: input.templateCode,
      entityType: input.entityType,
      ...(input.entityId ? { entityId: input.entityId } : {}),
      format: input.format,
      ...(input.params ? { params: input.params } : {}),
    },
  })
  const document = normalizeDocument(readNested(payload, 'document'))
  if (!document) {
    throw new Error('Сервер вернул неожиданный ответ по документу.')
  }
  return document
}

/** GET /documents?entityType=&entityId=&limit= — список выпусков. */
export async function listDocuments(params: DocumentListParams = {}): Promise<PrintDocumentDto[]> {
  const query = new URLSearchParams()
  if (params.entityType) query.set('entityType', params.entityType)
  if (params.entityId) query.set('entityId', params.entityId)
  query.set('limit', String(Math.min(200, Math.max(1, Math.trunc(params.limit ?? 50)))))
  const payload = await apiFetch<unknown>(`/documents?${query.toString()}`)
  return readItems(payload)
    .map(normalizeDocument)
    .filter((document): document is PrintDocumentDto => document !== null)
}

/** GET /documents/:id — метаданные выпуска. */
export async function getDocument(id: string): Promise<PrintDocumentDto> {
  const payload = await apiFetch<unknown>(`/documents/${encodeURIComponent(id)}`)
  const document = normalizeDocument(readNested(payload, 'document'))
  if (!document) {
    throw new Error('Сервер вернул неожиданный ответ по документу.')
  }
  return document
}

/** GET /documents/:id/file — файл (blob) с cookie и Content-Disposition. */
export async function downloadDocumentFile(id: string): Promise<DownloadedFile> {
  return apiDownloadFile(`/documents/${encodeURIComponent(id)}/file`)
}

/** POST /documents/:id/reprint — тот же файл/SHA-256, без пересборки. */
export async function reprintDocument(id: string): Promise<PrintDocumentDto> {
  const payload = await apiFetch<unknown>(`/documents/${encodeURIComponent(id)}/reprint`, { method: 'POST' })
  const document = normalizeDocument(readNested(payload, 'document'))
  if (!document) {
    throw new Error('Сервер вернул неожиданный ответ по повторной печати.')
  }
  return document
}

/** Имя файла по контракту: PA-<code>-<number>.<ext>. */
export function documentFileName(code: string, number: string, format: DocumentFormat): string {
  const safeCode = code.replace(/[^0-9A-Za-z_-]/g, '')
  const safeNumber = number.replace(/[^0-9A-Za-z_-]/g, '')
  return `PA-${safeCode}-${safeNumber || '0'}.${DOCUMENT_EXTENSIONS[format]}`
}

const DOCUMENT_ERROR_HINTS: Record<string, string> = {
  TEMPLATE_NOT_IMPLEMENTED: 'Эта форма ещё не реализована и не выпускается. Каталог честно помечает её статус.',
  FORMAT_NOT_SUPPORTED: 'Этот формат не поддерживается для выбранной формы.',
  RENDER_FAILED: 'Не удалось сформировать файл. Документ сохранён со статусом «ошибка», притворяться успехом нельзя.',
  ENTITY_NOT_FOUND: 'Контекст документа не найден (заказ/приёмка/выдача/возврат).',
  DOCUMENT_NOT_READY: 'Файл документа недоступен: выпуск завершился ошибкой.',
  FORBIDDEN: 'Недостаточно прав для выпуска документов.',
}

export function isTemplateNotImplemented(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error as { code?: string }).code === 'TEMPLATE_NOT_IMPLEMENTED'
}

export function isFormatNotSupported(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error as { code?: string }).code === 'FORMAT_NOT_SUPPORTED'
}

export function isRenderFailed(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error as { code?: string }).code === 'RENDER_FAILED'
}

export function describeDocumentError(error: unknown): string {
  if (error instanceof Error && 'code' in error) {
    const code = (error as { code?: string }).code
    if (code && DOCUMENT_ERROR_HINTS[code]) {
      return DOCUMENT_ERROR_HINTS[code]
    }
  }
  return describeApiError(error)
}
