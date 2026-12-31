/**
 * Клиент почты прайсов (10F2, /api/v1/price-mail/...).
 *
 * Настройки/check/poll/.eml — owner/settings:manage; журнал событий — catalog:read.
 * Реальный IMAP в сборке честно blocked_external («IMAP-драйвер не установлен»):
 * никакого фейкового connected. Почта не активирует версии автоматически.
 */

import { ApiError, ApiUnavailableError, apiDownloadFile, apiFetch, describeApiError, type DownloadedFile } from './api'
import { asArray, asBool, asInt, asRecord, asString, readItems, readNested } from './parse'

export const MAIL_PROVIDERS = ['mail_ru', 'yandex', 'gmail'] as const
export type MailProvider = (typeof MAIL_PROVIDERS)[number]

export const MAIL_EVENT_STATUSES = ['matched', 'ignored', 'error', 'duplicate'] as const
export type MailEventStatus = (typeof MAIL_EVENT_STATUSES)[number]

export const MAX_MAIL_POLL_LIMIT = 50
export const MAX_MAIL_SENDER_FILTERS = 50

export interface MailDriverInfo {
  kind: string
  available: boolean
  reason: string | null
}

export interface MailboxSettingsDto {
  id: string
  provider: MailProvider
  email: string
  enabled: boolean
  senderFilters: string[]
  subjectFilter: string
  filenameFilter: string
  sourceId: string | null
  lastUidValidity: string | null
  lastCheckedAt: string | null
  lastCheckStatus: string
  lastError: string | null
  secretConfigured: boolean
  driver: MailDriverInfo
  updatedAt: string
}

export interface MailCheckResponseDto {
  status: 'connected' | 'error' | 'blocked_external'
  reason: string | null
  uidValidity: string | null
  checkedAt: string
}

export interface MailPollSummaryDto {
  status: 'connected' | 'blocked_external' | 'error'
  reason: string | null
  uidValidity: string | null
  uidValidityChanged: boolean
  processed: number
  matched: number
  ignored: number
  errors: number
  duplicates: number
  emlStored: number
}

export interface MailEventDto {
  id: string
  mailboxId: string
  uidValidity: string
  uid: string
  from: string
  subject: string
  filename: string | null
  receivedAt: string
  status: MailEventStatus
  sourceId: string | null
  fileId: string | null
  hasEml: boolean
  errorMessage: string | null
  createdAt: string
}

export interface MailEventsPageDto {
  items: MailEventDto[]
  total: number
}

export interface SaveMailboxSettingsInput {
  provider: MailProvider
  email: string
  enabled?: boolean
  senderFilters: string[]
  subjectFilter: string
  filenameFilter: string
  sourceId?: string | null
  password?: string
}

export interface MailEventsQuery {
  status?: MailEventStatus
  limit?: number
  offset?: number
}

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function isProvider(value: unknown): value is MailProvider {
  return typeof value === 'string' && (MAIL_PROVIDERS as readonly string[]).includes(value)
}

function isEventStatus(value: unknown): value is MailEventStatus {
  return typeof value === 'string' && (MAIL_EVENT_STATUSES as readonly string[]).includes(value)
}

export function normalizeMailbox(value: unknown): MailboxSettingsDto {
  const record = asRecord(value)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ настроек почты прайсов.')
  const id = asString(record['id'])
  if (!id) throw invalidResponse('Сервер вернул настройки почты без идентификатора.')
  const driver = asRecord(record['driver'])
  return {
    id,
    provider: isProvider(record['provider']) ? record['provider'] : 'mail_ru',
    email: asString(record['email']) ?? '',
    enabled: asBool(record['enabled']),
    senderFilters: asArray(record['senderFilters']).filter((item): item is string => typeof item === 'string'),
    subjectFilter: asString(record['subjectFilter']) ?? '',
    filenameFilter: asString(record['filenameFilter']) ?? '',
    sourceId: asString(record['sourceId']),
    lastUidValidity: asString(record['lastUidValidity']),
    lastCheckedAt: asString(record['lastCheckedAt']),
    lastCheckStatus: asString(record['lastCheckStatus']) ?? 'not_checked',
    lastError: asString(record['lastError']),
    secretConfigured: asBool(record['secretConfigured']),
    driver: {
      kind: asString(driver?.['kind']) ?? 'imap',
      available: asBool(driver?.['available']),
      reason: asString(driver?.['reason']),
    },
    updatedAt: asString(record['updatedAt']) ?? '',
  }
}

function normalizeCheck(payload: unknown): MailCheckResponseDto {
  const record = asRecord(payload)
  const status = record?.['status']
  if (!record || (status !== 'connected' && status !== 'error' && status !== 'blocked_external')) {
    throw invalidResponse('Сервер вернул неожиданный ответ проверки почты.')
  }
  return {
    status,
    reason: asString(record['reason']),
    uidValidity: asString(record['uidValidity']),
    checkedAt: asString(record['checkedAt']) ?? '',
  }
}

function normalizePoll(payload: unknown): MailPollSummaryDto {
  const record = asRecord(payload)
  const status = record?.['status']
  if (!record || (status !== 'connected' && status !== 'blocked_external' && status !== 'error')) {
    throw invalidResponse('Сервер вернул неожиданный ответ poll почты.')
  }
  return {
    status,
    reason: asString(record['reason']),
    uidValidity: asString(record['uidValidity']),
    uidValidityChanged: asBool(record['uidValidityChanged']),
    processed: asInt(record['processed']) ?? 0,
    matched: asInt(record['matched']) ?? 0,
    ignored: asInt(record['ignored']) ?? 0,
    errors: asInt(record['errors']) ?? 0,
    duplicates: asInt(record['duplicates']) ?? 0,
    emlStored: asInt(record['emlStored']) ?? 0,
  }
}

function normalizeEvent(value: unknown): MailEventDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) return null
  return {
    id,
    mailboxId: asString(record['mailboxId']) ?? '',
    uidValidity: asString(record['uidValidity']) ?? '',
    uid: asString(record['uid']) ?? '',
    from: asString(record['from']) ?? '',
    subject: asString(record['subject']) ?? '',
    filename: asString(record['filename']),
    receivedAt: asString(record['receivedAt']) ?? '',
    status: isEventStatus(record['status']) ? record['status'] : 'error',
    sourceId: asString(record['sourceId']),
    fileId: asString(record['fileId']),
    hasEml: asBool(record['hasEml']),
    errorMessage: asString(record['errorMessage']),
    createdAt: asString(record['createdAt']) ?? '',
  }
}

// ── API ────────────────────────────────────────────────────────────────────

/** GET /price-mail/settings — настройки ящика или null, если ещё не настроен. */
export async function getMailboxSettings(): Promise<MailboxSettingsDto | null> {
  const payload = await apiFetch<unknown>('/price-mail/settings')
  const mailbox = asRecord(payload)?.['mailbox']
  return mailbox === null || mailbox === undefined ? null : normalizeMailbox(mailbox)
}

/** PUT /price-mail/settings — пароль write-only; без поля пароль не меняется. */
export async function saveMailboxSettings(input: SaveMailboxSettingsInput): Promise<MailboxSettingsDto> {
  const payload = await apiFetch<unknown>('/price-mail/settings', {
    method: 'PUT',
    json: {
      provider: input.provider,
      email: input.email,
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      senderFilters: input.senderFilters,
      subjectFilter: input.subjectFilter,
      filenameFilter: input.filenameFilter,
      ...(input.sourceId !== undefined ? { sourceId: input.sourceId } : {}),
      ...(input.password !== undefined ? { password: input.password } : {}),
    },
  })
  const mailbox = readNested(payload, 'mailbox')
  if (!mailbox) throw invalidResponse('Сервер вернул неожиданный ответ сохранения почты.')
  return normalizeMailbox(mailbox)
}

/** DELETE /price-mail/settings/secret — 204; пароль удаляется, ящик остаётся. */
export async function deleteMailboxPassword(): Promise<void> {
  await apiFetch<unknown>('/price-mail/settings/secret', { method: 'DELETE' })
}

/** POST /price-mail/check — read-only проверка; реальный IMAP может быть blocked_external. */
export async function checkMailbox(): Promise<MailCheckResponseDto> {
  return normalizeCheck(await apiFetch<unknown>('/price-mail/check', { method: 'POST' }))
}

/** POST /price-mail/poll — ручной read-only poll (limit 1..50). */
export async function pollMailbox(limit?: number): Promise<MailPollSummaryDto> {
  return normalizePoll(
    await apiFetch<unknown>('/price-mail/poll', {
      method: 'POST',
      json: { ...(limit !== undefined ? { limit } : {}) },
    }),
  )
}

/** GET /price-mail/events — журнал писем (status/limit/offset). */
export async function listMailEvents(query: MailEventsQuery = {}): Promise<MailEventsPageDto> {
  const params = new URLSearchParams()
  if (query.status) params.set('status', query.status)
  params.set('limit', String(Math.min(100, Math.max(1, Math.trunc(query.limit ?? 20)))))
  params.set('offset', String(Math.max(0, Math.trunc(query.offset ?? 0))))
  const payload = await apiFetch<unknown>(`/price-mail/events?${params.toString()}`)
  const record = asRecord(payload)
  return {
    items: asArray(record?.['items'])
      .map(normalizeEvent)
      .filter((event): event is MailEventDto => event !== null),
    total: asInt(record?.['total']) ?? 0,
  }
}

/** GET /price-mail/events/:id/eml — исходное письмо (owner-only; Content-Disposition). */
export async function downloadMailEventEml(eventId: string): Promise<DownloadedFile> {
  return apiDownloadFile(`/price-mail/events/${encodeURIComponent(eventId)}/eml`)
}

// ── ошибки ─────────────────────────────────────────────────────────────────

const MAIL_ERROR_HINTS: Record<string, string> = {
  MAILBOX_PASSWORD_MISSING: 'Пароль приложения не сохранён: сохраните его в настройках почты прайсов.',
  SECRETS_KEY_MISSING:
    'На сервере не настроен ключ шифрования секретов (AUTOPARTS_DEMO_SECRETS_KEY) — пароль сохранить нельзя.',
  FORBIDDEN: 'Недостаточно прав: почта прайсов доступна владельцу (settings:manage).',
  VALIDATION_ERROR: 'Сервер отклонил настройки: проверьте email, фильтры и источник.',
  NOT_FOUND: 'Ящик или письмо не найдены.',
}

export function describePriceMailError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && MAIL_ERROR_HINTS[error.code]) return MAIL_ERROR_HINTS[error.code] ?? error.message
    if (error.status === 403) return MAIL_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    if (error.status === 503) return MAIL_ERROR_HINTS['SECRETS_KEY_MISSING'] ?? describeApiError(error)
    if (error.status === 409) return MAIL_ERROR_HINTS['MAILBOX_PASSWORD_MISSING'] ?? error.message
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: действие с почтой прайсов не выполнено. Проверьте API и повторите.'
  }
  return describeApiError(error)
}

export function isMailboxPasswordMissing(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'MAILBOX_PASSWORD_MISSING'
}
