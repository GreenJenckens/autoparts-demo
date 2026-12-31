/**
 * Клиент фискального контура КОМТЕТ (10B2a).
 *
 * Контракт: docs/contracts/finance-contract.md §10B2a.
 * - GET/PUT `/settings/fiscal/komtet` — настройки с optimistic version.
 * - POST `/settings/fiscal/check` — read-only проверка доступа (без отправки чеков).
 * - POST `/fiscal/preview` — предпросмотр чека, без записи в fiscal_receipts и без сети.
 * - Секрет shopId/secretKey/queueId — через `/settings/integrations/fiscal/komtet/secret`.
 *
 * Отправка чеков и журнал (`/fiscal/receipts`) — 10B2b; в этой волне UI честно
 * показывает disabled-кнопки и «журнал появится после 10B2b», без фейкового успеха.
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asArray, asBool, asInt, asRecord, asString } from './parse'

export const KOMTET_VAT_RATES = ['no', '0', '5', '7', '10', '20', '22', '105', '107', '110', '120', '122'] as const
export type KomtetVat = (typeof KOMTET_VAT_RATES)[number]

export const KOMTET_SNO_VALUES = [0, 1, 2, 4, 5] as const
export type KomtetSno = (typeof KOMTET_SNO_VALUES)[number]

export const FISCAL_RESPONSIBILITIES = ['unset', 'crm', 'external'] as const
export type FiscalResponsibility = (typeof FISCAL_RESPONSIBILITIES)[number]

export const KOMTET_PURPOSES = ['payment', 'settlement'] as const
export type KomtetPurpose = (typeof KOMTET_PURPOSES)[number]

export const KOMTET_RECEIPT_PAYMENT_METHODS = ['full_payment', 'pre_payment_full', 'pre_payment_part'] as const
export type KomtetReceiptPaymentMethod = (typeof KOMTET_RECEIPT_PAYMENT_METHODS)[number]

export interface FiscalSettingsDto {
  enabled: boolean
  paymentAddress: string | null
  companyInn: string | null
  sno: KomtetSno | null
  defaultVat: KomtetVat | null
  fiscalResponsibility: FiscalResponsibility
  version: number
  lastCheckedAt: string | null
  lastCheckStatus: 'ready' | 'error' | 'blocked_external' | null
  lastCheckError: string | null
  secretConfigured: boolean
  updatedAt: string | null
}

export interface FiscalSettingsSaveInput {
  expectedVersion: number
  enabled?: boolean
  paymentAddress?: string | null
  companyInn?: string | null
  sno?: KomtetSno | null
  defaultVat?: KomtetVat | null
  fiscalResponsibility?: FiscalResponsibility
}

export interface FiscalCheckResultDto {
  provider: string
  status: 'ready' | 'error' | 'blocked_external'
  at: string
  queueId?: string
  reason?: string
  missing?: string[]
  errorCode?: string
  httpStatus?: number
}

export interface FiscalPreviewLineDto {
  orderLineId: string
  name: string
  article: string
  brand: string
  qty: number
  priceKopecks: number
  totalKopecks: number
  vat: KomtetVat
  paymentMethod: KomtetReceiptPaymentMethod
  paymentObject: string
}

export interface FiscalPreviewPaymentDto {
  type: 'cash' | 'card'
  amountKopecks: number
  sourceMethod: string
}

export interface FiscalPreviewCompanyDto {
  paymentAddress: string
  inn: string
  sno: KomtetSno | null
}

export interface FiscalPreviewRecipientDto {
  email: string | null
  phone: string | null
}

export interface FiscalPreviewDto {
  previewVersion: 1
  previewHash: string
  purpose: KomtetPurpose
  paymentMethod: KomtetReceiptPaymentMethod
  currency: string
  totalKopecks: number
  lines: FiscalPreviewLineDto[]
  payments: FiscalPreviewPaymentDto[]
  company: FiscalPreviewCompanyDto
  recipient: FiscalPreviewRecipientDto
  print: boolean
  canSend: boolean
  issues: string[]
  warnings: string[]
}

export interface FiscalPreviewResponseDto {
  preview: FiscalPreviewDto
  previewHash: string
  canSend: boolean
  issues: string[]
  warnings: string[]
}

export interface FiscalPreviewInput {
  orderId: string
  purpose: KomtetPurpose
  paymentMethod: KomtetReceiptPaymentMethod
  allocations?: { orderLineId: string; amountKopecks: number }[]
  recipient?: { email?: string | null; phone?: string | null }
  print: boolean
  vat?: KomtetVat
}

export const FISCAL_RECEIPT_STATUSES = [
  'pending',
  'queued',
  'succeeded',
  'failed',
  'unknown',
  'blocked_external',
] as const
export type FiscalReceiptStatus = (typeof FISCAL_RECEIPT_STATUSES)[number]

export interface FiscalReceiptDto {
  id: string
  requestId: string
  orderId: string | null
  paymentId: string | null
  refundId: string | null
  kind: string
  purpose: string | null
  amountKopecks: number
  status: FiscalReceiptStatus
  taskId: string | null
  providerState: string | null
  previewHash: string | null
  fiscalDocNo: string | null
  fiscalData: Record<string, unknown> | null
  preview: Record<string, unknown> | null
  errorMessage: string | null
  dispatchedAt: string | null
  lastSyncedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface FiscalReceiptsPageDto {
  items: FiscalReceiptDto[]
  total: number
}

export interface FiscalReceiptsListParams {
  orderId?: string
  status?: FiscalReceiptStatus
  limit?: number
  offset?: number
}

export interface CreateFiscalReceiptInput {
  orderId: string
  requestId: string
  previewHash: string
  purpose: KomtetPurpose
  paymentMethod: KomtetReceiptPaymentMethod
  allocations?: { orderLineId: string; amountKopecks: number }[]
  recipient?: { email?: string | null; phone?: string | null }
  print: boolean
  vat?: KomtetVat
  paymentId?: string
  refundId?: string
}

/** Отправка/журнал 10B2b реализованы: эндпоинты `/fiscal/receipts*` доступны. */
export const FISCAL_RECEIPTS_ENDPOINT_AVAILABLE = true

// ── нормализация ───────────────────────────────────────────────────────────

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function isVat(value: unknown): value is KomtetVat {
  return typeof value === 'string' && (KOMTET_VAT_RATES as readonly string[]).includes(value)
}

function isSno(value: unknown): value is KomtetSno {
  return typeof value === 'number' && (KOMTET_SNO_VALUES as readonly number[]).includes(value)
}

function isResponsibility(value: unknown): value is FiscalResponsibility {
  return typeof value === 'string' && (FISCAL_RESPONSIBILITIES as readonly string[]).includes(value)
}

function isPurpose(value: unknown): value is KomtetPurpose {
  return typeof value === 'string' && (KOMTET_PURPOSES as readonly string[]).includes(value)
}

function isReceiptPaymentMethod(value: unknown): value is KomtetReceiptPaymentMethod {
  return (
    typeof value === 'string' && (KOMTET_RECEIPT_PAYMENT_METHODS as readonly string[]).includes(value)
  )
}

export function normalizeFiscalSettings(value: unknown): FiscalSettingsDto {
  const record = asRecord(value)
  if (!record) {
    throw invalidResponse('Сервер вернул неожиданный ответ по настройкам КОМТЕТ.')
  }
  const lastCheckStatus = record['lastCheckStatus']
  return {
    enabled: asBool(record['enabled']),
    paymentAddress: asString(record['paymentAddress']),
    companyInn: asString(record['companyInn']),
    sno: isSno(record['sno']) ? record['sno'] : null,
    defaultVat: isVat(record['defaultVat']) ? record['defaultVat'] : null,
    fiscalResponsibility: isResponsibility(record['fiscalResponsibility'])
      ? record['fiscalResponsibility']
      : 'unset',
    version: asInt(record['version']) ?? 0,
    lastCheckedAt: asString(record['lastCheckedAt']),
    lastCheckStatus:
      lastCheckStatus === 'ready' || lastCheckStatus === 'error' || lastCheckStatus === 'blocked_external'
        ? lastCheckStatus
        : null,
    lastCheckError: asString(record['lastCheckError']),
    secretConfigured: asBool(record['secretConfigured']),
    updatedAt: asString(record['updatedAt']),
  }
}

function normalizeCheckResult(value: unknown): FiscalCheckResultDto {
  const record = asRecord(value)
  const status = record?.['status']
  if (!record || (status !== 'ready' && status !== 'error' && status !== 'blocked_external')) {
    throw invalidResponse('Сервер вернул неожиданный ответ проверки доступа КОМТЕТ.')
  }
  return {
    provider: asString(record['provider']) ?? 'comitet',
    status,
    at: asString(record['at']) ?? new Date().toISOString(),
    ...(asString(record['queueId']) ? { queueId: asString(record['queueId']) ?? undefined } : {}),
    ...(asString(record['reason']) ? { reason: asString(record['reason']) ?? undefined } : {}),
    ...(asArray(record['missing']).length > 0
      ? { missing: asArray(record['missing']).filter((item): item is string => typeof item === 'string') }
      : {}),
    ...(asString(record['errorCode']) ? { errorCode: asString(record['errorCode']) ?? undefined } : {}),
    ...(asInt(record['httpStatus']) !== undefined ? { httpStatus: asInt(record['httpStatus']) ?? undefined } : {}),
  }
}

function normalizePreviewLine(value: unknown): FiscalPreviewLineDto | null {
  const record = asRecord(value)
  const orderLineId = record ? asString(record['orderLineId']) : null
  if (!record || !orderLineId) return null
  return {
    orderLineId,
    name: asString(record['name']) ?? '',
    article: asString(record['article']) ?? '',
    brand: asString(record['brand']) ?? '',
    qty: asInt(record['qty']) ?? 0,
    priceKopecks: asInt(record['priceKopecks']) ?? 0,
    totalKopecks: asInt(record['totalKopecks']) ?? 0,
    vat: isVat(record['vat']) ? record['vat'] : 'no',
    paymentMethod: isReceiptPaymentMethod(record['paymentMethod'])
      ? record['paymentMethod']
      : 'full_payment',
    paymentObject: asString(record['paymentObject']) ?? 'product',
  }
}

function normalizePreviewPayment(value: unknown): FiscalPreviewPaymentDto | null {
  const record = asRecord(value)
  if (!record) return null
  const type = record['type'] === 'cash' ? 'cash' : 'card'
  const amount = asInt(record['amountKopecks'])
  if (typeof amount !== 'number' || amount < 0) return null
  return { type, amountKopecks: amount, sourceMethod: asString(record['sourceMethod']) ?? 'card' }
}

export function normalizeFiscalPreview(value: unknown): FiscalPreviewDto {
  const record = asRecord(value)
  if (!record) {
    throw invalidResponse('Сервер вернул неожиданный ответ предпросмотра чека.')
  }
  const purpose = isPurpose(record['purpose']) ? record['purpose'] : 'payment'
  const paymentMethod = isReceiptPaymentMethod(record['paymentMethod'])
    ? record['paymentMethod']
    : 'full_payment'
  const company = asRecord(record['company'])
  const recipient = asRecord(record['recipient'])
  const lines = asArray(record['lines'])
    .map(normalizePreviewLine)
    .filter((line): line is FiscalPreviewLineDto => line !== null)
  const payments = asArray(record['payments'])
    .map(normalizePreviewPayment)
    .filter((payment): payment is FiscalPreviewPaymentDto => payment !== null)

  return {
    previewVersion: 1,
    previewHash: asString(record['previewHash']) ?? '',
    purpose,
    paymentMethod,
    currency: asString(record['currency']) ?? 'RUB',
    totalKopecks: asInt(record['totalKopecks']) ?? 0,
    lines,
    payments,
    company: {
      paymentAddress: company ? asString(company['paymentAddress']) ?? '' : '',
      inn: company ? asString(company['inn']) ?? '' : '',
      sno: company && isSno(company['sno']) ? company['sno'] : null,
    },
    recipient: {
      email: recipient ? asString(recipient['email']) : null,
      phone: recipient ? asString(recipient['phone']) : null,
    },
    print: asBool(record['print']),
    canSend: asBool(record['canSend']),
    issues: asArray(record['issues']).filter((item): item is string => typeof item === 'string'),
    warnings: asArray(record['warnings']).filter((item): item is string => typeof item === 'string'),
  }
}

export function normalizeFiscalPreviewResponse(payload: unknown): FiscalPreviewResponseDto {
  const record = asRecord(payload)
  if (!record) {
    throw invalidResponse('Сервер вернул неожиданный ответ предпросмотра чека.')
  }
  const preview = normalizeFiscalPreview(record['preview'] ?? payload)
  const issues = asArray(record['issues']).filter((item): item is string => typeof item === 'string')
  const warnings = asArray(record['warnings']).filter((item): item is string => typeof item === 'string')
  return {
    preview,
    previewHash: asString(record['previewHash']) ?? preview.previewHash,
    canSend: record['canSend'] === undefined ? preview.canSend : asBool(record['canSend']),
    issues: issues.length > 0 ? issues : preview.issues,
    warnings: warnings.length > 0 ? warnings : preview.warnings,
  }
}

// ── API ────────────────────────────────────────────────────────────────────

/** GET /settings/fiscal/komtet — настройки компании (владелец). */
export async function getFiscalSettings(): Promise<FiscalSettingsDto> {
  const payload = await apiFetch<unknown>('/settings/fiscal/komtet')
  const record = asRecord(payload)
  return normalizeFiscalSettings(record?.['settings'])
}

/** PUT /settings/fiscal/komtet — сохранение с expectedVersion (409 → VERSION_CONFLICT). */
export async function saveFiscalSettings(input: FiscalSettingsSaveInput): Promise<FiscalSettingsDto> {
  const payload = await apiFetch<unknown>('/settings/fiscal/komtet', {
    method: 'PUT',
    json: {
      expectedVersion: input.expectedVersion,
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.paymentAddress !== undefined ? { paymentAddress: input.paymentAddress } : {}),
      ...(input.companyInn !== undefined ? { companyInn: input.companyInn } : {}),
      ...(input.sno !== undefined ? { sno: input.sno } : {}),
      ...(input.defaultVat !== undefined ? { defaultVat: input.defaultVat } : {}),
      ...(input.fiscalResponsibility !== undefined
        ? { fiscalResponsibility: input.fiscalResponsibility }
        : {}),
    },
  })
  const record = asRecord(payload)
  return normalizeFiscalSettings(record?.['settings'])
}

/** POST /settings/fiscal/check — read-only GET очереди; без секрета — blocked_external. */
export async function checkFiscalAccess(): Promise<FiscalCheckResultDto> {
  return normalizeCheckResult(await apiFetch<unknown>('/settings/fiscal/check', { method: 'POST' }))
}

/** POST /fiscal/preview — предпросмотр чека; ничего не отправляет и не пишет. */
export async function previewFiscalReceipt(input: FiscalPreviewInput): Promise<FiscalPreviewResponseDto> {
  const payload = await apiFetch<unknown>('/fiscal/preview', {
    method: 'POST',
    json: {
      orderId: input.orderId,
      purpose: input.purpose,
      paymentMethod: input.paymentMethod,
      ...(input.allocations ? { allocations: input.allocations } : {}),
      ...(input.recipient ? { recipient: input.recipient } : {}),
      print: input.print,
      ...(input.vat ? { vat: input.vat } : {}),
    },
  })
  return normalizeFiscalPreviewResponse(payload)
}

// ── фискальные чеки (10B2b) ────────────────────────────────────────────────

function normalizeReceiptStatus(value: unknown): FiscalReceiptStatus {
  return typeof value === 'string' && (FISCAL_RECEIPT_STATUSES as readonly string[]).includes(value)
    ? (value as FiscalReceiptStatus)
    : 'unknown'
}

function normalizeFiscalReceipt(value: unknown): FiscalReceiptDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const amount = record ? asInt(record['amountKopecks']) : null
  if (!record || !id || amount === null) {
    return null
  }
  const preview = asRecord(record['preview'])
  const fiscalData = asRecord(record['fiscalData'])
  return {
    id,
    requestId: asString(record['requestId']) ?? '',
    orderId: asString(record['orderId']) ?? (preview ? asString(preview['orderId']) : null),
    paymentId: asString(record['paymentId']),
    refundId: asString(record['refundId']),
    kind: asString(record['kind']) ?? 'sale',
    purpose: asString(record['purpose']),
    amountKopecks: amount,
    status: normalizeReceiptStatus(record['status']),
    taskId: asString(record['taskId']),
    providerState: asString(record['providerState']),
    previewHash: asString(record['previewHash']),
    fiscalDocNo: asString(record['fiscalDocNo']),
    fiscalData,
    preview,
    errorMessage: asString(record['errorMessage']),
    dispatchedAt: asString(record['dispatchedAt']),
    lastSyncedAt: asString(record['lastSyncedAt']),
    createdAt: asString(record['createdAt']) ?? '',
    updatedAt: asString(record['updatedAt']) ?? '',
  }
}

function readReceipt(payload: unknown): FiscalReceiptDto {
  const record = asRecord(payload)
  const receipt = normalizeFiscalReceipt(record?.['receipt'] ?? payload)
  if (!receipt) {
    throw invalidResponse('Сервер вернул неожиданный ответ по фискальному чеку.')
  }
  return receipt
}

/** POST /fiscal/receipts — создать чек из подтверждённого previewHash (идемпотентно по requestId). */
export async function createFiscalReceipt(input: CreateFiscalReceiptInput): Promise<FiscalReceiptDto> {
  const payload = await apiFetch<unknown>('/fiscal/receipts', {
    method: 'POST',
    json: {
      orderId: input.orderId,
      requestId: input.requestId,
      previewHash: input.previewHash,
      purpose: input.purpose,
      paymentMethod: input.paymentMethod,
      ...(input.allocations ? { allocations: input.allocations } : {}),
      ...(input.recipient ? { recipient: input.recipient } : {}),
      print: input.print,
      ...(input.vat ? { vat: input.vat } : {}),
      ...(input.paymentId ? { paymentId: input.paymentId } : {}),
      ...(input.refundId ? { refundId: input.refundId } : {}),
    },
  })
  return readReceipt(payload)
}

/** POST /fiscal/receipts/:id/send — отправка pending-чека (unknown не повторяется). */
export async function sendFiscalReceipt(receiptId: string): Promise<FiscalReceiptDto> {
  const payload = await apiFetch<unknown>(`/fiscal/receipts/${encodeURIComponent(receiptId)}/send`, {
    method: 'POST',
  })
  return readReceipt(payload)
}

/** POST /fiscal/receipts/:id/sync — сверка queued/unknown (только чтение в КОМТЕТ). */
export async function syncFiscalReceipt(receiptId: string): Promise<FiscalReceiptDto> {
  const payload = await apiFetch<unknown>(`/fiscal/receipts/${encodeURIComponent(receiptId)}/sync`, {
    method: 'POST',
  })
  return readReceipt(payload)
}

/** GET /fiscal/receipts — журнал с фильтрами orderId/status и пагинацией. */
export async function listFiscalReceipts(params: FiscalReceiptsListParams = {}): Promise<FiscalReceiptsPageDto> {
  const query = new URLSearchParams()
  if (params.orderId) query.set('orderId', params.orderId)
  if (params.status) query.set('status', params.status)
  query.set('limit', String(Math.min(100, Math.max(1, Math.trunc(params.limit ?? 20)))))
  query.set('offset', String(Math.max(0, Math.trunc(params.offset ?? 0))))
  const payload = await apiFetch<unknown>(`/fiscal/receipts?${query.toString()}`)
  const record = asRecord(payload)
  const items = asArray(record?.['items'])
    .map(normalizeFiscalReceipt)
    .filter((receipt): receipt is FiscalReceiptDto => receipt !== null)
  return { items, total: asInt(record?.['total']) ?? items.length }
}

/** GET /fiscal/receipts/:id — один чек с fiscal_data/ошибкой. */
export async function getFiscalReceipt(receiptId: string): Promise<FiscalReceiptDto> {
  return readReceipt(await apiFetch<unknown>(`/fiscal/receipts/${encodeURIComponent(receiptId)}`))
}

// ── ошибки ─────────────────────────────────────────────────────────────────

export function isFiscalNotConfigured(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'FISCAL_NOT_CONFIGURED'
}

export function isPreviewChanged(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'PREVIEW_CHANGED'
}

export function isReceiptUnknownNoRetry(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'RECEIPT_UNKNOWN_NO_RETRY'
}

/** Разбирает серверное сообщение «Фискальный контур не настроен: a; b» на пункты. */
export function fiscalIssuesFromMessage(message: string): string[] {
  const separator = message.indexOf(':')
  if (separator < 0) return [message]
  const issues = message
    .slice(separator + 1)
    .split(';')
    .map((issue) => issue.trim())
    .filter((issue) => issue.length > 0)
  return issues.length > 0 ? issues : [message]
}

const FISCAL_ERROR_HINTS: Record<string, string> = {
  VERSION_CONFLICT: 'Настройки уже изменены другим пользователем. Нажмите «Обновить данные» и повторите.',
  SECRETS_KEY_MISSING:
    'На сервере не настроен ключ шифрования секретов (AUTOPARTS_DEMO_SECRETS_KEY) — сохранить секрет КОМТЕТ невозможно.',
  FORBIDDEN: 'Недостаточно прав: настройки КОМТЕТ доступны владельцу (settings:manage), чеки — orders:payment.',
  VALIDATION_ERROR: 'Сервер отклонил данные: проверьте поля и повторите.',
  NOT_FOUND: 'Заказ, настройки или чек не найдены.',
  PREVIEW_CHANGED:
    'Данные чека изменились после предпросмотра. Обновите предпросмотр и создайте чек заново — старый previewHash больше не действителен.',
  FISCAL_NOT_CONFIGURED:
    'Фискальный контур не настроен: включите его, заполните реквизиты и сохраните секрет КОМТЕТ в Настройки → Интеграции.',
  RECEIPT_UNKNOWN_NO_RETRY:
    'Исход отправки чека неизвестен: автоматический повтор запрещён. Сверьте чек по исходному документу в кабинете КОМТЕТ.',
  RECEIPT_ALREADY_SENT: 'Чек уже отправлен в КОМТЕТ — повторная отправка не требуется.',
  RECEIPT_ALREADY_DISPATCHED: 'Чек уже был отправлен: повторный POST запрещён.',
  RECEIPT_NOT_SENDABLE: 'Отправить можно только чек в статусе «ожидает отправки».',
  RECEIPT_NOT_SENT: 'Чек ещё не отправлен — сверить нечего.',
  RECEIPT_NOT_SYNCABLE: 'Сверка доступна только для чеков в статусе «в очереди» или «результат неизвестен».',
  RECEIPT_PREVIEW_MISSING: 'У чека отсутствует снимок предпросмотра — создать заново нельзя.',
  FISCAL_DOC_MISSING: 'КОМТЕТ сообщил об успехе без номера фискального документа: чек не признан фискализированным.',
  FISCAL_AMOUNT_MISMATCH: 'Сумма в ответе КОМТЕТ не совпадает с суммой чека: результат не принят.',
  RECEIPT_SEND_UNKNOWN: 'Исход отправки неизвестен — проверьте чек в кабинете КОМТЕТ, автоповтор запрещён.',
}

/** Человеческое описание ошибок КОМТЕТ; без «успеха» при сбое и без секретов. */
export function describeFiscalError(error: unknown): string {
  if (error instanceof ApiError) {
    const hint = FISCAL_ERROR_HINTS[error.code]
    if (hint) return hint
    if (error.status === 403) return FISCAL_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    if (error.status === 503) return FISCAL_ERROR_HINTS['SECRETS_KEY_MISSING'] ?? describeApiError(error)
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: действие не выполнено. Проверьте, что API запущен, и повторите.'
  }
  return describeApiError(error)
}
