import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { PurchaseAccountingContextDto, PurchaseExpenseChoiceDto, PurchaseRegisterLineDto, PurchaseTaxProfileDto } from '../../lib/purchases-api'
import { todayDemoCity } from '../../lib/purchases-model'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'accountant',
  lastQuery: null as unknown,
  context: { data: null as PurchaseAccountingContextDto | null, isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn() },
  save: { mutateAsync: vi.fn(), isPending: false },
  verify: { mutateAsync: vi.fn(), isPending: false },
  allocate: { mutateAsync: vi.fn(), isPending: false },
  reverse: { mutateAsync: vi.fn(), isPending: false },
}))

vi.mock('../../lib/session', () => ({ useSession: () => ({ status: 'authenticated', user: { role: mocks.role } }) }))
vi.mock('./purchases-queries', () => ({
  usePurchaseContextQuery: (query: unknown) => {
    mocks.lastQuery = query
    return mocks.context
  },
  useSavePurchaseProfileMutation: () => mocks.save,
  useSavePurchaseVerificationMutation: () => mocks.verify,
  useAllocatePurchasePaymentMutation: () => mocks.allocate,
  useReversePurchaseAllocationMutation: () => mocks.reverse,
}))

import { PurchaseAccountingTab } from './PurchaseAccountingTab'

const PROFILE: PurchaseTaxProfileDto = { version: 2, regime: 'usn_income_expenses', method: 'unit_cost', vatCostBasis: 'included_nonrecoverable', effectiveFrom: '2026-01-01', confirmed: true }
const EXPENSE: PurchaseExpenseChoiceDto = { id: 'exp-1', description: 'Оплата поставщику', category: 'Закупки', occurredAt: '2026-11-02T00:00:00Z', amount: '500.00', allocated: '200.00', available: '300.00' }
const LINE: PurchaseRegisterLineDto = {
  lotId: 'lot-1', receiptId: 'receipt-1', receiptNumber: 'П-1', receivedAt: '2026-11-01T10:00:00Z', supplierId: 'rossko', warehouseCode: 'msk', orderId: 'o1', orderNumber: 42,
  brand: 'BOSCH', article: 'A-1', name: 'Фильтр', quantity: 5, onHandQuantity: 3, soldQuantity: 2, returnedQuantity: 0, supplierReturnedQuantity: 0, writtenOffQuantity: 0,
  disposedCost: '0.00', unitCost: '100.00', purchaseTotal: '500.00', supplierPaid: '200.00', unpaid: '300.00', soldCost: '200.00', recognizedGoodsExpense: '200.00', pendingGoodsExpense: '300.00',
  taxDoesNotReduce: false, transitionReview: false, verification: { version: 0, confirmed: false, occurredAt: null, reason: '', supplierDocumentNumber: '', supplierDocumentDate: '' },
  pendingReasons: ['not_verified', 'unpaid'],
  allocations: [{ id: 'alloc-1', expenseEntryId: 'exp-1', lotId: 'lot-1', amount: '200.00', reason: 'частичная оплата', occurredAt: '2026-11-02T00:00:00Z', createdAt: '2026-11-02T00:00:00Z', reversed: false, reversalOf: null, expenseDescription: 'Оплата поставщику' }],
}
const CONTEXT: PurchaseAccountingContextDto = {
  profile: PROFILE, profileVersion: 2, lines: [LINE], expenses: [EXPENSE],
  summary: { purchaseReceived: '500.00', supplierPaid: '200.00', recognizedGoodsExpense: '200.00', pendingGoodsExpense: '300.00', profileConfigured: true, taxRegime: 'usn_income_expenses', taxDoesNotReduce: false, transitionReview: false },
  page: 1, limit: 25, total: 26, totalPages: 2,
  warnings: ['Налоговые регистры не рассчитываются', '1 поступление без проверки первички'],
}

afterEach(() => {
  cleanup()
  mocks.role = 'owner'
  mocks.lastQuery = null
  mocks.context.data = CONTEXT
  mocks.context.isPending = false
  mocks.context.error = null
  for (const mutation of [mocks.save, mocks.verify, mocks.allocate, mocks.reverse]) mutation.mutateAsync.mockReset()
})

function setup(context: PurchaseAccountingContextDto = CONTEXT): void {
  mocks.context.data = context
  mocks.save.mutateAsync.mockResolvedValue({ ...PROFILE, version: 3, regime: 'ausn_income', vatCostBasis: 'included_nonrecoverable' })
  mocks.verify.mutateAsync.mockResolvedValue({ version: 1, confirmed: true, occurredAt: '2026-11-08T10:00:00Z', reason: 'сверено', supplierDocumentNumber: 'DOC-1', supplierDocumentDate: '2026-11-01' })
  mocks.allocate.mutateAsync.mockResolvedValue({ allocation: LINE.allocations[0], replayed: false })
  mocks.reverse.mutateAsync.mockResolvedValue({ replayed: false })
}

describe('PurchaseAccountingTab: профиль/сводка', () => {
  it('owner: summary/warnings/профиль/строки/расходы', () => {
    setup()
    render(<PurchaseAccountingTab />)
    expect(screen.getByRole('heading', { name: 'Закупочный учёт' })).toBeTruthy()
    expect(screen.getByText('purchaseReceived')).toBeTruthy()
    expect(screen.getAllByText('500,00 ₽').length).toBeGreaterThan(0)
    expect(screen.getByText(/Налоговые регистры не рассчитываются/)).toBeTruthy()
    expect(screen.getByText(/текущая версия v2/)).toBeTruthy()
    expect(screen.getByText(/BOSCH/)).toBeTruthy()
    expect(screen.getAllByText(/Оплата поставщику/).length).toBeGreaterThan(0)
    expect(screen.getByText(/стр\. 1 из 2/)).toBeTruthy()
  })

  it('profile: валидация confirmed/AUSN и успешное сохранение версии', async () => {
    const user = userEvent.setup()
    setup()
    render(<PurchaseAccountingTab />)
    await user.click(screen.getByLabelText('Подтверждаю фактический налоговый профиль'))
    await user.click(screen.getByRole('button', { name: /Сохранить новую версию/ }))
    expect(screen.getByText(/Подтвердите, что профиль соответствует/)).toBeTruthy()
    expect(mocks.save.mutateAsync).not.toHaveBeenCalled()

    await user.selectOptions(screen.getByLabelText('Налоговый режим закупок'), 'ausn_income')
    await user.selectOptions(screen.getByLabelText('Основа учёта НДС закупок'), 'included_nonrecoverable')
    await user.click(screen.getByLabelText('Подтверждаю фактический налоговый профиль'))
    await user.click(screen.getByRole('button', { name: /Сохранить новую версию/ }))
    await waitFor(() => expect(mocks.save.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.save.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ version: 2, draft: { regime: 'ausn_income', method: 'unit_cost', confirmed: true } })
    expect(await screen.findByText(/сохранён как версия v3/)).toBeTruthy()
  })

  it('profile 409: conflict + обновить', async () => {
    const user = userEvent.setup()
    setup()
    mocks.save.mutateAsync.mockRejectedValue(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))
    render(<PurchaseAccountingTab />)
    await user.click(screen.getByRole('button', { name: /Сохранить новую версию/ }))
    expect(await screen.findByText('Профиль изменился (версия)')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Обновить профиль' }))
    expect(mocks.context.refetch).toHaveBeenCalled()
  })

  it('регистр: фильтры/поиск/page передаются в query', async () => {
    const user = userEvent.setup()
    setup()
    render(<PurchaseAccountingTab />)
    await user.type(screen.getByLabelText('Поиск по закупкам'), 'BOSCH')
    await waitFor(() => expect((mocks.lastQuery as { query?: string }).query).toBe('BOSCH'))
    fireEvent.change(screen.getByLabelText('Закупки с даты'), { target: { value: '2026-11-02' } })
    await waitFor(() => expect((mocks.lastQuery as { from?: string }).from).toBe('2026-11-02'))
    await user.click(screen.getByRole('button', { name: 'Вперёд' }))
    await waitFor(() => expect((mocks.lastQuery as { page?: number }).page).toBe(2))
  })
})

describe('PurchaseAccountingTab: проверка/распределение/сторно', () => {
  it('verification: confirmed требует документы, успех', async () => {
    const user = userEvent.setup()
    setup()
    render(<PurchaseAccountingTab />)
    await user.click(screen.getByRole('button', { name: /Проверить первичку lot-1/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByLabelText('Подтвердить первичку'))
    await user.type(within(dialog).getByLabelText('Основание проверки первички'), 'сверено с документом')
    await user.click(within(dialog).getByRole('button', { name: /Сохранить проверку/ }))
    expect(within(dialog).getByText(/Для подтверждения нужен номер документа/)).toBeTruthy()
    expect(mocks.verify.mutateAsync).not.toHaveBeenCalled()

    await user.type(within(dialog).getByLabelText('Номер документа поставщика'), 'DOC-1')
    await user.type(within(dialog).getByLabelText('Дата документа поставщика'), '2026-11-01')
    await user.click(within(dialog).getByRole('button', { name: /Сохранить проверку/ }))
    await waitFor(() => expect(mocks.verify.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.verify.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ receiptId: 'receipt-1', version: 0, confirmed: true, reason: 'сверено с документом', supplierDocumentNumber: 'DOC-1', supplierDocumentDate: '2026-11-01' })
  })

  it('verification 409 показывается', async () => {
    const user = userEvent.setup()
    setup()
    mocks.verify.mutateAsync.mockRejectedValue(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))
    render(<PurchaseAccountingTab />)
    await user.click(screen.getByRole('button', { name: /Проверить первичку lot-1/ }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Основание проверки первички'), 'сверено')
    await user.click(within(dialog).getByRole('button', { name: /Сохранить проверку/ }))
    expect(await within(dialog).findByText(/version профиля\/проверки|Проверка изменилась/)).toBeTruthy()
  })

  it('allocation: available exceeded и успех; replay honest', async () => {
    const user = userEvent.setup()
    setup()
    render(<PurchaseAccountingTab />)
    await user.click(screen.getByRole('button', { name: /Распределить оплату lot-1/ }))
    const dialog = await screen.findByRole('dialog')
    const amount = within(dialog).getByLabelText('Сумма распределения')
    await user.clear(amount); await user.type(amount, '400.00')
    await user.type(within(dialog).getByLabelText('Основание распределения'), 'частичная оплата')
    await user.click(within(dialog).getByRole('button', { name: /Распределить/ }))
    expect(within(dialog).getByText(/доступный остаток/)).toBeTruthy()
    expect(mocks.allocate.mutateAsync).not.toHaveBeenCalled()

    await user.clear(amount); await user.type(amount, '200.00')
    mocks.allocate.mutateAsync.mockResolvedValue({ allocation: LINE.allocations[0], replayed: true })
    await user.click(within(dialog).getByRole('button', { name: /Распределить/ }))
    await waitFor(() => expect(mocks.allocate.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.allocate.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ expenseEntryId: 'exp-1', lotId: 'lot-1', amount: '200.00', reason: 'частичная оплата' })
    expect(await screen.findByText(/дубль не создан/)).toBeTruthy()
  })

  it('reverse: сторно с основанием; повтор 409', async () => {
    const user = userEvent.setup()
    setup()
    render(<PurchaseAccountingTab />)
    await user.click(screen.getByText(/Распределения: 1/))
    await user.click(within(screen.getByText(/Распределения: 1/).closest('details') as HTMLElement).getByRole('button', { name: /Сторнировать распределение alloc-1/ }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Основание сторно'), 'ошибочная привязка')
    mocks.reverse.mutateAsync.mockRejectedValue(new ApiError({ code: 'ALLOCATION_NOT_ACTIVE', message: 'x', status: 409 }))
    await user.click(within(dialog).getByRole('button', { name: /Сторнировать/ }))
    expect(await within(dialog).findByText(/уже отменено/)).toBeTruthy()
  })
})

describe('PurchaseAccountingTab: RBAC/состояния', () => {
  it('accountant не имеет доступа (owner-only)', () => {
    mocks.role = 'accountant'
    setup()
    render(<PurchaseAccountingTab />)
    expect(screen.getByText('Закупочный учёт доступен только владельцу')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Закупочный учёт' })).toBeNull()
    expect(screen.queryByLabelText('Налоговый режим закупок')).toBeNull()
  })

  it('пустой регистр и ошибка контекста', () => {
    setup({ ...CONTEXT, lines: [], expenses: [], total: 0, totalPages: 0 })
    render(<PurchaseAccountingTab />)
    expect(screen.getByText('Строк за период нет')).toBeTruthy()
    expect(screen.getByText('Нет расходов для распределения')).toBeTruthy()
    cleanup()
    mocks.context.data = null
    mocks.context.error = new ApiError({ code: 'PURCHASE_LIMIT_EXCEEDED', message: 'x', status: 422 })
    render(<PurchaseAccountingTab />)
    expect(screen.getByText(/10 000/)).toBeTruthy()
  })
})
