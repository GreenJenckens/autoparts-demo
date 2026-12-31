/**
 * Клиент секретов интеграций (`PUT/DELETE /settings/integrations/:kind/:id/secret`).
 *
 * Безопасность: значения секретов передаются только в теле запроса и никогда не
 * логируются, не кэшируются и не возвращаются сервером. После сохранения UI знает
 * только факт наличия секрета (`secretConfigured` из `/catalog/suppliers`).
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'

export const INTEGRATION_SECRET_KINDS = ['supplier', 'fapi', 'terminal', 'fiscal'] as const
export type IntegrationSecretKind = (typeof INTEGRATION_SECRET_KINDS)[number]

export interface SaveSecretInput {
  kind: IntegrationSecretKind
  integrationId: string
  secret: Readonly<Record<string, string>>
}

/**
 * PUT /settings/integrations/:kind/:id/secret — upsert зашифрованного секрета.
 * Право: settings:manage (владелец). Ответ 204, значения не возвращаются.
 */
export async function saveIntegrationSecret(input: SaveSecretInput): Promise<void> {
  if (Object.keys(input.secret).length === 0) {
    throw new Error('Секрет не может быть пустым: заполните обязательные поля.')
  }
  await apiFetch<unknown>(
    `/settings/integrations/${input.kind}/${encodeURIComponent(input.integrationId)}/secret`,
    { method: 'PUT', json: { secret: { ...input.secret } } },
  )
}

/** DELETE /settings/integrations/:kind/:id/secret — 204; повторный/чужой → 404. */
export async function deleteIntegrationSecret(kind: IntegrationSecretKind, integrationId: string): Promise<void> {
  await apiFetch<unknown>(`/settings/integrations/${kind}/${encodeURIComponent(integrationId)}/secret`, {
    method: 'DELETE',
  })
}

export function saveSupplierSecret(integrationId: string, secret: Readonly<Record<string, string>>): Promise<void> {
  return saveIntegrationSecret({ kind: 'supplier', integrationId, secret })
}

export function deleteSupplierSecret(integrationId: string): Promise<void> {
  return deleteIntegrationSecret('supplier', integrationId)
}

export function saveFapiSecret(secret: Readonly<Record<string, string>>): Promise<void> {
  return saveIntegrationSecret({ kind: 'fapi', integrationId: 'fapi', secret })
}

export function deleteFapiSecret(): Promise<void> {
  return deleteIntegrationSecret('fapi', 'fapi')
}

/** Код ошибки API или null (без раскрытия значений секрета). */
export function integrationSecretErrorCode(error: unknown): string | null {
  if (error instanceof ApiError) {
    return error.code || null
  }
  return null
}

export function isSecretsKeyMissing(error: unknown): boolean {
  return integrationSecretErrorCode(error) === 'SECRETS_KEY_MISSING'
}

const SECRET_ERROR_HINTS: Record<string, string> = {
  SECRETS_KEY_MISSING:
    'На сервере не настроен ключ шифрования секретов (AUTOPARTS_DEMO_SECRETS_KEY), поэтому сохранение невозможно. Это не ошибка введённых данных — сообщите администратору.',
  FORBIDDEN: 'Недостаточно прав: управлять секретами интеграций может только владелец (settings:manage).',
  NOT_FOUND: 'Секрет интеграции не найден — возможно, он уже удалён. Обновите статусы.',
  VALIDATION_ERROR: 'Сервер отклонил секрет: проверьте поля и размер значений.',
  UNAUTHORIZED: 'Сессия истекла. Войдите снова, чтобы сохранить секрет.',
  CSRF_TOKEN_INVALID: 'Сессия устарела. Обновите страницу и повторите.',
}

/** Человеческое описание ошибки сохранения/удаления секрета; без «успеха» при сбое. */
export function describeIntegrationSecretError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && SECRET_ERROR_HINTS[error.code]) {
      return SECRET_ERROR_HINTS[error.code] ?? error.message
    }
    if (error.status === 403) {
      return SECRET_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    }
    if (error.status === 401) {
      return SECRET_ERROR_HINTS['UNAUTHORIZED'] ?? describeApiError(error)
    }
    if (error.status === 503) {
      return SECRET_ERROR_HINTS['SECRETS_KEY_MISSING'] ?? error.message
    }
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: секрет не сохранён. Проверьте, что API запущен, и повторите.'
  }
  return describeApiError(error)
}
