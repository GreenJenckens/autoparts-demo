import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, setUnauthorizedHandler } from './api'
import {
  allocatePurchasePayment,
  describePurchaseError,
  getPurchaseAccountingContext,
  getPurchaseExpenses,
  reversePurchaseAllocation,
  savePurchaseProfile,
  savePurchaseVerification,
} from './purchases-api'

const mockFetch = (responder: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(responder(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const PROFILE = { version: 1, regime: 'usn_income_expenses', method: 'unit_cost', vatCostBasis: 'included_nonrecoverable', effectiveFrom: '2026-01-01', confirmed: true }
const LINE = {
  lotId: 'lot-1', receiptId: 'receipt-1', receiptNumber: 'П-1', receivedAt: '2026-11-01T10:00:00Z', supplierId: 'rossko', warehouseCode: 'msk', orderId: 'o1', orderNumber: 42,
  brand: 'BOSCH', article: 'A-1', name: 'Фильтр', quantity: 5, onHandQuantity: 3, soldQuantity: 2, returnedQuantity: 0, supplierReturnedQuantity: 0, writtenOffQuantity: 0,
  disposedCost: '0.00', unitCost: '100.00', purchaseTotal: '500.00', supplierPaid: '200.00', unpaid: '300.00', soldCost: '200.00', recognizedGoodsExpense: '200.00', pendingGoodsExpense: '300.00',
  taxDoesNotReduce: false, transitionReview: false, verification: { version: 0, confirmed: false, occurredAt: null, reason: '', supplierDocumentNumber: '', supplierDocumentDate: '' },
  pendingReasons: ['not_verified', 'unpaid'], allocations: [{ id: 'alloc-1', expenseEntryId: 'exp-1', lotId: 'lot-1', amount: '200.00', reason: 'частичная оплата', occurredAt: '2026-11-02T00:00:00Z', createdAt: '2026-11-02T00:00:00Z', reversed: false, reversalOf: null, expenseDescription: 'Оплата поставщику' }],
}
const EXPENSE = { id: 'exp-1', description: 'Оплата поставщику', category: 'Закупки', occurredAt: '2026-11-02T00:00:00Z', amount: '500.00', allocated: '200.00', available: '300.00' }
const CONTEXT = {
  profile: PROFILE, profileVersion: 1, lines: [LINE], expenses: [EXPENSE],
  summary: { purchaseReceived: '500.00', supplierPaid: '200.00', recognizedGoodsExpense: '200.00', pendingGoodsExpense: '300.00', profileConfigured: true, taxRegime: 'usn_income_expenses', taxDoesNotReduce: false, transitionReview: false },
  page: 1, limit: 25, total: 1, totalPages: 1, warnings: ['не налоговый регистр'],
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('закупки: контекст/профиль', () => {
  it('GET context: query/pagination + нормализация lines/expenses/summary', async () => {
    const mock = mockFetch(() => json(CONTEXT))
    const context = await getPurchaseAccountingContext({ from: '2026-11-01', to: '2026-11-08', page: 2, limit: 10, query: 'BOSCH' })
    expect(context.profile).toMatchObject({ version: 1, regime: 'usn_income_expenses' })
    expect(context.lines[0]).toMatchObject({ brand: 'BOSCH', allocations: [{ amount: '200.00' }], pendingReasons: ['not_verified', 'unpaid'] })
    expect(context.summary.pendingGoodsExpense).toBe('300.00')
    expect(context.expenses[0]?.available).toBe('300.00')
    const url = (mock.mock.calls[0] as [string, RequestInit])[0]
    for (const part of ['from=2026-11-01', 'to=2026-11-08', 'page=2', 'limit=10', 'query=BOSCH']) expect(url).toContain(part)
  })

  it('PUT profile: version+draft, ответ profile', async () => {
    const mock = mockFetch(() => json({ profile: { ...PROFILE, version: 2 } }))
    const profile = await savePurchaseProfile({ version: 1, draft: { regime: 'usn_income_expenses', method: 'unit_cost', vatCostBasis: 'included_nonrecoverable', effectiveFrom: '2026-01-01', confirmed: true } })
    expect(profile.version).toBe(2)
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/finance/purchases/profile`)
    expect(init.method).toBe('PUT')
    expect(JSON.parse(String(init.body))).toMatchObject({ version: 1, draft: { regime: 'usn_income_expenses' } })
  })
})

describe('закупки: проверка/распределение/сторно/расходы', () => {
  it('verification: receiptId/version/confirmed/document', async () => {
    const mock = mockFetch(() => json({ verification: { version: 1, confirmed: true, occurredAt: '2026-11-08T10:00:00Z', reason: 'сверено', supplierDocumentNumber: 'DOC-1', supplierDocumentDate: '2026-11-01' } }))
    const verification = await savePurchaseVerification({ receiptId: 'receipt-1', version: 0, confirmed: true, reason: 'сверено', supplierDocumentNumber: 'DOC-1', supplierDocumentDate: '2026-11-01' })
    expect(verification).toMatchObject({ confirmed: true, supplierDocumentNumber: 'DOC-1' })
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/finance/purchases/verifications`)
  })

  it('allocation: requestId/expense/lot/amount; replayed', async () => {
    const mock = mockFetch(() => json({ allocation: LINE.allocations[0], replayed: true }))
    const result = await allocatePurchasePayment({ requestId: '11111111-1111-4111-8111-111111111111', expenseEntryId: 'exp-1', lotId: 'lot-1', amount: '200.00', reason: 'частичная оплата' })
    expect(result.replayed).toBe(true)
    expect(result.allocation.amount).toBe('200.00')
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/finance/purchases/allocations`)
  })

  it('reverse: requestId/reason; replayed', async () => {
    const mock = mockFetch(() => json({ replayed: false }))
    expect(await reversePurchaseAllocation('alloc-1', { requestId: '22222222-2222-4222-8222-222222222222', reason: 'ошибка' })).toEqual({ replayed: false })
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/finance/purchases/allocations/alloc-1/reverse`)
  })

  it('expenses: {expenses} нормализуются', async () => {
    mockFetch(() => json({ expenses: [EXPENSE] }))
    const expenses = await getPurchaseExpenses()
    expect(expenses[0]).toMatchObject({ id: 'exp-1', available: '300.00' })
  })
})

describe('закупки: ошибки', () => {
  it('распознаёт лимит/превышение/409/403', () => {
    expect(describePurchaseError(new ApiError({ code: 'PURCHASE_LIMIT_EXCEEDED', message: 'x', status: 422 }))).toContain('10 000')
    expect(describePurchaseError(new ApiError({ code: 'ALLOCATION_EXCEEDS_EXPENSE', message: 'x', status: 409 }))).toContain('доступный остаток')
    expect(describePurchaseError(new ApiError({ code: 'ALLOCATION_NOT_ACTIVE', message: 'x', status: 409 }))).toContain('повторное сторно')
    expect(describePurchaseError(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))).toContain('version')
    expect(describePurchaseError(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))).toContain('владельцу')
  })
})
