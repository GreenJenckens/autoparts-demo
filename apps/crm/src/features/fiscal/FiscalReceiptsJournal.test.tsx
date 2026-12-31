import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FiscalReceiptDto, FiscalReceiptStatus } from '../../lib/fiscal-api'
import { FiscalReceiptsJournal, type FiscalReceiptsJournalFilters } from './FiscalReceiptsJournal'

afterEach(() => {
  cleanup()
})

function receipt(id: string, status: FiscalReceiptStatus, overrides: Partial<FiscalReceiptDto> = {}): FiscalReceiptDto {
  return {
    id,
    requestId: `req-${id}`,
    orderId: 'order-1',
    paymentId: null,
    refundId: null,
    kind: 'sale',
    purpose: 'payment',
    amountKopecks: 125000,
    status,
    taskId: status === 'queued' || status === 'unknown' ? `task-${id}` : null,
    providerState: null,
    previewHash: null,
    fiscalDocNo: status === 'succeeded' ? `FD-${id}` : null,
    fiscalData: null,
    preview: null,
    errorMessage: status === 'failed' ? 'Ошибка КОМТЕТ' : null,
    dispatchedAt: null,
    lastSyncedAt: null,
    createdAt: '2026-11-08T10:00:00.000Z',
    updatedAt: '2026-11-08T10:00:00.000Z',
    ...overrides,
  }
}

const baseFilters: FiscalReceiptsJournalFilters = { status: 'all', page: 0 }

interface Handles {
  onFiltersChange: ReturnType<typeof vi.fn>
  onSend: ReturnType<typeof vi.fn>
  onSync: ReturnType<typeof vi.fn>
  onRetry: ReturnType<typeof vi.fn>
}

function renderJournal(overrides: Partial<Parameters<typeof FiscalReceiptsJournal>[0]> = {}): Handles {
  const onFiltersChange = vi.fn()
  const onSend = vi.fn()
  const onSync = vi.fn()
  const onRetry = vi.fn()
  const props = {
    receipts: [] as FiscalReceiptDto[],
    total: 0,
    isPending: false,
    isFetching: false,
    error: null,
    filters: baseFilters,
    canAct: true,
    busyReceiptId: null,
    actionError: null,
    notice: null,
    limit: 10,
    showOrderFilter: false,
    title: 'Журнал чеков',
    onFiltersChange,
    onSend,
    onSync,
    onRetry,
    ...overrides,
  }
  render(<FiscalReceiptsJournal {...props} />)
  return { onFiltersChange, onSend, onSync, onRetry }
}

describe('FiscalReceiptsJournal: статусы и действия', () => {
  it('показывает чеки со статусами, суммами и ФД', () => {
    renderJournal({
      receipts: [receipt('1', 'pending'), receipt('2', 'queued'), receipt('3', 'unknown'), receipt('4', 'succeeded')],
      total: 4,
    })
    expect(screen.getAllByText('ожидает отправки').length).toBeGreaterThan(0)
    expect(screen.getAllByText('в очереди').length).toBeGreaterThan(0)
    expect(screen.getAllByText('результат неизвестен').length).toBeGreaterThan(0)
    expect(screen.getAllByText('фискализирован').length).toBeGreaterThan(0)
    expect(screen.getByText('ФД № FD-4')).toBeTruthy()
    expect(screen.getAllByText(/taskId:/).length).toBe(2)
  })

  it('unknown: автоповтор запрещён, доступна только сверка', () => {
    renderJournal({ receipts: [receipt('u', 'unknown')], total: 1 })
    expect(screen.getByText(/автоповтор запрещён/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Отправить' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Сверить' })).toBeTruthy()
  })

  it('pending: кнопка отправки; failed — без кнопок', () => {
    renderJournal({ receipts: [receipt('p', 'pending'), receipt('f', 'failed')], total: 2 })
    expect(screen.getByRole('button', { name: 'Отправить' })).toBeTruthy()
    expect(screen.getByText('Ошибка КОМТЕТ')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Сверить' })).toBeNull()
  })

  it('canAct=false: только чтение, без действий', () => {
    renderJournal({ receipts: [receipt('p', 'pending')], total: 1, canAct: false })
    expect(screen.queryByRole('button', { name: 'Отправить' })).toBeNull()
    expect(screen.getByText(/только чтение \(нет orders:payment\)/)).toBeTruthy()
  })

  it('действия вызывают callbacks', async () => {
    const user = userEvent.setup()
    const handles = renderJournal({ receipts: [receipt('p', 'pending')], total: 1 })
    await user.click(screen.getByRole('button', { name: 'Отправить' }))
    expect(handles.onSend).toHaveBeenCalledTimes(1)
    expect(handles.onSend.mock.calls[0]?.[0]).toMatchObject({ id: 'p' })
  })
})

describe('FiscalReceiptsJournal: фильтры и пагинация', () => {
  it('фильтр статуса сбрасывает страницу', async () => {
    const user = userEvent.setup()
    const handles = renderJournal({ receipts: [receipt('p', 'pending')], total: 1, filters: { status: 'all', page: 2 } })
    await user.selectOptions(screen.getByLabelText('Фильтр по статусу чека'), 'queued')
    expect(handles.onFiltersChange).toHaveBeenCalledWith({ status: 'queued', page: 0 })
  })

  it('пагинация: вперёд/назад и границы', async () => {
    const user = userEvent.setup()
    const handles = renderJournal({
      receipts: [receipt('p', 'pending')],
      total: 31,
      filters: { status: 'all', page: 1 },
    })
    expect(screen.getByText(/стр. 2 из 4 · всего 31/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /Вперёд/ }))
    expect(handles.onFiltersChange).toHaveBeenCalledWith({ status: 'all', page: 2 })
    await user.click(screen.getByRole('button', { name: /Назад/ }))
    expect(handles.onFiltersChange).toHaveBeenCalledWith({ status: 'all', page: 0 })
  })

  it('фильтр по заказу применяется кнопкой', async () => {
    const user = userEvent.setup()
    const handles = renderJournal({ receipts: [receipt('p', 'pending')], total: 1, showOrderFilter: true })
    const orderInput = screen.getByLabelText('Фильтр чеков по ID заказа')
    await user.type(orderInput, '11111111-1111-4111-8111-111111111111')
    await user.click(screen.getByRole('button', { name: 'Применить' }))
    expect(handles.onFiltersChange).toHaveBeenCalledWith({
      status: 'all',
      page: 0,
      orderId: '11111111-1111-4111-8111-111111111111',
    })
  })
})

describe('FiscalReceiptsJournal: состояния', () => {
  it('пустое состояние', () => {
    renderJournal()
    expect(screen.getByText('Чеков нет')).toBeTruthy()
    expect(screen.getByText(/Создайте чек из предпросмотра/)).toBeTruthy()
  })

  it('фильтр без результатов — отдельный текст', () => {
    renderJournal({ filters: { status: 'failed', page: 0 } })
    expect(screen.getByText(/По выбранному фильтру чеков нет/)).toBeTruthy()
  })

  it('ошибка с повтором', async () => {
    const user = userEvent.setup()
    const handles = renderJournal({ error: new Error('boom') })
    expect(screen.getByText('Журнал чеков не загружен')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(handles.onRetry).toHaveBeenCalled()
  })

  it('показан actionError без подмены успеха', () => {
    renderJournal({ receipts: [receipt('p', 'pending')], total: 1, actionError: 'Нет связи с сервером' })
    expect(screen.getByText('Действие с чеком не выполнено')).toBeTruthy()
    expect(screen.getByText('Нет связи с сервером')).toBeTruthy()
  })
})
