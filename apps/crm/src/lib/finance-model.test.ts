import { describe, expect, it } from 'vitest'

import type { FinanceEntryDto, OrderPaymentsDto, PaymentDto, RefundDto } from './finance-api'
import {
  PAYMENT_STATUS_META,
  calculateOrderBalance,
  canManageFinance,
  canTakePayments,
  entryDisplayAmount,
  entrySourceLabel,
  issueMoneyGate,
  parseJournalSearch,
  refundableAmount,
  resolveOrderBalance,
  summarizeEntries,
  validateDebtReason,
  validateManualEntryForm,
  validatePaymentForm,
  validateRefundForm,
} from './finance-model'

function payment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 'pay-1',
    orderId: 'order-1',
    method: 'cash',
    amountKopecks: 100000,
    status: 'succeeded',
    comment: null,
    paidAt: '2026-11-06T00:00:00.000Z',
    createdAt: '2026-11-06T00:00:00.000Z',
    requestId: null,
    terminalCommand: null,
    fiscalReceipt: null,
    ...overrides,
  }
}

function refund(overrides: Partial<RefundDto> = {}): RefundDto {
  return {
    id: 'ref-1',
    orderId: 'order-1',
    paymentId: 'pay-1',
    method: 'cash',
    amountKopecks: 25000,
    status: 'succeeded',
    reason: 'Брак',
    createdAt: '2026-11-06T00:00:00.000Z',
    requestId: null,
    ...overrides,
  }
}

function entry(overrides: Partial<FinanceEntryDto> = {}): FinanceEntryDto {
  return {
    id: 'entry-1',
    kind: 'income',
    categoryId: null,
    categoryName: null,
    account: 'cash',
    amountKopecks: 100000,
    occurredAt: '2026-11-06',
    comment: null,
    source: 'manual',
    orderId: null,
    paymentId: null,
    refundId: null,
    reversalOfId: null,
    createdByName: 'Владелец',
    createdAt: '2026-11-06T00:00:00.000Z',
    ...overrides,
  }
}

describe('баланс заказа и статус оплаты', () => {
  it('unpaid: нет успешных платежей', () => {
    const balance = calculateOrderBalance(250000, [], [])
    expect(balance).toMatchObject({ paidKopecks: 0, refundedKopecks: 0, balanceKopecks: 250000, paymentStatus: 'unpaid' })
  })

  it('partial: оплачено меньше итога', () => {
    const balance = calculateOrderBalance(250000, [payment({ amountKopecks: 100000 })], [])
    expect(balance).toMatchObject({ paidKopecks: 100000, balanceKopecks: 150000, paymentStatus: 'partial' })
  })

  it('paid: оплата равна итогу (включая возвраты)', () => {
    const balance = calculateOrderBalance(250000, [payment({ amountKopecks: 250000 })], [])
    expect(balance).toMatchObject({ balanceKopecks: 0, paymentStatus: 'paid' })
    const withRefund = calculateOrderBalance(250000, [payment({ amountKopecks: 300000 })], [refund({ amountKopecks: 50000 })])
    expect(withRefund).toMatchObject({ paidKopecks: 300000, refundedKopecks: 50000, balanceKopecks: 0, paymentStatus: 'paid' })
  })

  it('overpaid: оплачено больше итога', () => {
    const balance = calculateOrderBalance(250000, [payment({ amountKopecks: 300000 })], [])
    expect(balance).toMatchObject({ balanceKopecks: -50000, paymentStatus: 'overpaid' })
  })

  it('pending/failed/unknown/blocked не считаются оплатой', () => {
    const payments = [
      payment({ id: 'p1', status: 'pending' }),
      payment({ id: 'p2', status: 'failed' }),
      payment({ id: 'p3', status: 'unknown' }),
      payment({ id: 'p4', status: 'cancelled' }),
    ]
    const balance = calculateOrderBalance(250000, payments, [refund({ status: 'pending' })])
    expect(balance).toMatchObject({ paidKopecks: 0, refundedKopecks: 0, balanceKopecks: 250000, paymentStatus: 'unpaid' })
  })

  it('resolveOrderBalance использует серверный итог, если он расходится', () => {
    const data: OrderPaymentsDto = {
      payments: [payment({ amountKopecks: 100000 })],
      refunds: [],
      serverBalanceKopecks: 150000,
      serverTotalKopecks: 250000,
      serverPaymentStatus: 'partial',
      terminal: null,
      fiscal: null,
    }
    expect(resolveOrderBalance(999999, data)).toMatchObject({ totalKopecks: 250000, balanceKopecks: 150000 })
    expect(resolveOrderBalance(250000, undefined).paymentStatus).toBe('unpaid')
  })

  it('статусы имеют человеческие подписи', () => {
    expect(PAYMENT_STATUS_META.unpaid.label).toBe('Не оплачен')
    expect(PAYMENT_STATUS_META.paid.label).toBe('Оплачен')
  })
})

describe('правило выдачи при задолженности', () => {
  const debt = calculateOrderBalance(250000, [payment({ amountKopecks: 100000 })], [])
  const paid = calculateOrderBalance(250000, [payment({ amountKopecks: 250000 })], [])

  it('без долга — выдача разрешена любой роли с warehouse:write', () => {
    expect(issueMoneyGate(paid, 'manager').kind).toBe('allowed')
    expect(issueMoneyGate(paid, 'owner').kind).toBe('allowed')
  })

  it('с долгом: владелец может явно, менеджер — нет', () => {
    const ownerGate = issueMoneyGate(debt, 'owner')
    expect(ownerGate.kind).toBe('debt_override')
    expect(ownerGate.reason).toContain('аудит')
    const managerGate = issueMoneyGate(debt, 'manager')
    expect(managerGate.kind).toBe('blocked')
    expect(managerGate.reason).toContain('только владельцу')
  })

  it('права оплаты: owner/manager есть, бухгалтера нет; журнал — finance:write', () => {
    expect(canTakePayments('owner')).toBe(true)
    expect(canTakePayments('manager')).toBe(true)
    expect(canTakePayments('accountant')).toBe(false)
    expect(canManageFinance('owner')).toBe(true)
    expect(canManageFinance('accountant')).toBe(true)
    expect(canManageFinance('manager')).toBe(false)
  })
})

describe('возвраты и формы', () => {
  it('refundableAmount учитывает только succeeded-возвраты по платежу', () => {
    const pay = payment({ amountKopecks: 100000 })
    expect(refundableAmount(pay, [])).toBe(100000)
    expect(refundableAmount(pay, [refund({ amountKopecks: 30000 })])).toBe(70000)
    expect(refundableAmount(pay, [refund({ amountKopecks: 30000, status: 'failed' })])).toBe(100000)
    expect(refundableAmount(payment({ status: 'pending' }), [])).toBe(0)
  })

  it('оплата: метод/сумма валидируются', () => {
    expect(validatePaymentForm({ method: 'cash', amountInput: '1 500,50' })).toMatchObject({
      ok: true,
      values: { method: 'cash', amountKopecks: 150050 },
    })
    expect(validatePaymentForm({ method: 'cash', amountInput: '' }).errors['amount']).toContain('Укажите')
    expect(validatePaymentForm({ method: 'cash', amountInput: 'abc' }).ok).toBe(false)
    expect(validatePaymentForm({ method: 'cash', amountInput: '0' }).errors['amount']).toContain('больше нуля')
  })

  it('возврат: не больше доступного, причина обязательна', () => {
    const pay = payment({ amountKopecks: 100000 })
    const refunds = [refund({ amountKopecks: 20000 })]
    expect(validateRefundForm({ amountInput: '800', reason: 'Брак', payment: pay, refunds })).toMatchObject({
      ok: true,
      values: { amountKopecks: 80000, reason: 'Брак' },
    })
    expect(validateRefundForm({ amountInput: '801', reason: 'Брак', payment: pay, refunds }).ok).toBe(false)
    expect(validateRefundForm({ amountInput: '100', reason: '', payment: pay, refunds }).ok).toBe(false)
  })

  it('причина выдачи с долгом — минимум 3 символа', () => {
    expect(validateDebtReason('ok').ok).toBe(false)
    expect(validateDebtReason('  клиент оплатит завтра ')).toMatchObject({ ok: true, values: { reason: 'клиент оплатит завтра' } })
  })
})

describe('журнал: фильтры, итоги, подписи', () => {
  it('parseJournalSearch валидирует даты и вид', () => {
    expect(parseJournalSearch({ from: '2026-11-01', to: '2026-11-30', kind: 'income' })).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
      kind: 'income',
    })
    expect(parseJournalSearch({ from: '2026-13-01', to: 'x', kind: 'nope' })).toEqual({})
  })

  it('summarizeEntries считает доходы/расходы/возвраты/итог', () => {
    const entries = [
      entry({ id: '1', kind: 'income', amountKopecks: 100000 }),
      entry({ id: '2', kind: 'expense', amountKopecks: 40000 }),
      entry({ id: '3', kind: 'refund', amountKopecks: 25000 }),
      entry({ id: '4', kind: 'reversal', amountKopecks: -40000 }),
    ]
    expect(summarizeEntries(entries)).toEqual({
      incomeKopecks: 100000,
      expenseKopecks: 80000,
      refundsKopecks: 25000,
      netKopecks: -5000,
    })
  })

  it('знак и источник записи понятны пользователю', () => {
    expect(entryDisplayAmount(entry({ kind: 'income', amountKopecks: 500 }))).toBe(500)
    expect(entryDisplayAmount(entry({ kind: 'expense', amountKopecks: 500 }))).toBe(-500)
    expect(entryDisplayAmount(entry({ kind: 'refund', amountKopecks: 500 }))).toBe(-500)
    expect(entrySourceLabel({ source: 'payment' })).toContain('Платёж')
    expect(entrySourceLabel({ source: 'manual' })).toContain('Вручную')
  })

  it('ручная запись: сумма/дата/категория валидируются', () => {
    const categories = [
      { id: 'cat-1', kind: 'expense' as const, active: true },
      { id: 'cat-2', kind: 'income' as const, active: true },
      { id: 'cat-3', kind: 'expense' as const, active: false },
    ]
    const valid = validateManualEntryForm(
      { kind: 'expense', categoryId: 'cat-1', account: 'cash', amountInput: '1 000', occurredAt: '2026-11-06' },
      categories,
    )
    expect(valid.ok).toBe(true)
    expect(valid.values?.amountKopecks).toBe(100000)

    expect(
      validateManualEntryForm(
        { kind: 'expense', categoryId: 'cat-2', account: 'cash', amountInput: '100', occurredAt: '2026-11-06' },
        categories,
      ).ok,
    ).toBe(false)
    expect(
      validateManualEntryForm(
        { kind: 'expense', categoryId: 'cat-3', account: 'cash', amountInput: '100', occurredAt: '2026-11-06' },
        categories,
      ).ok,
    ).toBe(false)
    expect(
      validateManualEntryForm(
        { kind: 'income', account: 'bank', amountInput: '100', occurredAt: '06.11.2026' },
        categories,
      ).errors['occurredAt'],
    ).toContain('ГГГГ-ММ-ДД')
  })
})
