/**
 * Модель денег заказа и финансового журнала: баланс, статус оплаты,
 * правило выдачи при долге, валидация форм, итоги журнала.
 *
 * Источник истины — сервер; здесь чистые функции для UI и тестов.
 * Успех = только `succeeded`; `pending`/`blocked_external`/`unknown` не меняют баланс.
 */

import {
  ACCOUNT_LABELS,
  FINANCIAL_KINDS,
  MANUAL_PAYMENT_METHODS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type Account,
  type FinanceEntryDto,
  type FinanceSummaryDto,
  type FinancialKind,
  type OrderPaymentsDto,
  type PaymentDto,
  type PaymentMethod,
  type PaymentStatusKind,
  type RefundDto,
} from './finance-api'
import { sumKopecks } from './money'
import { parseMoneyInput } from './money-input'
import { can, type Role } from './rbac'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'

// ── баланс и статус ─────────────────────────────────────────────────────────

export interface BalanceState {
  totalKopecks: number
  paidKopecks: number
  refundedKopecks: number
  /** total − paid + refunded; >0 — долг, <0 — переплата. */
  balanceKopecks: number
  paymentStatus: PaymentStatusKind
}

/** Баланс строго по контракту: только succeeded-платежи и возвраты. */
export function calculateOrderBalance(
  orderTotalKopecks: number,
  payments: readonly PaymentDto[],
  refunds: readonly RefundDto[],
): BalanceState {
  const total = Number.isSafeInteger(orderTotalKopecks) && orderTotalKopecks > 0 ? orderTotalKopecks : 0
  const paid = sumKopecks(payments.filter((payment) => payment.status === 'succeeded').map((payment) => payment.amountKopecks))
  const refunded = sumKopecks(refunds.filter((refund) => refund.status === 'succeeded').map((refund) => refund.amountKopecks))
  const paidSafe = Number.isNaN(paid) ? 0 : paid
  const refundedSafe = Number.isNaN(refunded) ? 0 : refunded
  const netPaid = paidSafe - refundedSafe
  const balanceKopecks = total - netPaid

  let paymentStatus: PaymentStatusKind
  if (total <= 0 || netPaid <= 0) {
    paymentStatus = total > 0 && netPaid < 0 ? 'overpaid' : 'unpaid'
  } else if (netPaid < total) {
    paymentStatus = 'partial'
  } else if (netPaid === total) {
    paymentStatus = 'paid'
  } else {
    paymentStatus = 'overpaid'
  }

  return { totalKopecks: total, paidKopecks: paidSafe, refundedKopecks: refundedSafe, balanceKopecks, paymentStatus }
}

/** Баланс заказа с учётом ответа API (серверные поля — только сверить/дополнить). */
export function resolveOrderBalance(orderTotalKopecks: number, data: OrderPaymentsDto | undefined): BalanceState {
  const fromEvents = calculateOrderBalance(orderTotalKopecks, data?.payments ?? [], data?.refunds ?? [])
  if (!data) {
    return fromEvents
  }
  const serverTotal = data.serverTotalKopecks !== null && data.serverTotalKopecks > 0 ? data.serverTotalKopecks : null
  if (serverTotal !== null && serverTotal !== fromEvents.totalKopecks) {
    return calculateOrderBalance(serverTotal, data.payments, data.refunds)
  }
  return fromEvents
}

export const PAYMENT_STATUS_META: Record<PaymentStatusKind, { label: string; tone: BadgeTone }> = {
  unpaid: { label: 'Не оплачен', tone: 'danger' },
  partial: { label: 'Частично оплачен', tone: 'warning' },
  paid: { label: 'Оплачен', tone: 'success' },
  overpaid: { label: 'Переплата', tone: 'accent' },
}

export function paymentMethodLabel(method: PaymentMethod): string {
  return PAYMENT_METHOD_LABELS[method]
}

export function isManualPaymentMethod(method: PaymentMethod): boolean {
  return (MANUAL_PAYMENT_METHODS as readonly string[]).includes(method)
}

// ── правило выдачи при задолженности ───────────────────────────────────────

export interface IssueMoneyGate {
  kind: 'allowed' | 'debt_override' | 'blocked'
  balanceKopecks: number
  reason: string
}

/**
 * Денежный гейт для «Выдать»:
 * - долга нет → allowed;
 * - долг есть и роль owner → явная выдача с долгом (reason обязателен);
 * - иначе → blocked с объяснением.
 * Права warehouse:write проверяются отдельно (availableOrderActions).
 */
export function issueMoneyGate(balance: BalanceState, role: Role): IssueMoneyGate {
  if (balance.balanceKopecks <= 0) {
    return { kind: 'allowed', balanceKopecks: balance.balanceKopecks, reason: '' }
  }
  if (role === 'owner') {
    return {
      kind: 'debt_override',
      balanceKopecks: balance.balanceKopecks,
      reason: 'Владелец может явно выдать заказ с долгом, указав причину. Действие попадёт в аудит.',
    }
  }
  return {
    kind: 'blocked',
    balanceKopecks: balance.balanceKopecks,
    reason: 'Заказ не оплачен: сначала примите оплату. Выдача с долгом доступна только владельцу и только явно.',
  }
}

/** Принимать оплату/возврат может роль с правом orders:payment. */
export function canTakePayments(role: Role): boolean {
  return can(role, 'orders:payment')
}

/** Вести финансовый журнал может роль с правом finance:write. */
export function canManageFinance(role: Role): boolean {
  return can(role, 'finance:write')
}

export function canReadFinance(role: Role): boolean {
  return can(role, 'finance:read')
}

// ── платежи/возвраты: суммы и формы ────────────────────────────────────────

export function refundableAmount(payment: PaymentDto, refunds: readonly RefundDto[]): number {
  if (payment.status !== 'succeeded') {
    return 0
  }
  const refunded = refunds
    .filter((refund) => refund.paymentId === payment.id && refund.status === 'succeeded')
    .reduce((sum, refund) => sum + refund.amountKopecks, 0)
  return Math.max(0, payment.amountKopecks - refunded)
}

export interface FormValidation<T> {
  ok: boolean
  errors: Record<string, string>
  message?: string
  values?: T
}

export interface PaymentFormInput {
  method: PaymentMethod
  amountInput: string
  comment?: string
}

export function validatePaymentForm(
  input: PaymentFormInput,
): FormValidation<{ method: PaymentMethod; amountKopecks: number; comment?: string }> {
  const errors: Record<string, string> = {}
  if (!(PAYMENT_METHODS as readonly string[]).includes(input.method)) {
    errors['method'] = 'Выберите способ оплаты'
  }
  const amount = parseMoneyInput(input.amountInput)
  if (amount === undefined) {
    errors['amount'] = 'Укажите сумму оплаты'
  } else if (amount === null) {
    errors['amount'] = 'Сумма — число в рублях, например 1 500 или 1500,50'
  } else if (amount <= 0) {
    errors['amount'] = 'Сумма должна быть больше нуля'
  }

  const ok = Object.keys(errors).length === 0
  return {
    ok,
    errors,
    ...(ok
      ? { values: { method: input.method, amountKopecks: amount as number, ...(input.comment?.trim() ? { comment: input.comment.trim() } : {}) } }
      : { message: Object.values(errors)[0] }),
  }
}

export interface RefundFormInput {
  amountInput: string
  reason: string
  payment: PaymentDto
  refunds: readonly RefundDto[]
}

export function validateRefundForm(
  input: RefundFormInput,
): FormValidation<{ amountKopecks: number; reason: string }> {
  const errors: Record<string, string> = {}
  const max = refundableAmount(input.payment, input.refunds)
  const amount = parseMoneyInput(input.amountInput)
  if (max <= 0) {
    errors['amount'] = 'По этому платежу возвращать нечего'
  } else if (amount === undefined) {
    errors['amount'] = 'Укажите сумму возврата'
  } else if (amount === null) {
    errors['amount'] = 'Сумма — число в рублях'
  } else if (amount <= 0) {
    errors['amount'] = 'Сумма должна быть больше нуля'
  } else if (amount > max) {
    errors['amount'] = `Можно вернуть не больше ${max} копеек`
  }
  if (input.reason.trim().length < 2) {
    errors['reason'] = 'Укажите причину возврата'
  }

  const ok = Object.keys(errors).length === 0
  return {
    ok,
    errors,
    ...(ok ? { values: { amountKopecks: amount as number, reason: input.reason.trim() } } : { message: Object.values(errors)[0] }),
  }
}

export function validateDebtReason(reason: string): FormValidation<{ reason: string }> {
  const trimmed = reason.trim()
  if (trimmed.length < 3) {
    return { ok: false, errors: { reason: 'Укажите причину выдачи с долгом (минимум 3 символа)' }, message: 'Укажите причину' }
  }
  return { ok: true, errors: {}, values: { reason: trimmed } }
}

// ── финансовый журнал ──────────────────────────────────────────────────────

export interface JournalFilters {
  from?: string
  to?: string
  kind?: FinancialKind
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function isValidDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) {
    return false
  }
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function asDate(value: unknown): string | undefined {
  return typeof value === 'string' && isValidDate(value) ? value : undefined
}

function asKind(value: unknown): FinancialKind | undefined {
  return typeof value === 'string' && (FINANCIAL_KINDS as readonly string[]).includes(value)
    ? (value as FinancialKind)
    : undefined
}

/** Разбор URL-фильтров журнала; мусор отбрасывается. */
export function parseJournalSearch(raw: Record<string, unknown>): JournalFilters {
  const filters: JournalFilters = {}
  const from = asDate(raw['from'])
  const to = asDate(raw['to'])
  const kind = asKind(raw['kind'])
  if (from) filters.from = from
  if (to) filters.to = to
  if (kind) filters.kind = kind
  return filters
}

export function journalSearchWith(filters: JournalFilters): Record<string, string> {
  const search: Record<string, string> = {}
  if (filters.from) search['from'] = filters.from
  if (filters.to) search['to'] = filters.to
  if (filters.kind) search['kind'] = filters.kind
  return search
}

export function journalQueryString(filters: JournalFilters, limit = 100): string {
  const query = new URLSearchParams()
  if (filters.from) query.set('from', filters.from)
  if (filters.to) query.set('to', filters.to)
  if (filters.kind) query.set('kind', filters.kind)
  query.set('limit', String(limit))
  return query.toString()
}

/** Резервный расчёт итогов по записям (если /finance/summary недоступен). */
export function summarizeEntries(entries: readonly FinanceEntryDto[]): FinanceSummaryDto {
  let income = 0
  let expense = 0
  let refunds = 0
  for (const entry of entries) {
    switch (entry.kind) {
      case 'income':
        income += entry.amountKopecks
        break
      case 'expense':
        expense += entry.amountKopecks
        break
      case 'refund':
        refunds += Math.abs(entry.amountKopecks)
        break
      case 'reversal':
        if (entry.amountKopecks < 0) expense += Math.abs(entry.amountKopecks)
        else income += entry.amountKopecks
        break
    }
  }
  return {
    incomeKopecks: income,
    expenseKopecks: expense,
    refundsKopecks: refunds,
    netKopecks: income - expense - refunds,
  }
}

export const ENTRY_KIND_META: Record<FinancialKind, { label: string; tone: BadgeTone }> = {
  income: { label: 'Доход', tone: 'success' },
  expense: { label: 'Расход', tone: 'warning' },
  refund: { label: 'Возврат', tone: 'danger' },
  reversal: { label: 'Сторно', tone: 'neutral' },
}

export function entryKindLabel(kind: FinancialKind): string {
  return ENTRY_KIND_META[kind].label
}

export function accountLabel(account: Account): string {
  return ACCOUNT_LABELS[account] ?? account
}

export function entrySourceLabel(entry: Pick<FinanceEntryDto, 'source'>): string {
  switch (entry.source) {
    case 'payment':
      return 'Платёж по заказу'
    case 'refund':
      return 'Возврат по заказу'
    case 'reversal':
      return 'Сторно записи'
    default:
      return 'Вручную'
  }
}

/** Знак суммы для отображения: доход +, расход/возврат −; сторно — как записано. */
export function entryDisplayAmount(entry: FinanceEntryDto): number {
  const absolute = Math.abs(entry.amountKopecks)
  switch (entry.kind) {
    case 'income':
      return absolute
    case 'expense':
    case 'refund':
      return -absolute
    default:
      return entry.amountKopecks
  }
}

export interface ManualEntryInput {
  kind: 'income' | 'expense'
  categoryId?: string
  account: Account
  amountInput: string
  occurredAt: string
  comment?: string
}

export interface ManualEntryCategory {
  id: string
  kind: 'income' | 'expense'
  active: boolean
}

export function validateManualEntryForm(
  input: ManualEntryInput,
  categories: readonly ManualEntryCategory[],
): FormValidation<{ kind: 'income' | 'expense'; categoryId?: string; account: Account; amountKopecks: number; occurredAt: string; comment?: string }> {
  const errors: Record<string, string> = {}
  const amount = parseMoneyInput(input.amountInput)
  if (amount === undefined) {
    errors['amount'] = 'Укажите сумму'
  } else if (amount === null || amount <= 0) {
    errors['amount'] = 'Сумма — положительное число в рублях'
  }
  if (!isValidDate(input.occurredAt)) {
    errors['occurredAt'] = 'Дата — в формате ГГГГ-ММ-ДД'
  }
  if (input.categoryId) {
    const category = categories.find((entry) => entry.id === input.categoryId)
    if (!category || category.kind !== input.kind || !category.active) {
      errors['categoryId'] = 'Выберите активную категорию этого вида'
    }
  }
  const ok = Object.keys(errors).length === 0
  return {
    ok,
    errors,
    ...(ok
      ? {
          values: {
            kind: input.kind,
            ...(input.categoryId ? { categoryId: input.categoryId } : {}),
            account: input.account,
            amountKopecks: amount as number,
            occurredAt: input.occurredAt,
            ...(input.comment?.trim() ? { comment: input.comment.trim() } : {}),
          },
        }
      : { message: Object.values(errors)[0] }),
  }
}

/** Состояние источника оплаты: ready / blocked_external с причиной и missing. */
export function integrationStatusLabel(status: { status: 'ready' | 'blocked_external'; reason: string | null; missing: readonly string[] }): string {
  if (status.status === 'ready') {
    return 'готов'
  }
  const missing = status.missing.length > 0 ? ` (нет: ${status.missing.join(', ')})` : ''
  return status.reason ? `${status.reason}${missing}` : `нет доступа${missing}`
}
