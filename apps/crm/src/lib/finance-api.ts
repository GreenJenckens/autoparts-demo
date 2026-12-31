/**
 * Типизированный клиент оплат и финансов (`/api/v1`).
 *
 * Контракт: docs/contracts/finance-contract.md. Деньги — целые копейки.
 * Успех — только подтверждённый результат: `pending`/`blocked_external`/`unknown`
 * не уменьшают баланс и не считаются оплатой. Записи append-only, исправление — сторно.
 */

import { ApiError, apiFetch } from './api'
import { describeOrderError, isVersionConflict } from './orders-api'
import { asArray, asBool, asInt, asLabel, asNonNegativeInt, asRecord, asString, readItems, readNested } from './parse'

export const PAYMENT_METHODS = ['cash', 'bank_transfer', 'terminal_card', 'sbp', 'online_acquiring'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Наличные',
  bank_transfer: 'Банковский перевод',
  terminal_card: 'Терминал (карта)',
  sbp: 'СБП',
  online_acquiring: 'Онлайн-эквайринг',
}

/** Ручные методы подтверждаются сразу; остальные требуют терминал/адаптер. */
export const MANUAL_PAYMENT_METHODS: readonly PaymentMethod[] = ['cash', 'bank_transfer']

export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'unknown' | 'cancelled'
export type RefundStatus = 'pending' | 'succeeded' | 'failed' | 'blocked_external' | 'cancelled'
export type PaymentStatusKind = 'unpaid' | 'partial' | 'paid' | 'overpaid'

export const FINANCIAL_KINDS = ['income', 'expense', 'refund', 'reversal'] as const
export type FinancialKind = (typeof FINANCIAL_KINDS)[number]

export const ACCOUNTS = ['cash', 'bank', 'terminal', 'online'] as const
export type Account = (typeof ACCOUNTS)[number]

export const ACCOUNT_LABELS: Record<Account, string> = {
  cash: 'Касса',
  bank: 'Банк',
  terminal: 'Терминал',
  online: 'Онлайн',
}

function isPaymentMethod(value: unknown): value is PaymentMethod {
  return typeof value === 'string' && (PAYMENT_METHODS as readonly string[]).includes(value)
}

function isPaymentStatus(value: unknown): value is PaymentStatus {
  return (
    value === 'pending' || value === 'succeeded' || value === 'failed' || value === 'unknown' || value === 'cancelled'
  )
}

function isRefundStatus(value: unknown): value is RefundStatus {
  return (
    value === 'pending' ||
    value === 'succeeded' ||
    value === 'failed' ||
    value === 'blocked_external' ||
    value === 'cancelled'
  )
}

export interface TerminalCommandDto {
  id: string
  provider: string
  kind: string
  amountKopecks: number
  status: string
  providerRef: string | null
  errorCode: string | null
  errorMessage: string | null
}

export interface FiscalReceiptDto {
  id: string
  provider: string
  kind: string
  amountKopecks: number
  status: string
  fiscalDocNo: string | null
  errorCode: string | null
}

export interface PaymentDto {
  id: string
  orderId: string
  method: PaymentMethod
  amountKopecks: number
  status: PaymentStatus
  comment: string | null
  paidAt: string | null
  createdAt: string
  requestId: string | null
  terminalCommand: TerminalCommandDto | null
  fiscalReceipt: FiscalReceiptDto | null
}

export interface RefundDto {
  id: string
  orderId: string
  paymentId: string
  method: PaymentMethod
  amountKopecks: number
  status: RefundStatus
  reason: string
  createdAt: string
  requestId: string | null
}

export interface TerminalStatusDto {
  status: 'ready' | 'blocked_external'
  provider: string
  reason: string | null
  missing: string[]
}

export type FiscalStatusDto = TerminalStatusDto

/**
 * Ответ GET /orders/:id/payments. Серверный `balance` бывает числом или объектом;
 * сохраняем оба варианта, а авторитетный баланс считает finance-model из succeeded-событий.
 */
export interface OrderPaymentsDto {
  payments: PaymentDto[]
  refunds: RefundDto[]
  serverBalanceKopecks: number | null
  serverTotalKopecks: number | null
  serverPaymentStatus: PaymentStatusKind | null
  terminal: TerminalStatusDto | null
  fiscal: FiscalStatusDto | null
}

export interface CreatePaymentInput {
  method: PaymentMethod
  amountKopecks: number
  requestId: string
  comment?: string
}

export interface CreateRefundInput {
  amountKopecks: number
  requestId: string
  reason: string
}

export interface FinanceEntryDto {
  id: string
  kind: FinancialKind
  categoryId: string | null
  categoryName: string | null
  account: Account
  amountKopecks: number
  occurredAt: string
  comment: string | null
  source: string
  orderId: string | null
  paymentId: string | null
  refundId: string | null
  reversalOfId: string | null
  createdByName: string | null
  createdAt: string
}

export interface FinanceCategoryDto {
  id: string
  kind: 'income' | 'expense'
  name: string
  active: boolean
}

export interface FinanceSummaryDto {
  incomeKopecks: number
  expenseKopecks: number
  refundsKopecks: number
  netKopecks: number
}

export interface FinanceEntriesParams {
  from?: string
  to?: string
  kind?: FinancialKind
  limit?: number
}

export interface CreateFinanceEntryInput {
  kind: 'income' | 'expense'
  categoryId?: string
  account: Account
  amountKopecks: number
  occurredAt: string
  comment?: string
}

// ── нормализация ────────────────────────────────────────────────────────────

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

function normalizeTerminalStatus(value: unknown): TerminalStatusDto | null {
  const record = asRecord(value)
  if (!record) {
    return null
  }
  const status = record['status'] === 'ready' ? 'ready' : 'blocked_external'
  return {
    status,
    provider: asString(record['provider']) ?? 'alfa',
    reason: asString(record['reason']),
    missing: asArray(record['missing'])
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  }
}

function normalizeTerminalCommand(value: unknown): TerminalCommandDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    return null
  }
  return {
    id,
    provider: asString(record['provider']) ?? 'alfa',
    kind: asString(record['kind']) ?? 'charge',
    amountKopecks: asNonNegativeInt(record['amountKopecks']) ?? 0,
    status: asString(record['status']) ?? 'blocked_external',
    providerRef: asString(record['providerRef']),
    errorCode: asString(record['errorCode']),
    errorMessage: asString(record['errorMessage']),
  }
}

function normalizeFiscalReceipt(value: unknown): FiscalReceiptDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    return null
  }
  return {
    id,
    provider: asString(record['provider']) ?? 'comitet',
    kind: asString(record['kind']) ?? 'sale',
    amountKopecks: asNonNegativeInt(record['amountKopecks']) ?? 0,
    status: asString(record['status']) ?? 'blocked_external',
    fiscalDocNo: asString(record['fiscalDocNo']),
    errorCode: asString(record['errorCode']),
  }
}

export function normalizePayment(value: unknown): PaymentDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    return null
  }
  const method = isPaymentMethod(record['method']) ? record['method'] : 'cash'
  return {
    id,
    orderId: asString(record['orderId']) ?? '',
    method,
    amountKopecks: asNonNegativeInt(record['amountKopecks']) ?? 0,
    status: isPaymentStatus(record['status']) ? record['status'] : 'unknown',
    comment: asString(record['comment']),
    paidAt: asString(record['paidAt']),
    createdAt: asString(record['createdAt']) ?? '',
    requestId: asString(record['requestId']),
    terminalCommand: normalizeTerminalCommand(record['terminalCommand']),
    fiscalReceipt: normalizeFiscalReceipt(record['fiscalReceipt']),
  }
}

export function normalizeRefund(value: unknown): RefundDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    return null
  }
  return {
    id,
    orderId: asString(record['orderId']) ?? '',
    paymentId: asString(record['paymentId']) ?? '',
    method: isPaymentMethod(record['method']) ? record['method'] : 'cash',
    amountKopecks: asNonNegativeInt(record['amountKopecks']) ?? 0,
    status: isRefundStatus(record['status']) ? record['status'] : 'unknown' as RefundStatus,
    reason: asString(record['reason']) ?? '',
    createdAt: asString(record['createdAt']) ?? '',
    requestId: asString(record['requestId']),
  }
}

function readServerBalance(value: unknown): { balance: number | null; total: number | null; status: PaymentStatusKind | null } {
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return { balance: value, total: null, status: null }
  }
  const record = asRecord(value)
  if (!record) {
    return { balance: null, total: null, status: null }
  }
  const statusValue = record['paymentStatus']
  const status: PaymentStatusKind | null =
    statusValue === 'unpaid' || statusValue === 'partial' || statusValue === 'paid' || statusValue === 'overpaid'
      ? statusValue
      : null
  return {
    balance: asInt(record['balanceKopecks']) ?? asInt(record['balance']),
    total: asInt(record['totalKopecks']) ?? asInt(record['totalRetailKopecks']),
    status,
  }
}

export function normalizeOrderPayments(payload: unknown): OrderPaymentsDto {
  const record = asRecord(payload)
  if (!record || (!Array.isArray(record['payments']) && !Array.isArray(record['refunds']))) {
    throw invalidResponse('Сервер вернул неожиданный ответ по оплатам заказа. Обновите страницу.')
  }
  const payments = asArray(record['payments'])
    .map(normalizePayment)
    .filter((payment): payment is PaymentDto => payment !== null)
  const refunds = asArray(record['refunds'])
    .map(normalizeRefund)
    .filter((refund): refund is RefundDto => refund !== null)
  const server = readServerBalance(record['balance'])
  const serverStatusValue = record['paymentStatus']
  const serverPaymentStatus: PaymentStatusKind | null =
    server.status ??
    (serverStatusValue === 'unpaid' ||
    serverStatusValue === 'partial' ||
    serverStatusValue === 'paid' ||
    serverStatusValue === 'overpaid'
      ? serverStatusValue
      : null)

  return {
    payments,
    refunds,
    serverBalanceKopecks: server.balance,
    serverTotalKopecks:
      server.total ?? asNonNegativeInt(record['totalRetailKopecks']) ?? asNonNegativeInt(record['orderTotalKopecks']),
    serverPaymentStatus,
    terminal: normalizeTerminalStatus(record['terminal']),
    fiscal: normalizeTerminalStatus(record['fiscal']),
  }
}

function normalizeFinanceEntry(value: unknown): FinanceEntryDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const occurredAt = record ? asLabel(record['occurredAt']) : null
  const amountKopecks = record ? asInt(record['amountKopecks']) : null
  // Запись журнала без даты/суммы бесполезна и не должна «притворяться» операцией.
  if (!record || !id || !occurredAt || amountKopecks === null) {
    return null
  }
  const kindValue = record['kind']
  const kind: FinancialKind =
    kindValue === 'income' || kindValue === 'expense' || kindValue === 'refund' || kindValue === 'reversal'
      ? kindValue
      : 'expense'
  const accountValue = record['account']
  const account: Account =
    accountValue === 'cash' || accountValue === 'bank' || accountValue === 'terminal' || accountValue === 'online'
      ? accountValue
      : 'cash'
  const actor = asRecord(record['createdBy'])
  return {
    id,
    kind,
    categoryId: asString(record['categoryId']),
    categoryName:
      asString(record['categoryName']) ??
      (asRecord(record['category']) ? asString(asRecord(record['category'])?.['name']) : null),
    account,
    amountKopecks,
    occurredAt,
    comment: asString(record['comment']),
    source: asString(record['source']) ?? 'manual',
    orderId: asString(record['orderId']),
    paymentId: asString(record['paymentId']),
    refundId: asString(record['refundId']),
    reversalOfId: asString(record['reversalOfId']),
    createdByName: actor ? asString(actor['name']) : asString(record['createdByName']),
    createdAt: asString(record['createdAt']) ?? '',
  }
}

function normalizeFinanceCategory(value: unknown): FinanceCategoryDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const name = record ? asString(record['name']) : null
  if (!record || !id || !name) {
    return null
  }
  return {
    id,
    kind: record['kind'] === 'expense' ? 'expense' : 'income',
    name,
    active: asBool(record['active']),
  }
}

function normalizeSummary(payload: unknown): FinanceSummaryDto {
  const record = asRecord(payload)
  if (!record) {
    throw invalidResponse('Сервер вернул неожиданный ответ итогов. Обновите страницу.')
  }
  return {
    incomeKopecks: asInt(record['income']) ?? asInt(record['incomeKopecks']) ?? 0,
    expenseKopecks: asInt(record['expense']) ?? asInt(record['expenseKopecks']) ?? 0,
    refundsKopecks: asInt(record['refunds']) ?? asInt(record['refundsKopecks']) ?? 0,
    netKopecks: asInt(record['net']) ?? asInt(record['netKopecks']) ?? 0,
  }
}

// ── оплаты заказа ───────────────────────────────────────────────────────────

export async function getOrderPayments(orderId: string): Promise<OrderPaymentsDto> {
  return normalizeOrderPayments(await apiFetch<unknown>(`/orders/${encodeURIComponent(orderId)}/payments`))
}

export async function createPayment(orderId: string, input: CreatePaymentInput): Promise<PaymentDto> {
  const payload = await apiFetch<unknown>(`/orders/${encodeURIComponent(orderId)}/payments`, {
    method: 'POST',
    json: {
      method: input.method,
      amountKopecks: input.amountKopecks,
      requestId: input.requestId,
      ...(input.comment ? { comment: input.comment } : {}),
    },
  })
  const payment = normalizePayment(readNested(payload, 'payment'))
  if (!payment) {
    throw invalidResponse('Сервер вернул неожиданный ответ по платежу.')
  }
  return payment
}

export async function refundPayment(paymentId: string, input: CreateRefundInput): Promise<RefundDto> {
  const payload = await apiFetch<unknown>(`/payments/${encodeURIComponent(paymentId)}/refunds`, {
    method: 'POST',
    json: { amountKopecks: input.amountKopecks, requestId: input.requestId, reason: input.reason },
  })
  const refund = normalizeRefund(readNested(payload, 'refund'))
  if (!refund) {
    throw invalidResponse('Сервер вернул неожиданный ответ по возврату.')
  }
  return refund
}

export async function cancelPayment(paymentId: string): Promise<void> {
  await apiFetch<unknown>(`/payments/${encodeURIComponent(paymentId)}/cancel`, { method: 'POST' })
}

export async function getTerminalStatus(): Promise<TerminalStatusDto> {
  const payload = await apiFetch<unknown>('/terminal/status')
  return normalizeTerminalStatus(payload) ?? { status: 'blocked_external', provider: 'alfa', reason: null, missing: [] }
}

export async function getFiscalStatus(): Promise<FiscalStatusDto> {
  const payload = await apiFetch<unknown>('/fiscal/status')
  return normalizeTerminalStatus(payload) ?? { status: 'blocked_external', provider: 'comitet', reason: null, missing: [] }
}

// ── финансовый журнал ──────────────────────────────────────────────────────

export async function listFinanceEntries(params: FinanceEntriesParams = {}): Promise<FinanceEntryDto[]> {
  const query = new URLSearchParams()
  if (params.from) query.set('from', params.from)
  if (params.to) query.set('to', params.to)
  if (params.kind) query.set('kind', params.kind)
  query.set('limit', String(Math.min(200, Math.max(1, Math.trunc(params.limit ?? 100)))))
  const payload = await apiFetch<unknown>(`/finance/entries?${query.toString()}`)
  return readItems(payload)
    .map(normalizeFinanceEntry)
    .filter((entry): entry is FinanceEntryDto => entry !== null)
}

export async function createFinanceEntry(input: CreateFinanceEntryInput): Promise<FinanceEntryDto> {
  const payload = await apiFetch<unknown>('/finance/entries', {
    method: 'POST',
    json: {
      kind: input.kind,
      ...(input.categoryId ? { categoryId: input.categoryId } : {}),
      account: input.account,
      amountKopecks: input.amountKopecks,
      occurredAt: input.occurredAt,
      ...(input.comment ? { comment: input.comment } : {}),
    },
  })
  const entry = normalizeFinanceEntry(readNested(payload, 'entry'))
  if (!entry) {
    throw invalidResponse('Сервер вернул неожиданный ответ по финансовой записи.')
  }
  return entry
}

export async function reverseFinanceEntry(entryId: string, reason: string): Promise<FinanceEntryDto> {
  const payload = await apiFetch<unknown>(`/finance/entries/${encodeURIComponent(entryId)}/reverse`, {
    method: 'POST',
    json: { reason },
  })
  const entry = normalizeFinanceEntry(readNested(payload, 'entry'))
  if (!entry) {
    throw invalidResponse('Сервер вернул неожиданный ответ по сторно.')
  }
  return entry
}

export async function listFinanceCategories(): Promise<FinanceCategoryDto[]> {
  const payload = await apiFetch<unknown>('/finance/categories')
  return readItems(payload)
    .map(normalizeFinanceCategory)
    .filter((category): category is FinanceCategoryDto => category !== null)
}

export async function createFinanceCategory(input: { kind: 'income' | 'expense'; name: string }): Promise<FinanceCategoryDto> {
  const payload = await apiFetch<unknown>('/finance/categories', { method: 'POST', json: input })
  const category = normalizeFinanceCategory(readNested(payload, 'category'))
  if (!category) {
    throw invalidResponse('Сервер вернул неожиданный ответ по категории.')
  }
  return category
}

export async function updateFinanceCategory(
  id: string,
  input: { name?: string; active?: boolean },
): Promise<FinanceCategoryDto> {
  const payload = await apiFetch<unknown>(`/finance/categories/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    json: input,
  })
  const category = normalizeFinanceCategory(readNested(payload, 'category'))
  if (!category) {
    throw invalidResponse('Сервер вернул неожиданный ответ по категории.')
  }
  return category
}

export async function getFinanceSummary(params: { from?: string; to?: string } = {}): Promise<FinanceSummaryDto> {
  const query = new URLSearchParams()
  if (params.from) query.set('from', params.from)
  if (params.to) query.set('to', params.to)
  const suffix = query.toString() ? `?${query.toString()}` : ''
  return normalizeSummary(await apiFetch<unknown>(`/finance/summary${suffix}`))
}

// ── ошибки ──────────────────────────────────────────────────────────────────

const FINANCE_ERROR_HINTS: Record<string, string> = {
  ORDER_NOT_PAID: 'Заказ не оплачен: сначала примите оплату (или владелец явно разрешит выдачу с долгом).',
  VERSION_CONFLICT: 'Данные устарели: обновите карточку/журнал и повторите действие.',
  REQUEST_ID_CONFLICT: 'С этим ключом уже создана другая запись. Обновите данные.',
  REFUND_EXCEEDS_PAYMENT: 'Возврат больше суммы платежа (за вычетом уже возвращённого).',
  PAYMENT_EXCEEDS_ORDER: 'Сумма превышает остаток к оплате — проверьте сумму.',
  DUPLICATE_REVERSAL: 'Эта запись уже сторнирована.',
  ALREADY_REVERSED: 'Эта запись уже сторнирована.',
  INVALID_STATE: 'Действие недоступно в текущем статусе платежа.',
  INVALID_TRANSITION: 'Действие недоступно в текущем статусе платежа.',
}

/** Ошибка «заказ не оплачен при выдаче» — её показываем с балансом. */
export function isOrderNotPaid(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'ORDER_NOT_PAID'
}

export function describeFinanceError(error: unknown): string {
  if (error instanceof ApiError) {
    return FINANCE_ERROR_HINTS[error.code] ?? describeOrderError(error)
  }
  return describeOrderError(error)
}

export { isVersionConflict }
