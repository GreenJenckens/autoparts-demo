/**
 * Модель закупочного учёта (10J2): налоговый профиль, проверка первички,
 * распределение оплат и сторно. Это подготовка данных, не налоговый регистр.
 */

import {
  PURCHASE_REGIMES,
  PURCHASE_VAT_BASES,
  type PurchaseAllocationDto,
  type PurchaseExpenseChoiceDto,
  type PurchaseRegisterLineDto,
  type PurchaseTaxProfileDto,
  type PurchaseTaxRegime,
  type PurchaseVatBasis,
} from './purchases-api'
import { can, type Role } from './rbac'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'

export const PURCHASE_REGIME_LABELS: Record<PurchaseTaxRegime, string> = {
  ausn_income: 'АУСН «Доходы»',
  usn_income_expenses: 'УСН «Доходы минус расходы»',
}

export const PURCHASE_VAT_BASIS_LABELS: Record<PurchaseVatBasis, string> = {
  included_nonrecoverable: 'НДС включён в стоимость (не вычитается)',
  excluded_recoverable: 'НДС исключён из стоимости (возмещаемый)',
}

export const PURCHASE_TAX_METHOD_LABEL = 'unit_cost — себестоимость партии'

export const PURCHASE_HONEST_NOTE =
  'Это подготовка закупочных данных для бухгалтера, не налоговый регистр и не КУДиР. Суммы не подтверждены бухгалтером; налоговые расчёты не выполняются.'

export const PURCHASE_LIMITATIONS = [
  'Это не налоговый регистр и не готовая КУДиР: налоги/НДС не рассчитываются, нужна проверка бухгалтера.',
  'Схема хранит только RUB; иностранные валюты не поддерживаются.',
  'Нет ИНН/юрлица поставщика и нет списаний (writeoff): идентификация — supplierId, учтены четыре вида движений.',
  'Привязка расхода не отправляет деньги и не создаёт повторный расход; distribution — только разноска уже существующего расхода.',
  'АУСН «Доходы»: закупки не уменьшают налоговую базу (taxDoesNotReduce=true), налоговый расход остаётся нулевым.',
] as const

export type VerificationState = 'unverified' | 'confirmed'

export function verificationMeta(line: Pick<PurchaseRegisterLineDto, 'verification'>): {
  state: VerificationState
  label: string
  tone: BadgeTone
} {
  return line.verification.confirmed
    ? { state: 'confirmed', label: 'первичка подтверждена', tone: 'success' }
    : { state: 'unverified', label: 'первичка не подтверждена', tone: 'warning' }
}

export function allocationActive(allocation: Pick<PurchaseAllocationDto, 'reversed' | 'reversalOf'>): boolean {
  return !allocation.reversed && allocation.reversalOf === null
}

export function activeAllocations(line: Pick<PurchaseRegisterLineDto, 'allocations'>): PurchaseAllocationDto[] {
  return line.allocations.filter(allocationActive)
}

export interface PurchaseProfileForm {
  regime: PurchaseTaxRegime
  vatCostBasis: PurchaseVatBasis
  effectiveFrom: string
  confirmed: boolean
}

export function emptyPurchaseProfileForm(): PurchaseProfileForm {
  return { regime: 'usn_income_expenses', vatCostBasis: 'included_nonrecoverable', effectiveFrom: todayDemoCity(), confirmed: false }
}

export function profileToForm(profile: PurchaseTaxProfileDto | null): PurchaseProfileForm {
  if (!profile) return emptyPurchaseProfileForm()
  return {
    regime: profile.regime,
    vatCostBasis: profile.vatCostBasis,
    effectiveFrom: profile.effectiveFrom,
    confirmed: true,
  }
}

export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export interface PurchaseProfileValidation {
  ok: boolean
  errors: { regime?: string; vatCostBasis?: string; effectiveFrom?: string; confirmed?: string }
  draft?: { regime: PurchaseTaxRegime; method: 'unit_cost'; vatCostBasis: PurchaseVatBasis; effectiveFrom: string; confirmed: true }
}

export function validatePurchaseProfileForm(form: PurchaseProfileForm, current: PurchaseTaxProfileDto | null): PurchaseProfileValidation {
  const errors: PurchaseProfileValidation['errors'] = {}
  if (!(PURCHASE_REGIMES as readonly string[]).includes(form.regime)) errors.regime = 'Выберите налоговый режим'
  if (!(PURCHASE_VAT_BASES as readonly string[]).includes(form.vatCostBasis)) errors.vatCostBasis = 'Выберите основу учёта НДС'
  if (!isCalendarDate(form.effectiveFrom)) errors.effectiveFrom = 'Дата начала: существующая дата ГГГГ-ММ-ДД'
  if (form.regime === 'ausn_income' && form.vatCostBasis !== 'included_nonrecoverable') {
    errors.vatCostBasis = 'Для АУСН «Доходы» допустима только стоимость без вычета НДС'
  }
  if (!form.confirmed) errors.confirmed = 'Подтвердите, что профиль соответствует фактическому налоговому учёту'
  const ok = Object.keys(errors).length === 0
  return {
    ok,
    errors,
    ...(ok
      ? { draft: { regime: form.regime, method: 'unit_cost', vatCostBasis: form.vatCostBasis, effectiveFrom: form.effectiveFrom, confirmed: true } }
      : {}),
  }
}

export interface PurchaseFilters {
  from: string
  to: string
  query: string
  page: number
}

function datePartsDemoCity(date: Date): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Etc/GMT-6', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? '0')
  return { year: get('year'), month: get('month') }
}

export function todayDemoCity(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Etc/GMT-6', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function defaultPurchaseFilters(now: Date = new Date()): PurchaseFilters {
  const { year, month } = datePartsDemoCity(now)
  return {
    from: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`,
    to: todayDemoCity(now),
    query: '',
    page: 1,
  }
}

export function validatePurchasePeriod(from: string, to: string): string | null {
  if (!isCalendarDate(from)) return 'Начало периода: существующая дата ГГГГ-ММ-ДД'
  if (!isCalendarDate(to)) return 'Конец периода: существующая дата ГГГГ-ММ-ДД'
  if (to < from) return 'Конец периода не раньше начала'
  return null
}

// ── суммы ──────────────────────────────────────────────────────────────────

export function feeStringToKopecks(value: string | null): bigint | null {
  if (value === null) return null
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/u.exec(value.trim())
  if (!match) return null
  return (match[1] === '-' ? BigInt(-1) : BigInt(1)) * (BigInt(match[2] ?? '0') * BigInt(100) + BigInt((match[3] ?? '').padEnd(2, '0')))
}

export function formatRub(value: string | null): string {
  const kopecks = feeStringToKopecks(value)
  if (kopecks === null) return '—'
  const negative = kopecks < BigInt(0)
  const absolute = negative ? -kopecks : kopecks
  const grouped = (absolute / BigInt(100)).toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ' ')
  return `${negative ? '−' : ''}${grouped},${String(absolute % BigInt(100)).padStart(2, '0')} ₽`
}

export function validPositiveRub(value: string): boolean {
  return /^(?!0+(?:[.,]0{1,2})?$)\d{1,12}(?:[.,]\d{1,2})?$/u.test(value.trim())
}

// ── verification ───────────────────────────────────────────────────────────

export interface VerificationForm {
  confirmed: boolean
  reason: string
  supplierDocumentNumber: string
  supplierDocumentDate: string
}

export function initialVerificationForm(line: PurchaseRegisterLineDto): VerificationForm {
  return {
    confirmed: line.verification.confirmed,
    reason: line.verification.reason,
    supplierDocumentNumber: line.verification.supplierDocumentNumber,
    supplierDocumentDate: line.verification.supplierDocumentDate,
  }
}

export interface VerificationValidation {
  ok: boolean
  errors: { reason?: string; supplierDocumentNumber?: string; supplierDocumentDate?: string }
}

export function validateVerificationForm(form: VerificationForm): VerificationValidation {
  const errors: VerificationValidation['errors'] = {}
  const reason = form.reason.trim()
  if (reason.length < 2 || reason.length > 500) errors.reason = 'Основание: 2–500 символов'
  const number = form.supplierDocumentNumber.trim()
  if (number.length > 160) errors.supplierDocumentNumber = 'Номер документа — не длиннее 160 символов'
  if (form.supplierDocumentDate.length > 0 && !isCalendarDate(form.supplierDocumentDate)) {
    errors.supplierDocumentDate = 'Дата документа: существующая дата ГГГГ-ММ-ДД'
  }
  if (form.confirmed && (number.length === 0 || form.supplierDocumentDate.length === 0)) {
    if (number.length === 0) errors.supplierDocumentNumber = 'Для подтверждения нужен номер документа поставщика'
    if (form.supplierDocumentDate.length === 0) errors.supplierDocumentDate = 'Для подтверждения нужна дата документа поставщика'
  }
  return { ok: Object.keys(errors).length === 0, errors }
}

// ── allocation/reverse ─────────────────────────────────────────────────────

export interface AllocationForm {
  expenseEntryId: string
  amount: string
  occurredAt: string
  reason: string
}

export function initialAllocationForm(line: PurchaseRegisterLineDto, expenses: readonly PurchaseExpenseChoiceDto[], now: Date = new Date()): AllocationForm {
  const expense = expenses.find((item) => feeStringToKopecks(item.available) !== null && (feeStringToKopecks(item.available) ?? BigInt(0)) > BigInt(0))
  const amount = expense && line.unpaid !== '0.00' ? line.unpaid : (expense?.available ?? '')
  return { expenseEntryId: expense?.id ?? '', amount, occurredAt: todayDemoCity(now), reason: '' }
}

export interface AllocationValidation {
  ok: boolean
  errors: { expenseEntryId?: string; amount?: string; occurredAt?: string; reason?: string }
}

export function validateAllocationForm(form: AllocationForm, expenses: readonly PurchaseExpenseChoiceDto[]): AllocationValidation {
  const errors: AllocationValidation['errors'] = {}
  const expense = expenses.find((item) => item.id === form.expenseEntryId)
  if (!expense) errors.expenseEntryId = 'Выберите доступный расход'
  if (!validPositiveRub(form.amount)) errors.amount = 'Сумма: больше нуля, рубли, ≤2 знаков'
  else if (expense) {
    const amount = feeStringToKopecks(form.amount.trim().replace(',', '.')) ?? BigInt(0)
    const available = feeStringToKopecks(expense.available) ?? BigInt(0)
    if (amount > available) errors.amount = `Сумма превышает доступный остаток ${formatRub(expense.available)}`
  }
  if (form.occurredAt.length > 0 && !isCalendarDate(form.occurredAt)) errors.occurredAt = 'Дата: существующая дата ГГГГ-ММ-ДД'
  const reason = form.reason.trim()
  if (reason.length < 2 || reason.length > 500) errors.reason = 'Основание: 2–500 символов'
  return { ok: Object.keys(errors).length === 0, errors }
}

export function validateReverseForm(reason: string): string | null {
  const text = reason.trim()
  if (text.length < 2 || text.length > 500) return 'Основание сторно: 2–500 символов'
  return null
}

export function pendingReasonLabel(reason: string): string {
  const labels: Record<string, string> = {
    not_verified: 'первичка не подтверждена',
    unpaid: 'нет оплаты',
    unsold: 'не реализовано',
    tax_regime_ausn: 'АУСН: не уменьшает налоговую базу',
    no_profile: 'нет подтверждённого налогового профиля',
    pending_verification: 'ожидает проверки первички',
  }
  return labels[reason] ?? reason
}

export function lineVerificationVersion(line: PurchaseRegisterLineDto): number {
  return line.verification.version
}

export function canManagePurchases(role: Role): boolean {
  return can(role, 'settings:manage')
}

export function totalPagesFromContext(context: { total: number; limit: number; totalPages: number }): number {
  return context.totalPages > 0 ? context.totalPages : Math.max(1, Math.ceil(context.total / Math.max(1, context.limit)))
}
