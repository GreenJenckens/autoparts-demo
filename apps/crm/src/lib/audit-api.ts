/**
 * Клиент журнала аудита (`GET /api/v1/audit`, право `audit:read` — только владелец).
 *
 * Контракт среза 5 §3.5: фильтры `action`, `entity`, `entityId`, `actorUserId`,
 * `from`, `to`, непрозрачный курсор, `limit` 1..200 (по умолчанию 50),
 * сортировка `createdAt desc, id desc`, ответ `{ items, nextCursor }`.
 * Чтение не создаёт и не меняет записи.
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asRecord, asString, readItems } from './parse'
import type { AuditActorDto, AuditFilters, AuditItemDto } from './audit-model'

const MAX_LIMIT = 200

export interface AuditPageParams {
  filters: AuditFilters
  cursor?: string | null
  limit?: number
}

export interface AuditPage {
  items: AuditItemDto[]
  nextCursor: string | null
}

export function normalizeAuditItem(value: unknown): AuditItemDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const action = record ? asString(record['action']) : null
  const entity = record ? asString(record['entity']) : null
  if (!record || !id || !action || !entity) {
    return null
  }

  const actorRecord = asRecord(record['actor'])
  const actorId = actorRecord ? asString(actorRecord['id']) : null
  const actor: AuditActorDto | null = actorRecord && actorId
    ? {
        id: actorId,
        name: asString(actorRecord['name']) ?? 'Сотрудник',
        email: asString(actorRecord['email']) ?? '',
      }
    : null

  const metadataRecord = asRecord(record['metadata'])

  return {
    id,
    createdAt: asString(record['createdAt']),
    action,
    entity,
    entityId: asString(record['entityId']),
    actor,
    metadata: metadataRecord,
  }
}

/** Строка запроса аудита: пустые фильтры не отправляются. */
export function buildAuditQuery(params: AuditPageParams): string {
  const query = new URLSearchParams()
  const { filters } = params
  if (filters.action) query.set('action', filters.action)
  if (filters.entity) query.set('entity', filters.entity)
  if (filters.actorUserId) query.set('actorUserId', filters.actorUserId)
  if (filters.from) query.set('from', filters.from)
  if (filters.to) query.set('to', filters.to)
  if (params.cursor) query.set('cursor', params.cursor)
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(params.limit ?? 50)))
  query.set('limit', String(limit))
  return query.toString()
}

/** GET /audit — страница журнала + курсор следующей. */
export async function listAuditPage(params: AuditPageParams): Promise<AuditPage> {
  const payload = await apiFetch<unknown>(`/audit?${buildAuditQuery(params)}`)
  const record = asRecord(payload)
  return {
    items: readItems(payload)
      .map(normalizeAuditItem)
      .filter((item): item is AuditItemDto => item !== null),
    nextCursor: record ? asString(record['nextCursor']) : null,
  }
}

const AUDIT_ERROR_HINTS: Record<string, string> = {
  FORBIDDEN: 'Журнал аудита доступен только владельцу компании.',
  VALIDATION_ERROR: 'Проверьте фильтры: сервер отклонил параметры периода.',
  UNAUTHORIZED: 'Требуется вход в систему.',
}

/** Ошибка аудита: 403 объясняется честно, без «пустого журнала» вместо отказа. */
export function describeAuditError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) {
      return AUDIT_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    }
    if (error.code && AUDIT_ERROR_HINTS[error.code]) {
      return AUDIT_ERROR_HINTS[error.code] ?? error.message
    }
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: журнал аудита не загружен. Проверьте, что API запущен.'
  }
  return describeApiError(error)
}

/** 403 — отдельное состояние экрана (не пустой список и не ошибка сети). */
export function isAuditForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403
}
