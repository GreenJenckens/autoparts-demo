/**
 * Клиент фото-сервера (10I1, /api/v1/settings/photos).
 *
 * Owner/settings:manage. API-ключ write-only (secretConfigured, значение не отдаётся);
 * фото отдаются только через приватный прокси CRM (publishable=false), не публичный URL.
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asBool, asRecord, asString } from './parse'

export const PHOTO_CHECK_STATUSES = ['not_checked', 'connected', 'blocked_external', 'error'] as const
export type PhotoCheckStatus = (typeof PHOTO_CHECK_STATUSES)[number]

export interface PhotoSettingsDto {
  enabled: boolean
  url: string | null
  secretConfigured: boolean
  lastCheckStatus: string
  lastCheckAt: string | null
  lastError: string | null
  /** Серверный opt-in http/private origin (UI валидирует форму). */
  allowPrivateOrigin: boolean
}

export interface PhotoCheckResultDto {
  status: 'connected' | 'blocked_external' | 'error'
  reason: string
  checkedAt: string
  allowPrivateOrigin: boolean
}

export interface SavePhotoSettingsInput {
  enabled: boolean
  url: string | null
  apiKey?: string
}

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

export function normalizePhotoSettings(value: unknown): PhotoSettingsDto {
  const record = asRecord(value)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ настроек фото-сервера.')
  return {
    enabled: asBool(record['enabled']),
    url: asString(record['url']),
    secretConfigured: asBool(record['secretConfigured']),
    lastCheckStatus: asString(record['lastCheckStatus']) ?? 'not_checked',
    lastCheckAt: asString(record['lastCheckAt']),
    lastError: asString(record['lastError']),
    allowPrivateOrigin: asBool(record['allowPrivateOrigin']),
  }
}

/** GET /settings/photos */
export async function getPhotoSettings(): Promise<PhotoSettingsDto> {
  return normalizePhotoSettings(asRecord(await apiFetch<unknown>('/settings/photos'))?.['settings'])
}

/** PUT /settings/photos — ключ пишется только если передан, пустое поле = не менять. */
export async function savePhotoSettings(input: SavePhotoSettingsInput): Promise<PhotoSettingsDto> {
  return normalizePhotoSettings(
    asRecord(
      await apiFetch<unknown>('/settings/photos', {
        method: 'PUT',
        json: {
          enabled: input.enabled,
          url: input.url,
          ...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
        },
      }),
    )?.['settings'],
  )
}

/** DELETE /settings/photos/secret — 204; настройки/URL остаются. */
export async function deletePhotoApiKey(): Promise<void> {
  await apiFetch<unknown>('/settings/photos/secret', { method: 'DELETE' })
}

/** POST /settings/photos/check — connected/blocked_external/error + reason. */
export async function checkPhotoSettings(): Promise<PhotoCheckResultDto> {
  const record = asRecord(await apiFetch<unknown>('/settings/photos/check', { method: 'POST' }))
  const status = record?.['status']
  if (!record || (status !== 'connected' && status !== 'blocked_external' && status !== 'error')) {
    throw invalidResponse('Сервер вернул неожиданный ответ проверки фото-сервера.')
  }
  return {
    status,
    reason: asString(record['reason']) ?? '',
    checkedAt: asString(record['checkedAt']) ?? '',
    allowPrivateOrigin: asBool(record['allowPrivateOrigin']),
  }
}

// ── ошибки ─────────────────────────────────────────────────────────────────

const PHOTO_ERROR_HINTS: Record<string, string> = {
  VALIDATION_ERROR: 'Проверьте URL: публичный HTTPS-origin (или http/private origin, если включён PHOTO_LIBRARY_ALLOW_PRIVATE_ORIGIN) без пути/query/учётных данных.',
  SECRETS_KEY_MISSING: 'На сервере не настроен AUTOPARTS_DEMO_SECRETS_KEY — API-ключ фото-сервера сохранить нельзя.',
  FORBIDDEN: 'Настройки фото-сервера доступны только владельцу (settings:manage).',
  PHOTO_LIBRARY_NOT_CONFIGURED: 'Фото-сервер не подключён: укажите URL и сохраните API-ключ.',
  NOT_FOUND: 'Настройки фото-сервера не найдены.',
}

export function describePhotoError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && PHOTO_ERROR_HINTS[error.code]) return PHOTO_ERROR_HINTS[error.code] ?? error.message
    if (error.status === 403) return PHOTO_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    if (error.status === 503) return PHOTO_ERROR_HINTS['SECRETS_KEY_MISSING'] ?? describeApiError(error)
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: действие с фото-сервером не выполнено. Проверьте API и повторите.'
  }
  return describeApiError(error)
}
