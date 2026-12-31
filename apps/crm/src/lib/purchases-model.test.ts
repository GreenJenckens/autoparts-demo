import { describe, expect, it } from 'vitest'

import type { PurchaseExpenseChoiceDto, PurchaseRegisterLineDto, PurchaseTaxProfileDto } from './purchases-api'
import {
  PURCHASE_HONEST_NOTE,
  activeAllocations,
  allocationActive,
  canManagePurchases,
  defaultPurchaseFilters,
  emptyPurchaseProfileForm,
  formatRub,
  initialAllocationForm,
  initialVerificationForm,
  pendingReasonLabel,
  profileToForm,
  todayDemoCity,
  validateAllocationForm,
  validatePurchasePeriod,
  validatePurchaseProfileForm,
  validateReverseForm,
  validateVerificationForm,
  verificationMeta,
} from './purchases-model'

const PROFILE: PurchaseTaxProfileDto = { version: 2, regime: 'usn_income_expenses', method: 'unit_cost', vatCostBasis: 'included_nonrecoverable', effectiveFrom: '2026-01-01', confirmed: true }
const EXPENSE: PurchaseExpenseChoiceDto = { id: 'exp-1', description: 'Оплата', category: 'Закупки', occurredAt: '2026-11-02T00:00:00Z', amount: '500.00', allocated: '200.00', available: '300.00' }
const LINE: PurchaseRegisterLineDto = {
  lotId: 'lot-1', receiptId: 'receipt-1', receiptNumber: 'П-1', receivedAt: '2026-11-01T10:00:00Z', supplierId: 'rossko', warehouseCode: 'msk', orderId: 'o1', orderNumber: 42,
  brand: 'BOSCH', article: 'A-1', name: 'Фильтр', quantity: 5, onHandQuantity: 3, soldQuantity: 2, returnedQuantity: 0, supplierReturnedQuantity: 0, writtenOffQuantity: 0,
  disposedCost: '0.00', unitCost: '100.00', purchaseTotal: '500.00', supplierPaid: '200.00', unpaid: '300.00', soldCost: '200.00', recognizedGoodsExpense: '200.00', pendingGoodsExpense: '300.00',
  taxDoesNotReduce: false, transitionReview: false, verification: { version: 0, confirmed: false, occurredAt: null, reason: '', supplierDocumentNumber: '', supplierDocumentDate: '' },
  pendingReasons: ['not_verified', 'unpaid'],
  allocations: [
    { id: 'a1', expenseEntryId: 'exp-1', lotId: 'lot-1', amount: '200.00', reason: 'x', occurredAt: '2026-11-02T00:00:00Z', createdAt: '2026-11-02T00:00:00Z', reversed: false, reversalOf: null, expenseDescription: 'Оплата' },
    { id: 'a2', expenseEntryId: 'exp-1', lotId: 'lot-1', amount: '200.00', reason: 'reverse', occurredAt: '2026-11-03T00:00:00Z', createdAt: '2026-11-03T00:00:00Z', reversed: true, reversalOf: 'a1', expenseDescription: 'Оплата' },
  ],
}

describe('закупки: профиль', () => {
  it('profileToForm/validation: режим/НДС/дата/confirmed', () => {
    expect(profileToForm(PROFILE)).toMatchObject({ regime: 'usn_income_expenses', vatCostBasis: 'included_nonrecoverable', effectiveFrom: '2026-01-01', confirmed: true })
    expect(emptyPurchaseProfileForm().confirmed).toBe(false)
    expect(validatePurchaseProfileForm({ ...emptyPurchaseProfileForm(), effectiveFrom: '2026-02-31' }, PROFILE).errors.effectiveFrom).toBeTruthy()
    expect(validatePurchaseProfileForm({ ...emptyPurchaseProfileForm(), confirmed: false, effectiveFrom: '2026-01-01' }, PROFILE).errors.confirmed).toBeTruthy()
    expect(validatePurchaseProfileForm({ ...emptyPurchaseProfileForm(), confirmed: true, effectiveFrom: '2026-01-01', regime: 'ausn_income', vatCostBasis: 'excluded_recoverable' }, PROFILE).errors.vatCostBasis).toContain('АУСН')
    const ok = validatePurchaseProfileForm({ regime: 'ausn_income', vatCostBasis: 'included_nonrecoverable', effectiveFrom: '2026-01-01', confirmed: true }, null)
    expect(ok).toMatchObject({ ok: true, draft: { regime: 'ausn_income', method: 'unit_cost', confirmed: true } })
  })
})

describe('закупки: проверка/распределение/сторно', () => {
  it('verification: confirmed требует номер+дату; reason 2..500', () => {
    const form = initialVerificationForm(LINE)
    expect(form.confirmed).toBe(false)
    expect(validateVerificationForm({ ...form, reason: 'x' }).errors.reason).toBeTruthy()
    expect(validateVerificationForm({ ...form, confirmed: true, supplierDocumentNumber: 'DOC-1' }).errors.supplierDocumentDate).toBeTruthy()
    expect(validateVerificationForm({ ...form, reason: 'сверено', confirmed: true, supplierDocumentNumber: 'DOC-1', supplierDocumentDate: '2026-11-01' }).ok).toBe(true)
    expect(verificationMeta(LINE)).toMatchObject({ state: 'unverified', tone: 'warning' })
    expect(verificationMeta({ verification: { ...LINE.verification, confirmed: true } }).state).toBe('confirmed')
  })

  it('allocation: available/amount/reason; active allocations', () => {
    const form = initialAllocationForm(LINE, [EXPENSE])
    expect(form).toMatchObject({ expenseEntryId: 'exp-1', amount: '300.00', occurredAt: todayDemoCity() })
    expect(validateAllocationForm(form, [EXPENSE]).ok).toBe(false) // пустое основание
    expect(validateAllocationForm({ ...form, reason: 'x' }, [EXPENSE]).errors.reason).toBeTruthy()
    expect(validateAllocationForm({ ...form, reason: 'частичная оплата', amount: '400.00' }, [EXPENSE]).errors.amount).toContain('доступный остаток')
    expect(validateAllocationForm({ ...form, reason: 'частичная оплата', amount: '299,99' }, [EXPENSE]).ok).toBe(true)
    expect(activeAllocations(LINE)).toHaveLength(1)
    expect(allocationActive(LINE.allocations[1]!)).toBe(false)
    expect(validateReverseForm('x')).toBeTruthy()
    expect(validateReverseForm('основание')).toBeNull()
  })
})

describe('закупки: деньги/фильтры/ограничения', () => {
  it('formatRub и pendingReasons', () => {
    expect(formatRub('1234.56')).toBe('1 234,56 ₽')
    expect(formatRub('-0.05')).toBe('−0,05 ₽')
    expect(formatRub(null)).toBe('—')
    expect(pendingReasonLabel('not_verified')).toContain('первичка')
    expect(pendingReasonLabel('custom')).toBe('custom')
  })

  it('дефолтные фильтры DemoCity/период/права/ограничения', () => {
    const fixed = new Date('2026-11-08T19:30:00Z')
    expect(todayDemoCity(fixed)).toBe('2026-11-09')
    expect(defaultPurchaseFilters(fixed)).toMatchObject({ from: '2026-11-01', to: '2026-11-09', page: 1, query: '' })
    expect(validatePurchasePeriod('2026-11-01', '2026-11-08')).toBeNull()
    expect(validatePurchasePeriod('2026-11-08', '2026-11-01')).toContain('не раньше')
    expect(canManagePurchases('owner')).toBe(true)
    expect(canManagePurchases('accountant')).toBe(false)
    expect(PURCHASE_HONEST_NOTE).toContain('не налоговый регистр')
  })
})
