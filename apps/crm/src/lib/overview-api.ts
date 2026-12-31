/**
 * Клиент обзора (`GET /api/v1/overview`, контракт среза 5 §3.6).
 *
 * Счётчики только по своей компании; `finance` присутствует лишь при праве
 * `finance:read`, иначе `null`. Ноль — это ноль: пустые данные не заменяются
 * «примерами». Поставщики без строк подключений — честно 7 `blockedExternal`.
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asInt, asNonNegativeInt, asRecord, asString } from './parse'

export interface OverviewFinanceDto {
  todayIncomeKopecks: number
  todayExpenseKopecks: number
  todayRefundKopecks: number
  /**
   * Сумма сторно за сегодня со знаком, как её отдаёт API:
   * отмена дохода отрицательная, отмена расхода или возврата — положительная.
   * Для старого ответа без поля нормализуется в 0.
   */
  todayReversalKopecks: number
  ordersWithDebt: number
}

export interface OverviewDto {
  generatedAt: string | null
  timezone: string | null
  orders: { total: number; byStatus: Record<string, number>; active: number }
  clients: { total: number }
  warehouse: { lotsWithStock: number; remainingQty: number }
  receipts: { awaiting: number }
  documents: { last7Days: number }
  finance: OverviewFinanceDto | null
  suppliers: { ready: number; blockedExternal: number; error: number }
}

function count(record: Record<string, unknown> | null, key: string): number {
  return asNonNegativeInt(record?.[key]) ?? 0
}

function readByStatus(value: unknown): Record<string, number> {
  const record = asRecord(value)
  if (!record) {
    return {}
  }
  const result: Record<string, number> = {}
  for (const [status, raw] of Object.entries(record)) {
    const parsed = asInt(raw)
    if (parsed !== null && parsed > 0) {
      result[status] = parsed
    }
  }
  return result
}

export function normalizeOverview(payload: unknown): OverviewDto {
  const record = asRecord(payload)
  if (!record) {
    throw new ApiError({
      code: 'INVALID_RESPONSE',
      message: 'Сервер вернул неожиданный ответ обзора.',
      status: 200,
    })
  }
  const financeRecord = asRecord(record['finance'])
  return {
    generatedAt: asString(record['generatedAt']),
    timezone: asString(record['timezone']),
    orders: {
      total: count(asRecord(record['orders']), 'total'),
      byStatus: readByStatus(asRecord(record['orders'])?.['byStatus']),
      active: count(asRecord(record['orders']), 'active'),
    },
    clients: { total: count(asRecord(record['clients']), 'total') },
    warehouse: {
      lotsWithStock: count(asRecord(record['warehouse']), 'lotsWithStock'),
      remainingQty: count(asRecord(record['warehouse']), 'remainingQty'),
    },
    receipts: { awaiting: count(asRecord(record['receipts']), 'awaiting') },
    documents: { last7Days: count(asRecord(record['documents']), 'last7Days') },
    finance: financeRecord
      ? {
          todayIncomeKopecks: count(financeRecord, 'todayIncomeKopecks'),
          todayExpenseKopecks: count(financeRecord, 'todayExpenseKopecks'),
          todayRefundKopecks: count(financeRecord, 'todayRefundKopecks'),
          // Сторно знаковое: asInt, а не count (который отбрасывает отрицательные).
          todayReversalKopecks: asInt(financeRecord['todayReversalKopecks']) ?? 0,
          ordersWithDebt: count(financeRecord, 'ordersWithDebt'),
        }
      : null,
    suppliers: {
      ready: count(asRecord(record['suppliers']), 'ready'),
      blockedExternal: count(asRecord(record['suppliers']), 'blockedExternal'),
      error: count(asRecord(record['suppliers']), 'error'),
    },
  }
}

/** GET /overview — реальные счётчики компании. */
export async function getOverview(): Promise<OverviewDto> {
  return normalizeOverview(await apiFetch<unknown>('/overview'))
}

const OVERVIEW_ERROR_HINTS: Record<string, string> = {
  FORBIDDEN: 'Недостаточно прав для просмотра обзора.',
}

export function describeOverviewError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && OVERVIEW_ERROR_HINTS[error.code]) {
      return OVERVIEW_ERROR_HINTS[error.code] ?? error.message
    }
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: счётчики обзора не загружены. Проверьте, что API запущен.'
  }
  return describeApiError(error)
}
