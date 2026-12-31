/**
 * Клиент комиссий эквайринга (10J1, /api/v1/finance/fees).
 *
 * Тарифы/подтверждение/backfill — owner/settings:manage; реестр — finance:read.
 * estimated — оценка по тарифу, НЕ банковский факт; confirmed — ручное подтверждение
 * владельца с расходной проводкой. Без реальных банковских вызовов.
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asArray, asBool, asInt, asRecord, asString, readItems, readNested } from './parse'

export const PAYMENT_METHODS = ['cash', 'bank_transfer', 'terminal_card', 'sbp', 'online_acquiring'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

export const FEE_STATUSES = ['unknown', 'estimated', 'confirmed'] as const
export type FeeStatus = (typeof FEE_STATUSES)[number]

export const REFUND_POLICIES = ['retained', 'proportional'] as const
export type RefundPolicy = (typeof REFUND_POLICIES)[number]

export interface FinanceFeeTariffDto {
  configured: boolean
  percent: string
  fixed: string
  minimum: string
  refundFixed: string
  refundPolicy: RefundPolicy
}

export interface FinanceFeeSettingsDto {
  effectiveFrom: string
  tariffs: Record<PaymentMethod, FinanceFeeTariffDto>
  revision: number
  updatedAt: string | null
}

export interface FinanceFeeAssessmentDto {
  id: string
  kind: 'payment' | 'refund'
  method: PaymentMethod
  gross: string
  estimated: string | null
  confirmed: string | null
  used: string | null
  status: FeeStatus
  occurredAt: string
  confirmedAt: string | null
  orderId: string | null
  orderNumber: number | null
  paymentId: string | null
  refundId: string | null
  version: number
  linkedExpenseId: string | null
  reason: string | null
  tariff: FinanceFeeTariffDto | null
}

export interface FinanceFeeSummaryRowDto {
  method: PaymentMethod
  count: number
  estimated: string
  confirmed: string
  used: string
}

export interface FinanceFeeTotalsDto {
  estimated: string
  confirmed: string
  used: string
}

export interface FinanceFeeListDto {
  assessments: FinanceFeeAssessmentDto[]
  total: number
  page: number
  totalPages: number
  unknownCount: number
  totals: FinanceFeeTotalsDto
  summary: FinanceFeeSummaryRowDto[]
}

export interface FinanceFeeListQuery {
  from?: string
  to?: string
  method?: PaymentMethod
  status?: FeeStatus
  page?: number
  limit?: number
}

export interface BackfillResultDto {
  paymentsScanned: number
  refundsScanned: number
  created: number
  skipped: number
}

export interface ConfirmFinanceFeeInput {
  version: number
  amount: string
  occurredAt?: string | null
  reason: string
}

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function isMethod(value: unknown): value is PaymentMethod {
  return typeof value === 'string' && (PAYMENT_METHODS as readonly string[]).includes(value)
}

function normalizeTariff(value: unknown): FinanceFeeTariffDto | null {
  const record = asRecord(value)
  if (!record) return null
  const policy = record['refundPolicy']
  return {
    configured: asBool(record['configured']),
    percent: asString(record['percent']) ?? '0',
    fixed: asString(record['fixed']) ?? '0.00',
    minimum: asString(record['minimum']) ?? '0.00',
    refundFixed: asString(record['refundFixed']) ?? '0.00',
    refundPolicy: policy === 'proportional' ? 'proportional' : 'retained',
  }
}

export function normalizeFinanceFeeSettings(value: unknown): FinanceFeeSettingsDto {
  const record = asRecord(value)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ тарифов комиссий.')
  const revision = asInt(record['revision'])
  if (revision === null) throw invalidResponse('В ответе сервера нет версии тарифов комиссий.')
  const rawTariffs = asRecord(record['tariffs']) ?? {}
  const tariffs = {} as Record<PaymentMethod, FinanceFeeTariffDto>
  for (const method of PAYMENT_METHODS) {
    const tariff = normalizeTariff(rawTariffs[method])
    if (!tariff) throw invalidResponse('В ответе сервера не хватает тарифа для одного из способов оплаты.')
    tariffs[method] = tariff
  }
  return {
    effectiveFrom: asString(record['effectiveFrom']) ?? '1970-01-01',
    tariffs,
    revision,
    updatedAt: asString(record['updatedAt']),
  }
}

function normalizeAssessment(value: unknown): FinanceFeeAssessmentDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) return null
  const method = record['method']
  const status = record['status']
  const kind = record['kind']
  return {
    id,
    kind: kind === 'refund' ? 'refund' : 'payment',
    method: isMethod(method) ? method : 'online_acquiring',
    gross: asString(record['gross']) ?? '0.00',
    estimated: asString(record['estimated']),
    confirmed: asString(record['confirmed']),
    used: asString(record['used']),
    status: status === 'estimated' || status === 'confirmed' ? status : 'unknown',
    occurredAt: asString(record['occurredAt']) ?? '',
    confirmedAt: asString(record['confirmedAt']),
    orderId: asString(record['orderId']),
    orderNumber: asInt(record['orderNumber']),
    paymentId: asString(record['paymentId']),
    refundId: asString(record['refundId']),
    version: asInt(record['version']) ?? 1,
    linkedExpenseId: asString(record['linkedExpenseId']),
    reason: asString(record['reason']),
    tariff: normalizeTariff(record['tariff']),
  }
}

function normalizeSummary(value: unknown): FinanceFeeSummaryRowDto | null {
  const record = asRecord(value)
  const method = record?.['method']
  if (!record || !isMethod(method)) return null
  return {
    method,
    count: asInt(record['count']) ?? 0,
    estimated: asString(record['estimated']) ?? '0.00',
    confirmed: asString(record['confirmed']) ?? '0.00',
    used: asString(record['used']) ?? '0.00',
  }
}

function normalizeList(value: unknown): FinanceFeeListDto {
  const record = asRecord(value)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ реестра комиссий.')
  const totals = asRecord(record['totals'])
  return {
    assessments: asArray(record['assessments'])
      .map(normalizeAssessment)
      .filter((item): item is FinanceFeeAssessmentDto => item !== null),
    total: asInt(record['total']) ?? 0,
    page: asInt(record['page']) ?? 1,
    totalPages: asInt(record['totalPages']) ?? 0,
    unknownCount: asInt(record['unknownCount']) ?? 0,
    totals: {
      estimated: asString(totals?.['estimated']) ?? '0.00',
      confirmed: asString(totals?.['confirmed']) ?? '0.00',
      used: asString(totals?.['used']) ?? '0.00',
    },
    summary: asArray(record['summary'])
      .map(normalizeSummary)
      .filter((item): item is FinanceFeeSummaryRowDto => item !== null),
  }
}

function normalizeBackfill(value: unknown): BackfillResultDto {
  const record = asRecord(value)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ при догрузке оценок.')
  return {
    paymentsScanned: asInt(record['paymentsScanned']) ?? 0,
    refundsScanned: asInt(record['refundsScanned']) ?? 0,
    created: asInt(record['created']) ?? 0,
    skipped: asInt(record['skipped']) ?? 0,
  }
}

/** GET /finance/fees/settings (owner/settings:manage). */
export async function getFinanceFeeSettings(): Promise<FinanceFeeSettingsDto> {
  const payload = await apiFetch<unknown>('/finance/fees/settings')
  return normalizeFinanceFeeSettings(readNested(payload, 'settings'))
}

/** PUT /finance/fees/settings — revision optimistic (409). */
export async function saveFinanceFeeSettings(input: {
  revision: number
  draft: { effectiveFrom: string; tariffs: Record<PaymentMethod, FinanceFeeTariffDto> }
}): Promise<FinanceFeeSettingsDto> {
  const payload = await apiFetch<unknown>('/finance/fees/settings', {
    method: 'PUT',
    json: { revision: input.revision, draft: input.draft },
  })
  return normalizeFinanceFeeSettings(readNested(payload, 'settings'))
}

/** GET /finance/fees — реестр с фильтрами/пагинацией/totals/summary. */
export async function listFinanceFees(query: FinanceFeeListQuery = {}): Promise<FinanceFeeListDto> {
  const params = new URLSearchParams()
  if (query.from) params.set('from', query.from)
  if (query.to) params.set('to', query.to)
  if (query.method) params.set('method', query.method)
  if (query.status) params.set('status', query.status)
  params.set('page', String(Math.max(1, Math.trunc(query.page ?? 1))))
  params.set('limit', String(Math.min(100, Math.max(1, Math.trunc(query.limit ?? 50)))))
  return normalizeList(await apiFetch<unknown>(`/finance/fees?${params.toString()}`))
}

/** POST /finance/fees/backfill — сканирует платежи/возвраты периода. */
export async function backfillFinanceFees(input: { from: string; to: string; limit?: number }): Promise<BackfillResultDto> {
  return normalizeBackfill(
    await apiFetch<unknown>('/finance/fees/backfill', {
      method: 'POST',
      json: { from: input.from, to: input.to, ...(input.limit !== undefined ? { limit: input.limit } : {}) },
    }),
  )
}

/** POST /finance/fees/:id/confirm — ручное подтверждение суммы + расходная проводка. */
export async function confirmFinanceFee(assessmentId: string, input: ConfirmFinanceFeeInput): Promise<FinanceFeeAssessmentDto> {
  const payload = await apiFetch<unknown>(`/finance/fees/${encodeURIComponent(assessmentId)}/confirm`, {
    method: 'POST',
    json: {
      version: input.version,
      amount: input.amount,
      ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
      reason: input.reason,
    },
  })
  const assessment = normalizeAssessment(readNested(payload, 'assessment'))
  if (!assessment) throw invalidResponse('Сервер вернул неожиданный ответ подтверждения комиссии.')
  return assessment
}

// ── ошибки ─────────────────────────────────────────────────────────────────

const FEE_ERROR_HINTS: Record<string, string> = {
  VALIDATION_ERROR: 'Проверьте поля: сервер не принял тариф, сумму или период.',
  VERSION_CONFLICT: 'Тарифы уже изменились в другом окне: обновите данные и повторите.',
  CONFLICT: 'Комиссия уже подтверждена или расходная проводка уже создана.',
  FORBIDDEN: 'Действие доступно только владельцу. Просматривать реестр могут владелец и бухгалтер.',
  NOT_FOUND: 'Комиссия не найдена.',
}

export function describeFinanceFeeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && FEE_ERROR_HINTS[error.code]) return FEE_ERROR_HINTS[error.code] ?? error.message
    if (error.status === 403) return FEE_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    if (error.status === 409) return FEE_ERROR_HINTS['CONFLICT'] ?? describeApiError(error)
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: действие с комиссиями не выполнено. Проверьте API и повторите.'
  }
  return describeApiError(error)
}

void readItems
