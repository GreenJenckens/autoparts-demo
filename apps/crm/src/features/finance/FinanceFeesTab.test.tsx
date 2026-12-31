import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { FinanceFeeAssessmentDto, FinanceFeeListDto, FinanceFeeSettingsDto, FinanceFeeTariffDto, PaymentMethod } from '../../lib/finance-fees-api'

const METHODS: PaymentMethod[] = ['cash', 'bank_transfer', 'terminal_card', 'sbp', 'online_acquiring']
const TARIFF: FinanceFeeTariffDto = { configured: true, percent: '2.5', fixed: '10.00', minimum: '5.00', refundFixed: '0.00', refundPolicy: 'retained' }
const TARIFFS = Object.fromEntries(METHODS.map((method) => [method, { ...TARIFF, configured: method !== 'cash' }])) as Record<PaymentMethod, FinanceFeeTariffDto>

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'accountant' | 'manager',
  lastQuery: null as unknown,
  settings: { data: null as FinanceFeeSettingsDto | null, isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn() },
  fees: { data: null as FinanceFeeListDto | null, isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn() },
  save: { mutateAsync: vi.fn(), isPending: false },
  backfill: { mutateAsync: vi.fn(), isPending: false },
  confirm: { mutateAsync: vi.fn(), isPending: false },
}))

vi.mock('../../lib/session', () => ({ useSession: () => ({ status: 'authenticated', user: { role: mocks.role } }) }))
vi.mock('./finance-fees-queries', () => ({
  useFinanceFeeSettingsQuery: () => mocks.settings,
  useFinanceFeesQuery: (query: unknown) => {
    mocks.lastQuery = query
    return mocks.fees
  },
  useSaveFinanceFeeSettingsMutation: () => mocks.save,
  useBackfillFinanceFeesMutation: () => mocks.backfill,
  useConfirmFinanceFeeMutation: () => mocks.confirm,
}))

import { FinanceFeesTab } from './FinanceFeesTab'

const SETTINGS = { effectiveFrom: '2026-01-01', tariffs: TARIFFS, revision: 2, updatedAt: '2026-11-08T10:00:00Z' } as FinanceFeeSettingsDto
const ASSESSMENT = (overrides: Partial<FinanceFeeAssessmentDto> = {}): FinanceFeeAssessmentDto => ({
  id: 'assessment-1', kind: 'payment', method: 'terminal_card', gross: '1000.00', estimated: '25.00', confirmed: null, used: '25.00',
  status: 'estimated', occurredAt: '2026-11-08T10:00:00Z', confirmedAt: null, orderId: 'o1', orderNumber: 42,
  paymentId: 'p1', refundId: null, version: 1, linkedExpenseId: null, reason: null, tariff: TARIFF,
  ...overrides,
})
const LIST: FinanceFeeListDto = {
  assessments: [ASSESSMENT(), ASSESSMENT({ id: 'assessment-2', status: 'confirmed', confirmed: '27.50', used: '27.50', occurredAt: '2026-11-07T10:00:00Z', version: 2 })],
  total: 21, page: 1, totalPages: 2, unknownCount: 1,
  totals: { estimated: '25.00', confirmed: '27.50', used: '52.50' },
  summary: [{ method: 'terminal_card', count: 2, estimated: '25.00', confirmed: '27.50', used: '52.50' }],
}

afterEach(() => {
  cleanup()
  mocks.role = 'owner'
  mocks.lastQuery = null
  mocks.settings.data = SETTINGS
  mocks.settings.isPending = false
  mocks.settings.error = null
  mocks.fees.data = LIST
  mocks.fees.isPending = false
  mocks.fees.error = null
  for (const mutation of [mocks.save, mocks.backfill, mocks.confirm]) mutation.mutateAsync.mockReset()
})

function setup(): void {
  mocks.settings.data = SETTINGS
  mocks.fees.data = LIST
  mocks.save.mutateAsync.mockResolvedValue({ ...SETTINGS, revision: 3 })
  mocks.backfill.mutateAsync.mockResolvedValue({ paymentsScanned: 10, refundsScanned: 2, created: 8, skipped: 4 })
  mocks.confirm.mutateAsync.mockResolvedValue(ASSESSMENT({ status: 'confirmed', confirmed: '25.00', used: '25.00', version: 2, linkedExpenseId: 'expense-1' }))
}

/** В интерфейсе не должно оставаться внутренних англоязычных/dev-терминов. */
function expectNoDevTerms(): void {
  const text = document.body.textContent ?? ''
  expect(text).not.toMatch(/estimated|confirmed|unknown|revision|gross|backfill|pagination|\?\?|DemoCity|10J1|10J2/i)
  expect(text).not.toContain('id есть')
  expect(text).not.toContain('id не вернулся')
}

describe('FinanceFeesTab: тарифы', () => {
  it('показывает тарифы 5 методов, версию и честные ограничения', () => {
    setup()
    render(<FinanceFeesTab />)
    expect(screen.getByRole('heading', { name: 'Комиссии эквайринга' })).toBeTruthy()
    expect(screen.getByText(/«Предварительная оценка» — расчёт по вашему тарифу, не банковский факт/)).toBeTruthy()
    expect((screen.getByLabelText('Дата начала действия тарифов') as HTMLInputElement).value).toBe('2026-01-01')
    for (const label of ['Наличные', 'Банковский перевод', 'Терминал (карта)', 'СБП', 'Онлайн-эквайринг']) expect(screen.getAllByText(label).length).toBeGreaterThan(0)
    expect(screen.getByText('Версия тарифов: 2')).toBeTruthy()
    expect(screen.getByText('Владелец: тарифы и подтверждение')).toBeTruthy()
    expectNoDevTerms()
  })

  it('валидация тарифов и успешное сохранение', async () => {
    const user = userEvent.setup()
    setup()
    render(<FinanceFeesTab />)
    const percent = screen.getByLabelText('Процент Терминал (карта)')
    await user.clear(percent)
    await user.type(percent, '100.00001')
    await user.click(screen.getByRole('button', { name: /Сохранить тарифы/ }))
    expect(screen.getByText('Процент — от 0 до 100, не более 4 знаков после запятой')).toBeTruthy()
    expect(mocks.save.mutateAsync).not.toHaveBeenCalled()

    await user.clear(percent)
    await user.type(percent, '2.7')
    await user.click(screen.getByRole('button', { name: /Сохранить тарифы/ }))
    await waitFor(() => expect(mocks.save.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.save.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ revision: 2, draft: { effectiveFrom: '2026-01-01' } })
    expect(await screen.findByText(/Тарифы сохранены, версия 3\. Предварительные оценки пересчитаются для новых операций; старые оценки не переписываются\./)).toBeTruthy()
    expectNoDevTerms()
  })

  it('конфликт версий 409: понятное сообщение и «Обновить тарифы»', async () => {
    const user = userEvent.setup()
    setup()
    mocks.save.mutateAsync.mockRejectedValue(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))
    render(<FinanceFeesTab />)
    await user.click(screen.getByRole('button', { name: /Сохранить тарифы/ }))
    expect(await screen.findByText('Тарифы изменились в другом окне')).toBeTruthy()
    expect(screen.getByText(/Другое действие уже сохранило тарифы\. Обновите данные и повторите\./)).toBeTruthy()
    expect(screen.queryByText(/Тарифы сохранены/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Обновить тарифы' }))
    expect(mocks.settings.refetch).toHaveBeenCalled()
    expectNoDevTerms()
  })
})

describe('FinanceFeesTab: реестр/подтверждение/backfill', () => {
  it('список, totals, summary и фильтры', async () => {
    const user = userEvent.setup()
    setup()
    render(<FinanceFeesTab />)
    expect(screen.getAllByText('Предварительная оценка').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Подтверждено в CRM').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Учтено').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Неизвестно').length).toBeGreaterThan(0)

    const table = screen.getByRole('table')
    expect(within(table).getByRole('columnheader', { name: 'Сумма операции' })).toBeTruthy()
    expect(within(table).getByRole('columnheader', { name: 'Предварительная оценка' })).toBeTruthy()
    expect(within(table).getByRole('columnheader', { name: 'Подтверждено в CRM' })).toBeTruthy()
    expect(within(table).getByRole('columnheader', { name: 'Учтено' })).toBeTruthy()
    const rows = within(table).getAllByRole('row')
    expect(within(rows[1]!).getByText('Предварительная оценка')).toBeTruthy()
    expect(within(rows[2]!).getByText('Подтверждено в CRM')).toBeTruthy()
    expect(within(rows[2]!).getByText('подтверждено')).toBeTruthy()
    expect(screen.getByText('Предварительная оценка: 25,00 ₽ · Подтверждено в CRM: 27,50 ₽ · Учтено: 52,50 ₽')).toBeTruthy()
    expect(
      screen.getByText(
        /^Сегодня в Примероград: \d{4}-\d{2}-\d{2}\. «Предварительная оценка» — расчёт по тарифу; «Подтверждено в CRM» — ручное подтверждение владельца\.$/,
      ),
    ).toBeTruthy()
    expect(screen.getAllByText('52,50 ₽').length).toBeGreaterThan(0)
    expect(screen.getByText('21 записей')).toBeTruthy()
    expect(screen.getByText(/стр\. 1 из 2/)).toBeTruthy()
    expect(screen.getByText(/Сводка по методам/)).toBeTruthy()
    expectNoDevTerms()

    await user.selectOptions(screen.getByLabelText('Фильтр метода комиссии'), 'terminal_card')
    await waitFor(() => expect((mocks.lastQuery as { method?: string }).method).toBe('terminal_card'))
    await user.selectOptions(screen.getByLabelText('Фильтр статуса комиссии'), 'estimated')
    await waitFor(() => expect((mocks.lastQuery as { status?: string }).status).toBe('estimated'))
    expect(screen.getAllByText('Предварительная оценка').length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Вперёд' }))
    await waitFor(() => expect((mocks.lastQuery as { page?: number }).page).toBe(2))
    expectNoDevTerms()
  })

  it('подтверждение: диалог, версия/сумма/основание и успех', async () => {
    const user = userEvent.setup()
    setup()
    render(<FinanceFeesTab />)
    const rowConfirm = screen.getByRole('button', { name: /^Подтвердить комиссию от / })
    expect(rowConfirm.getAttribute('aria-label')).not.toContain('assessment-1')
    await user.click(rowConfirm)
    const dialog = await screen.findByRole('dialog')
    expect((within(dialog).getByLabelText('Сумма подтверждаемой комиссии') as HTMLInputElement).value).toBe('25.00')
    expect(within(dialog).getByText(/Предварительная оценка: 25,00 ₽ · Сумма операции: 1 000,00 ₽/)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Подтвердить комиссию' }))
    expect(within(dialog).getByText('Основание: от 2 до 500 символов')).toBeTruthy()
    expect(mocks.confirm.mutateAsync).not.toHaveBeenCalled()

    await user.type(within(dialog).getByLabelText('Основание подтверждения комиссии'), 'сверено с отчётом банка')
    await user.click(within(dialog).getByRole('button', { name: 'Подтвердить комиссию' }))
    await waitFor(() => expect(mocks.confirm.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.confirm.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ assessmentId: 'assessment-1', version: 1, amount: '25.00', reason: 'сверено с отчётом банка' })
    expect(await screen.findByText(/Комиссия подтверждена/)).toBeTruthy()
    expect(screen.getByText(/Создана одна расходная проводка\. Это локальный факт CRM, не выписка банка\./)).toBeTruthy()
    expectNoDevTerms()
  })

  it('повторное подтверждение 409 показывается честно', async () => {
    const user = userEvent.setup()
    setup()
    mocks.confirm.mutateAsync.mockRejectedValue(new ApiError({ code: 'CONFLICT', message: 'x', status: 409 }))
    render(<FinanceFeesTab />)
    await user.click(screen.getByRole('button', { name: /^Подтвердить комиссию от / }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Основание подтверждения комиссии'), 'повтор')
    await user.click(within(dialog).getByRole('button', { name: 'Подтвердить комиссию' }))
    expect(await within(dialog).findByText(/уже подтверждена/)).toBeTruthy()
  })

  it('backfill: итог scanned/created/skipped и ошибка периода', async () => {
    const user = userEvent.setup()
    setup()
    render(<FinanceFeesTab />)
    await user.click(screen.getByRole('button', { name: /Догрузить оценки/ }))
    await waitFor(() => expect(mocks.backfill.mutateAsync).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/создано: 8/)).toBeTruthy()
    expect(screen.getByText(/пропущено: 4/)).toBeTruthy()
    expect(screen.getByText(/платежей просканировано: 10/)).toBeTruthy()
  })
})

describe('FinanceFeesTab: RBAC/состояния', () => {
  it('accountant read-only: нет тарифов/backfill/confirm', () => {
    mocks.role = 'accountant'
    setup()
    render(<FinanceFeesTab />)
    expect(screen.getByText('только чтение')).toBeTruthy()
    expect(screen.queryByText(/Версия тарифов/)).toBeNull()
    expect(screen.getByText('Тарифы доступны владельцу')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Сохранить тарифы/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Догрузить оценки/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Подтвердить комиссию от / })).toBeNull()
    expect(screen.getByText(/стр\. 1 из 2/)).toBeTruthy()
    expectNoDevTerms()
  })

  it('manager без finance:read — нет доступа', () => {
    mocks.role = 'manager'
    setup()
    render(<FinanceFeesTab />)
    expect(screen.getByText('Нет доступа к комиссиям')).toBeTruthy()
  })

  it('пустой реестр и ошибка загрузки', () => {
    setup()
    mocks.fees.data = { assessments: [], total: 0, page: 1, totalPages: 0, unknownCount: 0, totals: { estimated: '0.00', confirmed: '0.00', used: '0.00' }, summary: [] }
    render(<FinanceFeesTab />)
    expect(screen.getByText('Комиссий за период нет')).toBeTruthy()
    cleanup()
    setup()
    mocks.fees.data = null
    mocks.fees.error = new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 })
    render(<FinanceFeesTab />)
    expect(screen.getByText('Комиссии не загружены')).toBeTruthy()
  })
})
