/**
 * Клиент отчётов (`/api/v1/reports`, контракт среза 5 §3.7).
 *
 * Смысл отчёта продаж — **фактические события**: выдачи на дату `issues.created_at`
 * и возвраты покупателя на дату `returns.created_at`, а не текущий статус заказа.
 * Закупочные цены в ответе отсутствуют всегда. `truncated: true` означает, что
 * строк больше лимита 1000 — первые строки нельзя выдавать за полный отчёт.
 *
 * CSV отдаётся сервером (`text/csv; charset=utf-8`, BOM, `;`), имя файла —
 * `sales-<from>-<to>.csv` из `Content-Disposition`; клиент лишь страхует имя.
 */

import { ApiError, ApiUnavailableError, apiDownloadFile, apiFetch, describeApiError, type DownloadedFile } from './api'
import { asArray, asBool, asInt, asNonNegativeInt, asRecord, asString } from './parse'

export const SALES_GROUP_BY = ['day', 'brand', 'client'] as const
export type SalesGroupBy = (typeof SALES_GROUP_BY)[number]

export const SALES_GROUP_BY_LABELS: Record<SalesGroupBy, string> = {
  day: 'По дням',
  brand: 'По брендам',
  client: 'По клиентам',
}

export interface SalesReportParams {
  from: string
  to: string
  groupBy: SalesGroupBy
}

export interface SalesRowDto {
  key: string
  label: string
  salesQty: number
  salesKopecks: number
  returnsQty: number
  returnsKopecks: number
  netKopecks: number
}

export interface SalesTotalsDto {
  salesQty: number
  salesKopecks: number
  returnsQty: number
  returnsKopecks: number
  netKopecks: number
}

export interface SalesReportDto {
  from: string
  to: string
  groupBy: SalesGroupBy
  rows: SalesRowDto[]
  totals: SalesTotalsDto
  ordersCount: number
  truncated: boolean
}

export interface ProfitCashFlowDto {
  incomeKopecks: number
  expenseKopecks: number
  refundKopecks: number
  netKopecks: number
}

export interface ProfitDayDto {
  date: string
  /** Выдачи этого дня: продажи до вычета возвратов. */
  salesKopecks: number
  /** Возвраты покупателей этого дня (по дате возврата). */
  returnsKopecks: number
  /** Продажи − возвраты дня. */
  revenueKopecks: number
  costKopecks: number
  grossMarginKopecks: number
  netCashKopecks: number
}

export interface ProfitReportDto {
  from: string
  to: string
  /** Продажи периода по дате выдачи (валовые, до возвратов). */
  salesKopecks: number
  /** Возвраты покупателей периода по дате возврата. */
  returnsKopecks: number
  /** Возвраты по продажам прошлых периодов — отдельная строка, прошлое не переписывается. */
  returnedFromPreviousPeriodsKopecks: number
  returnsQty: number
  /** Продажи − возвраты: итог после возвратов, а не «прибыль до возвратов». */
  revenueKopecks: number
  costKopecks: number
  grossMarginKopecks: number
  unknownCostQty: number
  partial: boolean
  cashFlow: ProfitCashFlowDto
  byDay: ProfitDayDto[]
  notes: string[]
}

function asGroupBy(value: unknown): SalesGroupBy {
  return value === 'brand' || value === 'client' ? value : 'day'
}

function readKopecks(record: Record<string, unknown>, key: string): number {
  return asNonNegativeInt(record[key]) ?? 0
}

function normalizeSalesRow(value: unknown): SalesRowDto | null {
  const record = asRecord(value)
  const key = record ? asString(record['key']) : null
  if (!record || !key) {
    return null
  }
  return {
    key,
    label: asString(record['label']) ?? key,
    salesQty: readKopecks(record, 'salesQty'),
    salesKopecks: readKopecks(record, 'salesKopecks'),
    returnsQty: readKopecks(record, 'returnsQty'),
    returnsKopecks: readKopecks(record, 'returnsKopecks'),
    netKopecks: readKopecks(record, 'netKopecks'),
  }
}

function normalizeSalesTotals(value: unknown): SalesTotalsDto {
  const record = asRecord(value)
  if (!record) {
    return { salesQty: 0, salesKopecks: 0, returnsQty: 0, returnsKopecks: 0, netKopecks: 0 }
  }
  return {
    salesQty: readKopecks(record, 'salesQty'),
    salesKopecks: readKopecks(record, 'salesKopecks'),
    returnsQty: readKopecks(record, 'returnsQty'),
    returnsKopecks: readKopecks(record, 'returnsKopecks'),
    netKopecks: readKopecks(record, 'netKopecks'),
  }
}

export function normalizeSalesReport(payload: unknown): SalesReportDto {
  const record = asRecord(payload)
  if (!record) {
    throw new ApiError({
      code: 'INVALID_RESPONSE',
      message: 'Сервер вернул неожиданный ответ отчёта продаж.',
      status: 200,
    })
  }
  return {
    from: asString(record['from']) ?? '',
    to: asString(record['to']) ?? '',
    groupBy: asGroupBy(record['groupBy']),
    rows: asArray(record['rows'])
      .map(normalizeSalesRow)
      .filter((row): row is SalesRowDto => row !== null),
    totals: normalizeSalesTotals(record['totals']),
    ordersCount: asNonNegativeInt(record['ordersCount']) ?? 0,
    truncated: asBool(record['truncated']),
  }
}

function normalizeProfitDay(value: unknown): ProfitDayDto | null {
  const record = asRecord(value)
  const date = record ? asString(record['date']) : null
  if (!record || !date) {
    return null
  }
  return {
    date,
    salesKopecks: readKopecks(record, 'salesKopecks'),
    returnsKopecks: readKopecks(record, 'returnsKopecks'),
    // Отрицательные значения законны (возврат в периоде без продаж) — не обрезаем их в 0.
    revenueKopecks: asInt(record['revenueKopecks']) ?? 0,
    costKopecks: asInt(record['costKopecks']) ?? 0,
    grossMarginKopecks: asInt(record['grossMarginKopecks']) ?? 0,
    netCashKopecks: asInt(record['netCashKopecks']) ?? 0,
  }
}

export function normalizeProfitReport(payload: unknown): ProfitReportDto {
  const record = asRecord(payload)
  if (!record) {
    throw new ApiError({
      code: 'INVALID_RESPONSE',
      message: 'Сервер вернул неожиданный ответ отчёта прибыли.',
      status: 200,
    })
  }
  const cashFlowRecord = asRecord(record['cashFlow'])
  return {
    from: asString(record['from']) ?? '',
    to: asString(record['to']) ?? '',
    salesKopecks: readKopecks(record, 'salesKopecks'),
    returnsKopecks: readKopecks(record, 'returnsKopecks'),
    returnedFromPreviousPeriodsKopecks: readKopecks(record, 'returnedFromPreviousPeriodsKopecks'),
    returnsQty: readKopecks(record, 'returnsQty'),
    // Прибыль может быть отрицательной (возвраты больше продаж периода).
    revenueKopecks: asInt(record['revenueKopecks']) ?? 0,
    costKopecks: asInt(record['costKopecks']) ?? 0,
    grossMarginKopecks: asInt(record['grossMarginKopecks']) ?? 0,
    unknownCostQty: asNonNegativeInt(record['unknownCostQty']) ?? 0,
    partial: asBool(record['partial']),
    cashFlow: {
      incomeKopecks: readKopecks(cashFlowRecord ?? {}, 'incomeKopecks'),
      expenseKopecks: readKopecks(cashFlowRecord ?? {}, 'expenseKopecks'),
      refundKopecks: readKopecks(cashFlowRecord ?? {}, 'refundKopecks'),
      netKopecks: asInt(cashFlowRecord?.['netKopecks']) ?? 0,
    },
    byDay: asArray(record['byDay'])
      .map(normalizeProfitDay)
      .filter((day): day is ProfitDayDto => day !== null),
    notes: asArray(record['notes']).filter((note): note is string => typeof note === 'string' && note.length > 0),
  }
}

function reportQuery(params: SalesReportParams): string {
  const query = new URLSearchParams()
  query.set('from', params.from)
  query.set('to', params.to)
  query.set('groupBy', params.groupBy)
  return query.toString()
}

/** GET /reports/sales — фактические продажи/возвраты за период. */
export async function getSalesReport(params: SalesReportParams): Promise<SalesReportDto> {
  return normalizeSalesReport(await apiFetch<unknown>(`/reports/sales?${reportQuery(params)}`))
}

/** GET /reports/sales/export — CSV (blob) с честным именем файла. */
export async function downloadSalesCsv(params: SalesReportParams): Promise<DownloadedFile> {
  return apiDownloadFile(`/reports/sales/export?${reportQuery(params)}`)
}

/** GET /reports/profit — управленческий отчёт прибыли (только владелец). */
export async function getProfitReport(params: { from: string; to: string }): Promise<ProfitReportDto> {
  const query = new URLSearchParams({ from: params.from, to: params.to })
  return normalizeProfitReport(await apiFetch<unknown>(`/reports/profit?${query.toString()}`))
}

const REPORTS_ERROR_HINTS: Record<string, string> = {
  FORBIDDEN: 'Недостаточно прав: отчёт прибыли доступен только владельцу.',
  VALIDATION_ERROR: 'Проверьте период: сервер отклонил даты (максимум 366 дней).',
  REPORT_RANGE_TOO_LARGE: 'Период отчёта — не больше 366 дней.',
}

/** Ошибки отчётов: 403 у прибыли объясняется, а не маскируется пустым отчётом. */
export function describeReportsError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) {
      return REPORTS_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    }
    if (error.code && REPORTS_ERROR_HINTS[error.code]) {
      return REPORTS_ERROR_HINTS[error.code] ?? error.message
    }
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: отчёт не загружен. Проверьте, что API запущен.'
  }
  return describeApiError(error)
}

/** 403 на прибыли — отдельное состояние, а не «нет данных». */
export function isReportsForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403
}
