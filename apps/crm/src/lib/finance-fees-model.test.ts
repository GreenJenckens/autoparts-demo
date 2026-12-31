import { describe, expect, it } from 'vitest'

import type { FinanceFeeAssessmentDto, FinanceFeeSettingsDto } from './finance-fees-api'
import {
  FEE_HONEST_NOTE,
  FEE_LIMITATIONS,
  FEE_STATUS_META,
  canConfirmFee,
  canManageFeeSettings,
  canReadFees,
  defaultFeeFilters,
  emptyFeeSettingsForm,
  feeStatusMeta,
  feeStringToKopecks,
  formatFeeMoney,
  initialConfirmForm,
  settingsToFeeForm,
  summaryCaption,
  todayDemoCity,
  validateConfirmFeeForm,
  validateFeePeriod,
  validateFeeSettingsForm,
} from './finance-fees-model'

const TARIFF = { configured: true, percent: '2.5', fixed: '10.00', minimum: '5.00', refundFixed: '0.00', refundPolicy: 'retained' as const }
const SETTINGS: FinanceFeeSettingsDto = {
  effectiveFrom: '2026-01-01',
  tariffs: Object.fromEntries(['cash', 'bank_transfer', 'terminal_card', 'sbp', 'online_acquiring'].map((method) => [method, TARIFF])),
  revision: 2,
  updatedAt: null,
} as unknown as FinanceFeeSettingsDto
const ASSESSMENT: FinanceFeeAssessmentDto = {
  id: 'a1', kind: 'payment', method: 'terminal_card', gross: '1000.00', estimated: '25.00', confirmed: null, used: '25.00',
  status: 'estimated', occurredAt: '2026-11-08T10:00:00Z', confirmedAt: null, orderId: null, orderNumber: 42,
  paymentId: 'p1', refundId: null, version: 1, linkedExpenseId: null, reason: null, tariff: TARIFF,
}

describe('комиссии: тарифы', () => {
  it('settingsToForm/validation: 5 методов, проценты/рубли/effectiveFrom', () => {
    const form = settingsToFeeForm(SETTINGS)
    expect(Object.keys(form.tariffs)).toHaveLength(5)
    expect(form.tariffs.terminal_card.percent).toBe('2.5')
    const ok = validateFeeSettingsForm(form)
    expect(ok.ok).toBe(true)
    expect(ok.draft?.tariffs.cash).toMatchObject({ configured: true, percent: '2.5', fixed: '10.00' })

    const bad = validateFeeSettingsForm({
      ...form,
      effectiveFrom: '2026-02-31',
      tariffs: { ...form.tariffs, sbp: { ...form.tariffs.sbp, percent: '100.00001' } },
    })
    expect(bad.ok).toBe(false)
    expect(bad.errors['effectiveFrom']).toBeTruthy()
    expect(bad.errors['sbp.percent']).toContain('от 0 до 100')
    expect(validateFeeSettingsForm({ ...form, tariffs: { ...form.tariffs, cash: { ...form.tariffs.cash, fixed: '12.345' } } }).errors['cash.fixed']).toBeTruthy()
    expect(validateFeeSettingsForm({ ...form, tariffs: { ...form.tariffs, cash: { ...form.tariffs.cash, percent: '100.0000' } } }).ok).toBe(true)
    expect(emptyFeeSettingsForm().tariffs.cash.configured).toBe(true)
  })
})

describe('комиссии: суммы/статусы/RBAC', () => {
  it('RUB строки ↔ копейки и форматирование', () => {
    expect(feeStringToKopecks('1234.56')).toBe(BigInt(123456))
    expect(feeStringToKopecks('-0.05')).toBe(BigInt(-5))
    expect(feeStringToKopecks(null)).toBeNull()
    expect(formatFeeMoney('1234.56')).toBe('1 234,56 ₽')
    expect(formatFeeMoney('0.00')).toBe('0,00 ₽')
    expect(formatFeeMoney(null)).toBe('—')
  })

  it('статусы/подтверждение/права', () => {
    expect(feeStatusMeta('unknown').label).toBe('Неизвестно')
    expect(feeStatusMeta('estimated').label).toBe('Предварительная оценка')
    expect(feeStatusMeta('estimated').description).toContain('не банковский факт')
    expect(feeStatusMeta('confirmed').label).toBe('Подтверждено в CRM')
    expect(feeStatusMeta('confirmed').tone).toBe('success')
    expect(canConfirmFee('owner', ASSESSMENT)).toBe(true)
    expect(canConfirmFee('accountant', ASSESSMENT)).toBe(false)
    expect(canConfirmFee('owner', { ...ASSESSMENT, status: 'confirmed' })).toBe(false)
    expect(canManageFeeSettings('owner')).toBe(true)
    expect(canManageFeeSettings('accountant')).toBe(false)
    expect(canReadFees('accountant')).toBe(true)
    expect(FEE_HONEST_NOTE).toContain('не банковский факт')
    expect(FEE_LIMITATIONS.length).toBeGreaterThan(0)
    const userCopy = [
      FEE_HONEST_NOTE,
      ...FEE_LIMITATIONS,
      ...Object.values(FEE_STATUS_META).flatMap((meta) => [meta.label, meta.description]),
    ].join(' ')
    expect(userCopy).not.toMatch(/estimated|confirmed|unknown|used\b|revision|gross|10J|\?\?|409/i)
  })

  it('confirm-форма: сумма>0/дата/основание 2..500', () => {
    const form = initialConfirmForm(ASSESSMENT, new Date('2026-11-08T10:00:00Z'))
    expect(form.amount).toBe('25.00')
    expect(validateConfirmFeeForm({ ...form, amount: '0' }).errors.amount).toBeTruthy()
    expect(validateConfirmFeeForm({ ...form, amount: '10.999' }).errors.amount).toBeTruthy()
    expect(validateConfirmFeeForm({ ...form, reason: 'x' }).errors.reason).toBeTruthy()
    expect(validateConfirmFeeForm({ ...form, occurredAt: '2026-02-31' }).errors.occurredAt).toBeTruthy()
    expect(validateConfirmFeeForm({ ...form, reason: 'сверено с банком' }).ok).toBe(true)
  })

  it('период/фильтры DemoCity', () => {
    const fixed = new Date('2026-11-08T19:30:00Z') // DemoCity 2026-11-09
    expect(todayDemoCity(fixed)).toBe('2026-11-09')
    const filters = defaultFeeFilters(fixed)
    expect(filters).toMatchObject({ from: '2026-11-01', to: '2026-11-09', method: 'all', status: 'all', page: 1 })
    expect(validateFeePeriod('2026-11-01', '2026-11-08')).toBeNull()
    expect(validateFeePeriod('2026-11-08', '2026-11-01')).toContain('не может быть раньше')
    expect(validateFeePeriod('2026-02-31', '2026-03-01')).toBeTruthy()
  })

  it('подпись сводки по методам склоняет «операция»', () => {
    expect(summaryCaption({ count: 0 })).toBe('0 операций')
    expect(summaryCaption({ count: 1 })).toBe('1 операция')
    expect(summaryCaption({ count: 2 })).toBe('2 операции')
    expect(summaryCaption({ count: 5 })).toBe('5 операций')
    expect(summaryCaption({ count: 11 })).toBe('11 операций')
    expect(summaryCaption({ count: 21 })).toBe('21 операция')
    expect(summaryCaption({ count: 22 })).toBe('22 операции')
  })
})
