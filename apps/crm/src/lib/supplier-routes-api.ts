/**
 * Клиент маршрутов поставщиков (10E, /api/v1/catalog/...).
 *
 * Чтение — catalog:read; создание/изменение/копирование/архив/удаление/импорт —
 * settings:manage (владелец). Изменения version-based: 409 CONFLICT → обновить список.
 * Маршруты меняют представление предложений (displayName/цвет/срок), но не исходные данные.
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asArray, asBool, asInt, asRecord, asString, readItems, readNested } from './parse'

export const SUPPLIER_ROUTE_DELIVERY_MODES = ['supplier', 'fixed', 'add', 'text'] as const
export type SupplierRouteDeliveryMode = (typeof SUPPLIER_ROUTE_DELIVERY_MODES)[number]

export interface SupplierRouteLiteralFilter {
  include: string[]
  exclude: string[]
}

export interface SupplierRouteFilters {
  brands: SupplierRouteLiteralFilter
  articles: SupplierRouteLiteralFilter
  description: SupplierRouteLiteralFilter
  purchasePrice: { from: number | null; to: number | null }
  sourceMinHours: { from: number | null; to: number | null }
}

export interface SupplierRouteDelivery {
  mode: SupplierRouteDeliveryMode
  minHours: number | null
  maxHours: number | null
  text: string
}

export interface SupplierRouteDto {
  id: string
  supplierId: string
  code: string | null
  name: string
  enabled: boolean
  priority: number
  warehouseIds: string[]
  filters: SupplierRouteFilters
  color: string | null
  delivery: SupplierRouteDelivery
  archivedAt: string | null
  version: number
  createdAt: string
  updatedAt: string
}

export interface SupplierRouteDraftInput {
  name: string
  code?: string | null
  priority?: number
  enabled?: boolean
  active?: boolean
  warehouseIds?: string[]
  filters?: {
    brands?: Partial<SupplierRouteLiteralFilter>
    articles?: Partial<SupplierRouteLiteralFilter>
    description?: Partial<SupplierRouteLiteralFilter>
    purchasePrice?: { from?: number | null; to?: number | null }
    sourceMinHours?: { from?: number | null; to?: number | null }
  }
  color?: string | null
  delivery?: {
    mode: SupplierRouteDeliveryMode
    minHours?: number | null
    maxHours?: number | null
    text?: string
  }
  deliveryDaysMin?: number
  deliveryDaysMax?: number
  cutoffTime?: string | null
}

export interface SupplierRoutePatchInput extends Partial<SupplierRouteDraftInput> {
  expectedVersion: number
}

export interface BulkRouteFailure {
  index: number
  error: string
}

export interface BulkRouteResult {
  created: number
  failed: BulkRouteFailure[]
  routes: SupplierRouteDto[]
}

export interface CopyRouteInput {
  name?: string
  code?: string | null
  expectedVersion?: number
}

function emptyLiteral(): SupplierRouteLiteralFilter {
  return { include: [], exclude: [] }
}

function normalizeLiteralFilter(value: unknown): SupplierRouteLiteralFilter {
  const record = asRecord(value)
  return {
    include: asArray(record?.['include']).filter((item): item is string => typeof item === 'string'),
    exclude: asArray(record?.['exclude']).filter((item): item is string => typeof item === 'string'),
  }
}

function normalizeFilters(value: unknown): SupplierRouteFilters {
  const record = asRecord(value)
  const price = asRecord(record?.['purchasePrice'])
  const hours = asRecord(record?.['sourceMinHours'])
  return {
    brands: record ? normalizeLiteralFilter(record['brands']) : emptyLiteral(),
    articles: record ? normalizeLiteralFilter(record['articles']) : emptyLiteral(),
    description: record ? normalizeLiteralFilter(record['description']) : emptyLiteral(),
    purchasePrice: { from: asInt(price?.['from']) ?? null, to: asInt(price?.['to']) ?? null },
    sourceMinHours: { from: asInt(hours?.['from']) ?? null, to: asInt(hours?.['to']) ?? null },
  }
}

function normalizeDelivery(value: unknown): SupplierRouteDelivery {
  const record = asRecord(value)
  const mode = record?.['mode']
  return {
    mode:
      typeof mode === 'string' && (SUPPLIER_ROUTE_DELIVERY_MODES as readonly string[]).includes(mode)
        ? (mode as SupplierRouteDeliveryMode)
        : 'supplier',
    minHours: asInt(record?.['minHours']) ?? null,
    maxHours: asInt(record?.['maxHours']) ?? null,
    text: asString(record?.['text']) ?? '',
  }
}

export function normalizeSupplierRoute(value: unknown): SupplierRouteDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const name = record ? asString(record['name']) : null
  if (!record || !id || !name) return null
  return {
    id,
    supplierId: asString(record['supplierId']) ?? '',
    code: asString(record['code']),
    name,
    enabled: asBool(record['enabled']),
    priority: asInt(record['priority']) ?? 0,
    warehouseIds: asArray(record['warehouseIds']).filter((item): item is string => typeof item === 'string'),
    filters: normalizeFilters(record['filters']),
    color: asString(record['color']),
    delivery: normalizeDelivery(record['delivery']),
    archivedAt: asString(record['archivedAt']),
    version: asInt(record['version']) ?? 1,
    createdAt: asString(record['createdAt']) ?? '',
    updatedAt: asString(record['updatedAt']) ?? '',
  }
}

function readRoute(payload: unknown): SupplierRouteDto {
  const route = normalizeSupplierRoute(readNested(payload, 'route'))
  if (!route) {
    throw new ApiError({ code: 'INVALID_RESPONSE', message: 'Сервер вернул неожиданный ответ по маршруту.', status: 200 })
  }
  return route
}

// ── API ────────────────────────────────────────────────────────────────────

/** GET /catalog/suppliers/:id/routes — маршруты поставщика (catalog:read). */
export async function listSupplierRoutes(supplierId: string): Promise<SupplierRouteDto[]> {
  const payload = await apiFetch<unknown>(`/catalog/suppliers/${encodeURIComponent(supplierId)}/routes`)
  return readItems(payload)
    .map(normalizeSupplierRoute)
    .filter((route): route is SupplierRouteDto => route !== null)
}

/** POST /catalog/suppliers/:id/routes — создание маршрута. */
export async function createSupplierRoute(supplierId: string, input: SupplierRouteDraftInput): Promise<SupplierRouteDto> {
  return readRoute(
    await apiFetch<unknown>(`/catalog/suppliers/${encodeURIComponent(supplierId)}/routes`, {
      method: 'POST',
      json: serializeDraft(input),
    }),
  )
}

/** POST /catalog/suppliers/:id/routes/bulk — массовый импорт (лимит 100, частичный отчёт). */
export async function bulkCreateSupplierRoutes(
  supplierId: string,
  items: SupplierRouteDraftInput[],
): Promise<BulkRouteResult> {
  const payload = await apiFetch<unknown>(`/catalog/suppliers/${encodeURIComponent(supplierId)}/routes/bulk`, {
    method: 'POST',
    json: { items: items.map(serializeDraft) },
  })
  const record = asRecord(payload) ?? {}
  return {
    created: asInt(record['created']) ?? 0,
    failed: asArray(record['failed'])
      .map((entry): BulkRouteFailure | null => {
        const row = asRecord(entry)
        const index = row ? asInt(row['index']) : null
        if (!row || index === null) return null
        return { index, error: asString(row['error']) ?? 'Не удалось создать маршрут' }
      })
      .filter((entry): entry is BulkRouteFailure => entry !== null),
    routes: asArray(record['routes'] ?? record['items'])
      .map(normalizeSupplierRoute)
      .filter((route): route is SupplierRouteDto => route !== null),
  }
}

/** PATCH /catalog/routes/:id — изменение с expectedVersion (409 → CONFLICT). */
export async function patchSupplierRoute(routeId: string, input: SupplierRoutePatchInput): Promise<SupplierRouteDto> {
  return readRoute(
    await apiFetch<unknown>(`/catalog/routes/${encodeURIComponent(routeId)}`, {
      method: 'PATCH',
      json: { ...serializeDraft(input), expectedVersion: input.expectedVersion },
    }),
  )
}

/** POST /catalog/routes/:id/copy — копия создаётся выключенной. */
export async function copySupplierRoute(routeId: string, input: CopyRouteInput = {}): Promise<SupplierRouteDto> {
  return readRoute(
    await apiFetch<unknown>(`/catalog/routes/${encodeURIComponent(routeId)}/copy`, {
      method: 'POST',
      json: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      },
    }),
  )
}

/** POST /catalog/routes/:id/archive — архив/восстановление с версией. */
export async function archiveSupplierRoute(
  routeId: string,
  input: { archived: boolean; expectedVersion?: number },
): Promise<SupplierRouteDto> {
  return readRoute(
    await apiFetch<unknown>(`/catalog/routes/${encodeURIComponent(routeId)}/archive`, {
      method: 'POST',
      json: {
        archived: input.archived,
        ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      },
    }),
  )
}

/** DELETE /catalog/routes/:id — 204; маршрут нельзя восстановить. */
export async function deleteSupplierRoute(routeId: string): Promise<void> {
  await apiFetch<unknown>(`/catalog/routes/${encodeURIComponent(routeId)}`, { method: 'DELETE' })
}

function serializeDraft(input: Partial<SupplierRouteDraftInput>): Record<string, unknown> {
  return {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.code !== undefined ? { code: input.code } : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    ...(input.active !== undefined ? { active: input.active } : {}),
    ...(input.warehouseIds !== undefined ? { warehouseIds: input.warehouseIds } : {}),
    ...(input.filters !== undefined ? { filters: input.filters } : {}),
    ...(input.color !== undefined ? { color: input.color } : {}),
    ...(input.delivery !== undefined ? { delivery: input.delivery } : {}),
    ...(input.deliveryDaysMin !== undefined ? { deliveryDaysMin: input.deliveryDaysMin } : {}),
    ...(input.deliveryDaysMax !== undefined ? { deliveryDaysMax: input.deliveryDaysMax } : {}),
    ...(input.cutoffTime !== undefined ? { cutoffTime: input.cutoffTime } : {}),
  }
}

// ── ошибки ─────────────────────────────────────────────────────────────────

const ROUTE_ERROR_HINTS: Record<string, string> = {
  VERSION_CONFLICT: 'Маршрут уже изменён. Обновите список и повторите.',
  CONFLICT: 'Конфликт: код маршрута уже занят или изменения устарели.',
  VALIDATION_ERROR: 'Сервер отклонил маршрут: проверьте поля (код, цвет, диапазоны, режим срока).',
  NOT_FOUND: 'Маршрут или поставщик не найдены.',
  FORBIDDEN: 'Недостаточно прав: маршруты настраивает владелец (settings:manage).',
}

export function describeRouteError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && ROUTE_ERROR_HINTS[error.code]) return ROUTE_ERROR_HINTS[error.code] ?? error.message
    if (error.status === 403) return ROUTE_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    if (error.status === 409) return ROUTE_ERROR_HINTS['CONFLICT'] ?? describeApiError(error)
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: изменение маршрута не выполнено. Проверьте API и повторите.'
  }
  return describeApiError(error)
}
