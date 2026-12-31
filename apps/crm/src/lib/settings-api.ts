/**
 * Клиент настроек: профиль, пароль, сессии, API-ключи, статусы интеграций.
 *
 * Контракт среза 5 §3.2, §3.4, §3.8, §4.1. Секреты (сырой API-ключ) показываются
 * один раз — вызывающий код обязан не сохранять их в кэш/логи.
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { listSuppliers, type SupplierDto } from './catalog-api'
import { asArray, asBool, asInt, asRecord, asString, readItems, readNested } from './parse'
import type { ApiKeyDto, IntegrationView, SessionDto } from './settings-model'
import {
  FAPI_STATIC_VIEW,
  providerIntegrationView,
  supplierIntegrationViews,
} from './settings-model'

// ── сессии ─────────────────────────────────────────────────────────────────

export function normalizeSession(value: unknown): SessionDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    return null
  }
  return {
    id,
    createdAt: asString(record['createdAt']),
    expiresAt: asString(record['expiresAt']),
    ip: asString(record['ip']),
    userAgent: asString(record['userAgent']),
    current: asBool(record['current']),
  }
}

/** GET /auth/sessions — только свои сессии, свежие сверху (порядок даёт сервер). */
export async function listSessions(): Promise<SessionDto[]> {
  const payload = await apiFetch<unknown>('/auth/sessions')
  return readItems(payload)
    .map(normalizeSession)
    .filter((session): session is SessionDto => session !== null)
}

/** DELETE /auth/sessions/:id — отзыв своей сессии (чужой id → 404). */
export async function revokeSession(id: string): Promise<void> {
  await apiFetch<unknown>(`/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/** POST /auth/sessions/revoke-others — отзыв всех, кроме текущей. */
export async function revokeOtherSessions(): Promise<number> {
  const payload = await apiFetch<unknown>('/auth/sessions/revoke-others', { method: 'POST' })
  const record = asRecord(payload)
  return asInt(record?.['revoked']) ?? 0
}

// ── профиль и пароль ───────────────────────────────────────────────────────

export interface ProfilePatch {
  name?: string
  email?: string
  currentPassword?: string
}

export interface ProfileUserDto {
  id: string
  name: string
  email: string
}

/** PATCH /auth/profile — имя свободно, email только с текущим паролем. */
export async function updateProfile(patch: ProfilePatch): Promise<ProfileUserDto> {
  const payload = await apiFetch<unknown>('/auth/profile', {
    method: 'PATCH',
    json: {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.email !== undefined ? { email: patch.email } : {}),
      ...(patch.currentPassword !== undefined ? { currentPassword: patch.currentPassword } : {}),
    },
  })
  const user = readNested(payload, 'user')
  const id = user ? asString(user['id']) : null
  const name = user ? asString(user['name']) : null
  const email = user ? asString(user['email']) : null
  if (!id || !name || !email) {
    throw new ApiError({
      code: 'INVALID_RESPONSE',
      message: 'Сервер вернул неожиданный ответ по профилю.',
      status: 200,
    })
  }
  return { id, name, email }
}

/** PATCH /auth/password — смена пароля; остальные сессии отзываются сервером. */
export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await apiFetch<unknown>('/auth/password', {
    method: 'PATCH',
    json: { currentPassword, newPassword },
  })
}

// ── API-ключи ──────────────────────────────────────────────────────────────

export function normalizeApiKey(value: unknown): ApiKeyDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const name = record ? asString(record['name']) : null
  if (!record || !id || !name) {
    return null
  }
  return {
    id,
    name,
    prefix: asString(record['prefix']) ?? '',
    scopes: asArray(record['scopes']).filter((scope): scope is string => typeof scope === 'string'),
    createdAt: asString(record['createdAt']),
    lastUsedAt: asString(record['lastUsedAt']),
    revokedAt: asString(record['revokedAt']),
  }
}

/** GET /settings/api-keys — список без секретов (только префикс). */
export async function listApiKeys(): Promise<ApiKeyDto[]> {
  const payload = await apiFetch<unknown>('/settings/api-keys')
  return readItems(payload)
    .map(normalizeApiKey)
    .filter((key): key is ApiKeyDto => key !== null)
}

export interface CreatedApiKey {
  apiKey: ApiKeyDto
  /** Сырой ключ `pa_<prefix>_<32 hex>` — показывается один раз, в кэш не кладём. */
  rawKey: string
}

/** POST /settings/api-keys — создание; сервер возвращает сырой ключ ровно один раз. */
export async function createApiKey(name: string): Promise<CreatedApiKey> {
  const payload = await apiFetch<unknown>('/settings/api-keys', {
    method: 'POST',
    json: { name: name.trim() },
  })
  const record = asRecord(payload)
  if (!record) {
    throw new ApiError({
      code: 'INVALID_RESPONSE',
      message: 'Сервер вернул неожиданный ответ по API-ключу.',
      status: 200,
    })
  }
  const rawKey = asString(record['key'])
  const apiKey = normalizeApiKey(record['apiKey'] ?? record['keyRecord'])
  if (!rawKey || !apiKey) {
    throw new ApiError({
      code: 'INVALID_RESPONSE',
      message: 'Сервер не вернул созданный API-ключ. Ключ не показывается повторно — создайте новый.',
      status: 200,
    })
  }
  return { apiKey, rawKey }
}

/** DELETE /settings/api-keys/:id — отзыв; повторный/чужой → 404. */
export async function revokeApiKey(id: string): Promise<void> {
  await apiFetch<unknown>(`/settings/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

// ── интеграции ─────────────────────────────────────────────────────────────

export interface ProviderStatusDto {
  status: string
  provider: string
  reason?: string
  missing: string[]
}

function normalizeProviderStatus(value: unknown): ProviderStatusDto | null {
  const record = asRecord(value)
  if (!record) {
    return null
  }
  const status = asString(record['status'])
  if (!status) {
    return null
  }
  return {
    status,
    provider: asString(record['provider']) ?? '',
    ...(asString(record['reason']) ? { reason: asString(record['reason']) ?? undefined } : {}),
    missing: asArray(record['missing']).filter((item): item is string => typeof item === 'string'),
  }
}

/** GET /terminal/status — реальный статус терминала (без ключей — blocked_external). */
export async function getTerminalStatus(): Promise<ProviderStatusDto | null> {
  return normalizeProviderStatus(await apiFetch<unknown>('/terminal/status'))
}

/** GET /fiscal/status — реальный статус фискального контура КОМТЕТ. */
export async function getFiscalStatus(): Promise<ProviderStatusDto | null> {
  return normalizeProviderStatus(await apiFetch<unknown>('/fiscal/status'))
}

export interface IntegrationsSnapshot {
  views: IntegrationView[]
  /** Ошибки источников: UI показывает их рядом, не выдавая unknown за «подключено». */
  errors: string[]
}

/**
 * Собирает статусы: 8 поставщиков (`/catalog/suppliers`), терминал, КОМТЕТ.
 * FAPI отдельного статус-эндпоинта не имеет — честная статическая запись.
 * Частичный сбой не скрывается: остальные статусы показываются как есть.
 */
export async function loadIntegrations(): Promise<IntegrationsSnapshot> {
  const errors: string[] = []

  const [suppliersResult, terminalResult, fiscalResult] = await Promise.allSettled([
    listSuppliers(),
    getTerminalStatus(),
    getFiscalStatus(),
  ])

  let supplierViews: IntegrationView[]
  if (suppliersResult.status === 'fulfilled') {
    supplierViews = supplierIntegrationViews(suppliersResult.value)
  } else {
    errors.push(`Статусы поставщиков: ${describeSettingsError(suppliersResult.reason)}`)
    supplierViews = supplierIntegrationViews([] as SupplierDto[])
  }

  const terminalView =
    terminalResult.status === 'fulfilled'
      ? providerIntegrationView('terminal', terminalResult.value)
      : providerIntegrationView('terminal', null)
  if (terminalResult.status === 'rejected') {
    errors.push(`Терминал: ${describeSettingsError(terminalResult.reason)}`)
  }

  const fiscalView =
    fiscalResult.status === 'fulfilled'
      ? providerIntegrationView('fiscal', fiscalResult.value)
      : providerIntegrationView('fiscal', null)
  if (fiscalResult.status === 'rejected') {
    errors.push(`КОМТЕТ: ${describeSettingsError(fiscalResult.reason)}`)
  }

  return {
    views: [...supplierViews, FAPI_STATIC_VIEW, terminalView, fiscalView],
    errors,
  }
}

// ── ошибки ─────────────────────────────────────────────────────────────────

const SETTINGS_ERROR_HINTS: Record<string, string> = {
  VALIDATION_ERROR: 'Проверьте введённые данные: сервер отклонил значение.',
  CONFLICT: 'Этот email уже занят другим сотрудником.',
  VERSION_CONFLICT: 'Данные уже изменены. Обновите и повторите.',
  INVITE_INVALID: 'Приглашение недействительно: ссылка истекла или уже использована.',
  RESET_INVALID: 'Ссылка сброса недействительна: истекла или уже использована.',
  FORBIDDEN: 'Недостаточно прав для этого действия.',
  NOT_FOUND: 'Запись не найдена или относится к другой компании.',
  SESSION_NOT_FOUND: 'Сессия уже завершена.',
  CANNOT_REVOKE_CURRENT: 'Нельзя отозвать текущую сессию — используйте «Выйти».',
}

/** Человеческое описание ошибок настроек/профиля/ключей; без «успеха» при ошибке. */
export function describeSettingsError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && SETTINGS_ERROR_HINTS[error.code]) {
      return SETTINGS_ERROR_HINTS[error.code] ?? error.message
    }
    if (error.status === 409) {
      return SETTINGS_ERROR_HINTS['CONFLICT'] ?? describeApiError(error)
    }
    if (error.status === 403) {
      return SETTINGS_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    }
    if (error.status === 401) {
      return 'Текущий пароль неверен или сессия истекла. Войдите снова.'
    }
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: действие не выполнено. Проверьте, что API запущен, и повторите.'
  }
  return describeApiError(error)
}
