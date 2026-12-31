/**
 * Клиент закупочного учёта (10J2, /api/v1/finance/purchases).
 *
 * Все маршруты owner/settings:manage. Это подготовка данных для бухгалтера,
 * НЕ налоговый регистр/КУДиР: налоги не рассчитываются, только RUB.
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asArray, asBool, asInt, asRecord, asString } from './parse'

export const PURCHASE_REGIMES = ['ausn_income', 'usn_income_expenses'] as const
export type PurchaseTaxRegime = (typeof PURCHASE_REGIMES)[number]

export const PURCHASE_VAT_BASES = ['included_nonrecoverable', 'excluded_recoverable'] as const
export type PurchaseVatBasis = (typeof PURCHASE_VAT_BASES)[number]

export interface PurchaseTaxProfileDto {
  version: number
  regime: PurchaseTaxRegime
  method: 'unit_cost'
  vatCostBasis: PurchaseVatBasis
  effectiveFrom: string
  confirmed: true
}

export interface PurchaseAllocationDto {
  id: string
  expenseEntryId: string
  lotId: string
  amount: string
  reason: string
  occurredAt: string
  createdAt: string
  reversed: boolean
  reversalOf: string | null
  expenseDescription: string
}

export interface PurchaseVerificationDto {
  version: number
  confirmed: boolean
  occurredAt: string | null
  reason: string
  supplierDocumentNumber: string
  supplierDocumentDate: string
}

export interface PurchaseRegisterLineDto {
  lotId: string
  receiptId: string
  receiptNumber: string
  receivedAt: string
  supplierId: string | null
  warehouseCode: string
  orderId: string | null
  orderNumber: number | null
  brand: string
  article: string
  name: string
  quantity: number
  onHandQuantity: number
  soldQuantity: number
  returnedQuantity: number
  supplierReturnedQuantity: number
  writtenOffQuantity: number
  disposedCost: string
  unitCost: string
  purchaseTotal: string
  supplierPaid: string
  unpaid: string
  soldCost: string
  recognizedGoodsExpense: string
  pendingGoodsExpense: string
  taxDoesNotReduce: boolean
  transitionReview: boolean
  verification: PurchaseVerificationDto
  pendingReasons: string[]
  allocations: PurchaseAllocationDto[]
}

export interface PurchaseExpenseChoiceDto {
  id: string
  description: string
  category: string | null
  occurredAt: string
  amount: string
  allocated: string
  available: string
}

export interface PurchaseAccountingSummaryDto {
  purchaseReceived: string
  supplierPaid: string
  recognizedGoodsExpense: string
  pendingGoodsExpense: string
  profileConfigured: boolean
  taxRegime: PurchaseTaxRegime | null
  taxDoesNotReduce: boolean
  transitionReview: boolean
}

export interface PurchaseAccountingContextDto {
  profile: PurchaseTaxProfileDto | null
  profileVersion: number
  lines: PurchaseRegisterLineDto[]
  expenses: PurchaseExpenseChoiceDto[]
  summary: PurchaseAccountingSummaryDto
  page: number
  limit: number
  total: number
  totalPages: number
  warnings: string[]
}

export interface PurchaseProfileInput {
  regime: PurchaseTaxRegime
  method: 'unit_cost'
  vatCostBasis: PurchaseVatBasis
  effectiveFrom: string
  confirmed: true
}

export interface VerificationInput {
  receiptId: string
  version: number
  confirmed: boolean
  reason: string
  supplierDocumentNumber?: string | null
  supplierDocumentDate?: string | null
}

export interface AllocationInput {
  requestId: string
  expenseEntryId: string
  lotId: string
  amount: string
  occurredAt?: string | null
  reason: string
}

export interface AllocationResultDto {
  allocation: PurchaseAllocationDto
  replayed: boolean
}

export interface ReverseResultDto {
  replayed: boolean
}

export interface PurchaseQueryInput {
  from?: string
  to?: string
  page?: number
  limit?: number
  query?: string
}

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function isRegime(value: unknown): value is PurchaseTaxRegime {
  return value === 'ausn_income' || value === 'usn_income_expenses'
}

function isVatBasis(value: unknown): value is PurchaseVatBasis {
  return value === 'included_nonrecoverable' || value === 'excluded_recoverable'
}

function normalizeProfile(value: unknown): PurchaseTaxProfileDto | null {
  const record = asRecord(value)
  if (!record) return null
  const version = asInt(record['version'])
  const regime = record['regime']
  const vat = record['vatCostBasis']
  if (version === null || !isRegime(regime) || !isVatBasis(vat)) return null
  return {
    version,
    regime,
    method: 'unit_cost',
    vatCostBasis: vat,
    effectiveFrom: asString(record['effectiveFrom']) ?? '1970-01-01',
    confirmed: true,
  }
}

function normalizeVerification(value: unknown): PurchaseVerificationDto {
  const record = asRecord(value) ?? {}
  return {
    version: asInt(record['version']) ?? 0,
    confirmed: asBool(record['confirmed']),
    occurredAt: asString(record['occurredAt']),
    reason: asString(record['reason']) ?? '',
    supplierDocumentNumber: asString(record['supplierDocumentNumber']) ?? '',
    supplierDocumentDate: asString(record['supplierDocumentDate']) ?? '',
  }
}

function normalizeAllocation(value: unknown): PurchaseAllocationDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) return null
  return {
    id,
    expenseEntryId: asString(record['expenseEntryId']) ?? '',
    lotId: asString(record['lotId']) ?? '',
    amount: asString(record['amount']) ?? '0.00',
    reason: asString(record['reason']) ?? '',
    occurredAt: asString(record['occurredAt']) ?? '',
    createdAt: asString(record['createdAt']) ?? '',
    reversed: asBool(record['reversed']),
    reversalOf: asString(record['reversalOf']),
    expenseDescription: asString(record['expenseDescription']) ?? '',
  }
}

function normalizeLine(value: unknown): PurchaseRegisterLineDto | null {
  const record = asRecord(value)
  const lotId = record ? asString(record['lotId']) : null
  if (!record || !lotId) return null
  return {
    lotId,
    receiptId: asString(record['receiptId']) ?? '',
    receiptNumber: asString(record['receiptNumber']) ?? '',
    receivedAt: asString(record['receivedAt']) ?? '',
    supplierId: asString(record['supplierId']),
    warehouseCode: asString(record['warehouseCode']) ?? '',
    orderId: asString(record['orderId']),
    orderNumber: asInt(record['orderNumber']),
    brand: asString(record['brand']) ?? '',
    article: asString(record['article']) ?? '',
    name: asString(record['name']) ?? '',
    quantity: asInt(record['quantity']) ?? 0,
    onHandQuantity: asInt(record['onHandQuantity']) ?? 0,
    soldQuantity: asInt(record['soldQuantity']) ?? 0,
    returnedQuantity: asInt(record['returnedQuantity']) ?? 0,
    supplierReturnedQuantity: asInt(record['supplierReturnedQuantity']) ?? 0,
    writtenOffQuantity: asInt(record['writtenOffQuantity']) ?? 0,
    disposedCost: asString(record['disposedCost']) ?? '0.00',
    unitCost: asString(record['unitCost']) ?? '0.00',
    purchaseTotal: asString(record['purchaseTotal']) ?? '0.00',
    supplierPaid: asString(record['supplierPaid']) ?? '0.00',
    unpaid: asString(record['unpaid']) ?? '0.00',
    soldCost: asString(record['soldCost']) ?? '0.00',
    recognizedGoodsExpense: asString(record['recognizedGoodsExpense']) ?? '0.00',
    pendingGoodsExpense: asString(record['pendingGoodsExpense']) ?? '0.00',
    taxDoesNotReduce: asBool(record['taxDoesNotReduce']),
    transitionReview: asBool(record['transitionReview']),
    verification: normalizeVerification(record['verification']),
    pendingReasons: asArray(record['pendingReasons']).filter((item): item is string => typeof item === 'string'),
    allocations: asArray(record['allocations'])
      .map(normalizeAllocation)
      .filter((item): item is PurchaseAllocationDto => item !== null),
  }
}

function normalizeExpense(value: unknown): PurchaseExpenseChoiceDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) return null
  return {
    id,
    description: asString(record['description']) ?? '',
    category: asString(record['category']),
    occurredAt: asString(record['occurredAt']) ?? '',
    amount: asString(record['amount']) ?? '0.00',
    allocated: asString(record['allocated']) ?? '0.00',
    available: asString(record['available']) ?? '0.00',
  }
}

function normalizeContext(value: unknown): PurchaseAccountingContextDto {
  const record = asRecord(value)
  if (!record) throw invalidResponse('Сервер вернул неожиданный ответ закупочного учёта.')
  const summaryRecord = asRecord(record['summary']) ?? {}
  const regime = summaryRecord['taxRegime']
  return {
    profile: normalizeProfile(record['profile']),
    profileVersion: asInt(record['profileVersion']) ?? 0,
    lines: asArray(record['lines'])
      .map(normalizeLine)
      .filter((item): item is PurchaseRegisterLineDto => item !== null),
    expenses: asArray(record['expenses'])
      .map(normalizeExpense)
      .filter((item): item is PurchaseExpenseChoiceDto => item !== null),
    summary: {
      purchaseReceived: asString(summaryRecord['purchaseReceived']) ?? '0.00',
      supplierPaid: asString(summaryRecord['supplierPaid']) ?? '0.00',
      recognizedGoodsExpense: asString(summaryRecord['recognizedGoodsExpense']) ?? '0.00',
      pendingGoodsExpense: asString(summaryRecord['pendingGoodsExpense']) ?? '0.00',
      profileConfigured: asBool(summaryRecord['profileConfigured']),
      taxRegime: isRegime(regime) ? regime : null,
      taxDoesNotReduce: asBool(summaryRecord['taxDoesNotReduce']),
      transitionReview: asBool(summaryRecord['transitionReview']),
    },
    page: asInt(record['page']) ?? 1,
    limit: asInt(record['limit']) ?? 25,
    total: asInt(record['total']) ?? 0,
    totalPages: asInt(record['totalPages']) ?? 0,
    warnings: asArray(record['warnings']).filter((item): item is string => typeof item === 'string'),
  }
}

export async function getPurchaseAccountingContext(query: PurchaseQueryInput = {}): Promise<PurchaseAccountingContextDto> {
  const params = new URLSearchParams()
  if (query.from) params.set('from', query.from)
  if (query.to) params.set('to', query.to)
  params.set('page', String(Math.max(1, Math.trunc(query.page ?? 1))))
  params.set('limit', String(Math.min(100, Math.max(1, Math.trunc(query.limit ?? 25)))))
  if (query.query) params.set('query', query.query)
  return normalizeContext(await apiFetch<unknown>(`/finance/purchases?${params.toString()}`))
}

/** PUT profile — append-only version, confirmed=true; 409 VERSION_CONFLICT. */
export async function savePurchaseProfile(input: { version: number; draft: PurchaseProfileInput }): Promise<PurchaseTaxProfileDto> {
  const record = asRecord(
    await apiFetch<unknown>('/finance/purchases/profile', { method: 'PUT', json: input }),
  )
  const profile = normalizeProfile(record?.['profile'])
  if (!profile) throw invalidResponse('Сервер вернул неожиданный ответ профиля закупок.')
  return profile
}

/** POST verification — append-only проверка первички; confirmed требует номер/дату. */
export async function savePurchaseVerification(input: VerificationInput): Promise<PurchaseVerificationDto> {
  const record = asRecord(
    await apiFetch<unknown>('/finance/purchases/verifications', { method: 'POST', json: input }),
  )
  return normalizeVerification(record?.['verification'])
}

/** POST allocation — requestId идемпотентен; ответ replayed=true при повторе. */
export async function allocatePurchasePayment(input: AllocationInput): Promise<AllocationResultDto> {
  const record = asRecord(
    await apiFetch<unknown>('/finance/purchases/allocations', { method: 'POST', json: input }),
  )
  const allocation = normalizeAllocation(record?.['allocation'])
  if (!record || !allocation) throw invalidResponse('Сервер вернул неожиданный ответ распределения.')
  return { allocation, replayed: asBool(record['replayed']) }
}

/** POST reverse allocation — requestId идемпотентен; повтор → replayed. */
export async function reversePurchaseAllocation(allocationId: string, input: { requestId: string; reason: string }): Promise<ReverseResultDto> {
  const record = asRecord(
    await apiFetch<unknown>(`/finance/purchases/allocations/${encodeURIComponent(allocationId)}/reverse`, {
      method: 'POST',
      json: input,
    }),
  )
  return { replayed: asBool(record?.['replayed']) }
}

export async function getPurchaseExpenses(): Promise<PurchaseExpenseChoiceDto[]> {
  const payload = await apiFetch<unknown>('/finance/purchases/expenses')
  return asArray(asRecord(payload)?.['expenses'])
    .map(normalizeExpense)
    .filter((item): item is PurchaseExpenseChoiceDto => item !== null)
}

// ── ошибки ─────────────────────────────────────────────────────────────────

const PURCHASE_ERROR_HINTS: Record<string, string> = {
  VALIDATION_ERROR: 'Проверьте поля: сервер отклонил профиль/проверку/распределение.',
  VERSION_CONFLICT: 'Данные изменились (version профиля/проверки): обновите регистр и повторите.',
  CONFLICT: 'Конфликт: requestId уже использован, либо распределение/проверка уже изменены.',
  PURCHASE_LIMIT_EXCEEDED: 'Регистр превысил серверный лимит 10 000 партий/расходов: неполные итоги не показываются.',
  ALLOCATION_EXCEEDS_EXPENSE: 'Сумма превышает доступный остаток выбранного расхода.',
  ALLOCATION_EXCEEDS_LOT: 'Сумма превышает нераспределённую стоимость партии.',
  ALLOCATION_NOT_ACTIVE: 'Распределение уже отменено или является сторно — повторное сторно запрещено.',
  FORBIDDEN: 'Закупочный учёт доступен только владельцу (settings:manage).',
  NOT_FOUND: 'Поступление/партия/расход не найдены.',
}

export function describePurchaseError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && PURCHASE_ERROR_HINTS[error.code]) return PURCHASE_ERROR_HINTS[error.code] ?? error.message
    if (error.status === 403) return PURCHASE_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    if (error.status === 404) return PURCHASE_ERROR_HINTS['NOT_FOUND'] ?? describeApiError(error)
    if (error.status === 409) return PURCHASE_ERROR_HINTS['CONFLICT'] ?? describeApiError(error)
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: действие с закупками не выполнено. Проверьте API и повторите.'
  }
  return describeApiError(error)
}
