/**
 * Модель комиссий эквайринга (10J1): тарифы 5 методов, реестр оценок, ручное
 * подтверждение и backfill. estimated — оценка по тарифу, не банковский факт.
 */

import {
  FEE_STATUSES,
  PAYMENT_METHODS,
  REFUND_POLICIES,
  type FeeStatus,
  type FinanceFeeAssessmentDto,
  type FinanceFeeListDto,
  type FinanceFeeSettingsDto,
  type FinanceFeeTariffDto,
  type PaymentMethod,
  type RefundPolicy,
} from './finance-fees-api'
import { can, type Role } from './rbac'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Наличные',
  bank_transfer: 'Банковский перевод',
  terminal_card: 'Терминал (карта)',
  sbp: 'СБП',
  online_acquiring: 'Онлайн-эквайринг',
}

export const FEE_STATUS_META: Record<FeeStatus, { label: string; tone: BadgeTone; description: string }> = {
  unknown: {
    label: 'Неизвестно',
    tone: 'neutral',
    description: 'Оценка не рассчитана: тариф не настроен или операция была раньше даты начала действия тарифов.',
  },
  estimated: {
    label: 'Предварительная оценка',
    tone: 'warning',
    description: 'Оценка по тарифу — не банковский факт. Для подтверждения суммы нужно ручное подтверждение владельца.',
  },
  confirmed: {
    label: 'Подтверждено в CRM',
    tone: 'success',
    description: 'Сумма подтверждена владельцем, создана одна расходная проводка. Это локальный факт CRM, не банковская выписка.',
  },
}

export function feeStatusMeta(status: FeeStatus) {
  return FEE_STATUS_META[status]
}

export const REFUND_POLICY_LABELS: Record<RefundPolicy, string> = {
  retained: 'Удержать комиссию',
  proportional: 'Пропорционально возврату',
}

export const FEE_HONEST_NOTE =
  '«Предварительная оценка» — расчёт по вашему тарифу, не банковский факт и не выписка. «Подтверждено в CRM» — ручное подтверждение владельца с расходной проводкой. Реальных вызовов банка нет.'

export interface TariffForm {
  configured: boolean
  percent: string
  fixed: string
  minimum: string
  refundPolicy: RefundPolicy
  refundFixed: string
}

export interface FeeSettingsForm {
  effectiveFrom: string
  tariffs: Record<PaymentMethod, TariffForm>
}

function tariffToForm(tariff: FinanceFeeTariffDto): TariffForm {
  return {
    configured: tariff.configured,
    percent: tariff.percent,
    fixed: tariff.fixed,
    minimum: tariff.minimum,
    refundPolicy: tariff.refundPolicy,
    refundFixed: tariff.refundFixed,
  }
}

export function defaultTariffForm(configured = false): TariffForm {
  return { configured, percent: '0', fixed: '0.00', minimum: '0.00', refundPolicy: 'retained', refundFixed: '0.00' }
}

export function emptyFeeSettingsForm(): FeeSettingsForm {
  return {
    effectiveFrom: '1970-01-01',
    tariffs: Object.fromEntries(
      PAYMENT_METHODS.map((method) => [method, defaultTariffForm(method === 'cash')]),
    ) as Record<PaymentMethod, TariffForm>,
  }
}

export function settingsToFeeForm(settings: FinanceFeeSettingsDto): FeeSettingsForm {
  return {
    effectiveFrom: settings.effectiveFrom,
    tariffs: Object.fromEntries(
      PAYMENT_METHODS.map((method) => [method, tariffToForm(settings.tariffs[method])]),
    ) as Record<PaymentMethod, TariffForm>,
  }
}

export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function validPercent(value: string): boolean {
  return /^(?:100(?:[.,]0{1,4})?|\d{1,2}(?:[.,]\d{1,4})?)$/u.test(value.trim())
}

export function validRubMoney(value: string, allowZero = true): boolean {
  const pattern = allowZero ? /^\d{1,12}(?:[.,]\d{1,2})?$/u : /^(?!0+(?:[.,]0{1,2})?$)\d{1,12}(?:[.,]\d{1,2})?$/u
  return pattern.test(value.trim())
}

export interface FeeSettingsValidation {
  ok: boolean
  errors: Record<string, string>
  draft?: { effectiveFrom: string; tariffs: Record<PaymentMethod, FinanceFeeTariffDto> }
}

/** Валидация всех 5 тарифов: сервер проверяет даже выключенные тарифы. */
export function validateFeeSettingsForm(form: FeeSettingsForm): FeeSettingsValidation {
  const errors: Record<string, string> = {}
  if (!isCalendarDate(form.effectiveFrom)) errors['effectiveFrom'] = 'Укажите существующую дату начала действия в формате ГГГГ-ММ-ДД'
  for (const method of PAYMENT_METHODS) {
    const tariff = form.tariffs[method]
    if (!validPercent(tariff.percent)) errors[`${method}.percent`] = 'Процент — от 0 до 100, не более 4 знаков после запятой'
    if (!validRubMoney(tariff.fixed)) errors[`${method}.fixed`] = 'Фиксированная сумма: рубли, не более 2 знаков после запятой'
    if (!validRubMoney(tariff.minimum)) errors[`${method}.minimum`] = 'Минимум: рубли, не более 2 знаков после запятой'
    if (!validRubMoney(tariff.refundFixed)) errors[`${method}.refundFixed`] = 'Комиссия возврата: рубли, не более 2 знаков после запятой'
    if (!(REFUND_POLICIES as readonly string[]).includes(tariff.refundPolicy)) errors[`${method}.refundPolicy`] = 'Выберите правило возврата комиссии'
  }
  const ok = Object.keys(errors).length === 0
  if (!ok) return { ok, errors }
  const tariffs = Object.fromEntries(
    PAYMENT_METHODS.map((method) => {
      const tariff = form.tariffs[method]
      return [
        method,
        {
          configured: tariff.configured,
          percent: tariff.percent.trim().replace(',', '.'),
          fixed: tariff.fixed.trim().replace(',', '.'),
          minimum: tariff.minimum.trim().replace(',', '.'),
          refundFixed: tariff.refundFixed.trim().replace(',', '.'),
          refundPolicy: tariff.refundPolicy,
        },
      ]
    }),
  ) as Record<PaymentMethod, FinanceFeeTariffDto>
  return { ok, errors, draft: { effectiveFrom: form.effectiveFrom, tariffs } }
}

// ── суммы ──────────────────────────────────────────────────────────────────

/** Строка RUB от сервера («1234.56», возможно «-») → копейки BigInt. */
export function feeStringToKopecks(value: string | null): bigint | null {
  if (value === null) return null
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/u.exec(value.trim())
  if (!match) return null
  const sign = match[1] === '-' ? BigInt(-1) : BigInt(1)
  return sign * (BigInt(match[2] ?? '0') * BigInt(100) + BigInt((match[3] ?? '').padEnd(2, '0')))
}

/** RUB-строка → форматированные рубли для UI. */
export function formatFeeMoney(value: string | null): string {
  const kopecks = feeStringToKopecks(value)
  if (kopecks === null) return '—'
  const negative = kopecks < BigInt(0)
  const absolute = negative ? -kopecks : kopecks
  const rubles = (absolute / BigInt(100)).toString()
  const cents = String(absolute % BigInt(100)).padStart(2, '0')
  const grouped = rubles.replace(/\B(?=(\d{3})+(?!\d))/gu, ' ')
  return `${negative ? '−' : ''}${grouped},${cents} ₽`
}

export function rubToKopecks(value: string): number | null {
  if (!validRubMoney(value)) return null
  const [whole = '0', fraction = ''] = value.trim().replace(',', '.').split('.')
  const kopecks = BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, '0'))
  const numeric = Number(kopecks)
  return Number.isSafeInteger(numeric) ? numeric : null
}

/** default период для реестра/backfill: текущий месяц DemoCity. */
function datePartsDemoCity(date: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Etc/GMT-6',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? '0')
  return { year: get('year'), month: get('month'), day: get('day') }
}

export function todayDemoCity(now: Date = new Date()): string {
  const { year, month, day } = datePartsDemoCity(now)
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function defaultFeePeriodDemoCity(now: Date = new Date()): { from: string; to: string } {
  const { year, month } = datePartsDemoCity(now)
  return { from: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`, to: todayDemoCity(now) }
}

// ── реестр/фильтры/подтверждение ───────────────────────────────────────────

export interface FeeFilters {
  from: string
  to: string
  method: 'all' | PaymentMethod
  status: 'all' | FeeStatus
  page: number
}

export function defaultFeeFilters(now: Date = new Date()): FeeFilters {
  const period = defaultFeePeriodDemoCity(now)
  return { from: period.from, to: period.to, method: 'all', status: 'all', page: 1 }
}

export function validateFeePeriod(from: string, to: string): string | null {
  if (!isCalendarDate(from)) return 'Укажите существующую дату начала периода в формате ГГГГ-ММ-ДД'
  if (!isCalendarDate(to)) return 'Укажите существующую дату конца периода в формате ГГГГ-ММ-ДД'
  if (to < from) return 'Дата окончания периода не может быть раньше даты начала'
  return null
}

export interface ConfirmFeeForm {
  amount: string
  occurredAt: string
  reason: string
}

export function initialConfirmForm(assessment: FinanceFeeAssessmentDto, now: Date = new Date()): ConfirmFeeForm {
  return {
    amount: assessment.used ?? assessment.estimated ?? '',
    occurredAt: todayDemoCity(now),
    reason: '',
  }
}

export interface ConfirmFeeValidation {
  ok: boolean
  errors: { amount?: string; occurredAt?: string; reason?: string }
}

export function validateConfirmFeeForm(form: ConfirmFeeForm): ConfirmFeeValidation {
  const errors: ConfirmFeeValidation['errors'] = {}
  if (!validRubMoney(form.amount, false)) errors.amount = 'Сумма должна быть больше нуля; рубли, не более 2 знаков после запятой'
  else if ((rubToKopecks(form.amount) ?? 0) <= 0) errors.amount = 'Сумма должна быть больше нуля'
  if (form.occurredAt.length > 0 && !isCalendarDate(form.occurredAt)) errors.occurredAt = 'Укажите дату комиссии в формате ГГГГ-ММ-ДД'
  const reason = form.reason.trim()
  if (reason.length < 2 || reason.length > 500) errors.reason = 'Основание: от 2 до 500 символов'
  return { ok: Object.keys(errors).length === 0, errors }
}

export function canConfirmFee(role: Role, assessment: FinanceFeeAssessmentDto): boolean {
  return can(role, 'settings:manage') && assessment.status !== 'confirmed'
}

export function canReadFees(role: Role): boolean {
  return can(role, 'finance:read')
}

export function canManageFeeSettings(role: Role): boolean {
  return can(role, 'settings:manage')
}

export function methodLabel(method: PaymentMethod): string {
  return PAYMENT_METHOD_LABELS[method]
}

export function feeTotalPages(list: Pick<FinanceFeeListDto, 'total' | 'totalPages'> | null): number {
  return list?.totalPages ?? 0
}

export function summaryCaption(row: { count: number }): string {
  const mod10 = row.count % 10
  const mod100 = row.count % 100
  const word =
    mod10 === 1 && mod100 !== 11
      ? 'операция'
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? 'операции'
        : 'операций'
  return `${row.count} ${word}`
}

/** Честные ограничения 10J1 для UI. */
export const FEE_LIMITATIONS = [
  'Тарифы и подтверждения — локальные настройки CRM; реальных вызовов банка и загрузки выписки нет.',
  '«Предварительная оценка» — только расчёт по тарифу, не банковский факт. В «Учтено» попадает подтверждённая сумма, а если подтверждения нет — предварительная оценка.',
  'Подтверждение создаёт ровно одну расходную проводку; повторное подтверждение отклоняется, дублей нет.',
  'Закупочные комиссии и их распределение, а также фотобиблиотека и обмен с 1С в этот экран не входят.',
] as const

void FEE_STATUSES
