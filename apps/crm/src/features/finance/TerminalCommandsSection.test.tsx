import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { TerminalCommandDto } from '../../lib/terminal-api'
import { TerminalCommandsSection, type TerminalCommandsSectionProps } from './TerminalCommandsSection'

afterEach(() => {
  cleanup()
})

function command(overrides: Partial<TerminalCommandDto> = {}): TerminalCommandDto {
  return {
    id: 'cmd-1',
    orderId: 'order-1',
    terminalId: 'term-1',
    agentId: null,
    kind: 'purchase_card',
    protocolKind: 'purchase_card',
    agentState: 'queued',
    status: 'pending',
    amountKopecks: 125000,
    currency: 'RUB',
    providerRef: null,
    errorCode: null,
    errorMessage: null,
    requestId: null,
    createdAt: '2026-11-08T10:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    ...overrides,
  }
}

interface Handles {
  onFiltersChange: ReturnType<typeof vi.fn>
  onCancel: ReturnType<typeof vi.fn>
  onManualResolve: ReturnType<typeof vi.fn>
  onRetry: ReturnType<typeof vi.fn>
}

function renderSection(overrides: Partial<TerminalCommandsSectionProps> = {}): Handles {
  const onFiltersChange = vi.fn()
  const onCancel = vi.fn().mockResolvedValue(undefined)
  const onManualResolve = vi.fn().mockResolvedValue(undefined)
  const onRetry = vi.fn()
  const props: TerminalCommandsSectionProps = {
    commands: [command()],
    total: 1,
    isPending: false,
    isFetching: false,
    error: null,
    filters: { status: 'all', page: 0 },
    canAct: true,
    canResolve: true,
    busyCommandId: null,
    onFiltersChange,
    onCancel,
    onManualResolve,
    onRetry,
    ...overrides,
  }
  render(<TerminalCommandsSection {...props} />)
  return { onFiltersChange, onCancel, onManualResolve, onRetry }
}

describe('TerminalCommandsSection: история и отмена', () => {
  it('показывает команды со статусами и суммой; отмена только до выдачи', async () => {
    const user = userEvent.setup()
    renderSection({
      commands: [
        command({ id: 'queued', status: 'pending', agentState: 'queued' }),
        command({ id: 'started', status: 'sent', agentState: 'started', startedAt: '2026-11-08T10:01:00Z' }),
      ],
      total: 2,
    })
    expect(screen.getAllByText('Оплата картой').length).toBe(2)
    expect(screen.getAllByText('ожидает агента').length).toBeGreaterThan(0)
    expect(screen.getAllByText('получена рабочим местом').length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: 'Отменить' })).toHaveLength(1)
  })

  it('purchase_sbp отображается как «Оплата СБП»', () => {
    renderSection({ commands: [command({ id: 'sbp', kind: 'purchase_sbp', protocolKind: 'purchase_sbp' })], total: 1 })
    expect(screen.getByText('Оплата СБП')).toBeTruthy()
    expect(screen.queryByText('Оплата картой')).toBeNull()
  })

  it('успешная отмена показывает уведомление', async () => {
    const user = userEvent.setup()
    const { onCancel } = renderSection()
    await user.click(screen.getByRole('button', { name: 'Отменить' }))
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('Команда отменена до выдачи агенту.')).toBeTruthy()
  })

  it('ошибка отмены показывается честно', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn().mockRejectedValue(new Error('Нет связи'))
    renderSection({ onCancel })
    await user.click(screen.getByRole('button', { name: 'Отменить' }))
    expect(await screen.findByText('Действие с командой не выполнено')).toBeTruthy()
  })

  it('без orders:payment действие отмены скрыто', () => {
    renderSection({ canAct: false })
    expect(screen.queryByRole('button', { name: 'Отменить' })).toBeNull()
  })
})

describe('TerminalCommandsSection: unknown и ручное решение', () => {
  it('баннер unknown и owner-only кнопка', async () => {
    const user = userEvent.setup()
    const { onManualResolve } = renderSection({ commands: [command({ status: 'unknown', agentState: 'unknown' })], total: 1 })
    expect(screen.getByText(/новые денежные команды заблокированы/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Ручное решение' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/authority=operator, bankVerified=false/)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Применить решение' }))
    expect(within(dialog).getByText(/Причина решения — минимум 5 символов/)).toBeTruthy()
    expect(within(dialog).getByText(/Укажите ссылку\/номер документа/)).toBeTruthy()
    expect(within(dialog).getByText(/Подтвердите, что это ручное решение/)).toBeTruthy()

    await user.type(within(dialog).getByLabelText('Ссылка на документ'), 'DOC-1')
    await user.type(within(dialog).getByLabelText('Причина ручного решения'), 'подтверждено выпиской банка')
    await user.click(within(dialog).getByLabelText('Подтвердить ручное решение'))
    await user.click(within(dialog).getByRole('button', { name: 'Применить решение' }))

    await waitFor(() => expect(onManualResolve).toHaveBeenCalledTimes(1))
    const [target, resolution] = onManualResolve.mock.calls[0] as [TerminalCommandDto, Record<string, unknown>]
    expect(target.id).toBe('cmd-1')
    expect(resolution).toEqual({
      decision: 'payment_confirmed',
      evidence: 'reason=подтверждено выпиской банка; reference=DOC-1; source=bank_statement; method=card',
    })
    expect(await screen.findByText(/Ручное решение применено/)).toBeTruthy()
  })

  it('400 VALIDATION_ERROR показывается честно, без успеха', async () => {
    const user = userEvent.setup()
    const { onManualResolve } = renderSection({ commands: [command({ status: 'unknown' })], total: 1 })
    onManualResolve.mockRejectedValue(new ApiError({ code: 'VALIDATION_ERROR', message: 'validation', status: 400 }))
    await user.click(screen.getByRole('button', { name: 'Ручное решение' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Ссылка на документ'), 'DOC-1')
    await user.type(within(dialog).getByLabelText('Причина ручного решения'), 'подтверждено выпиской банка')
    await user.click(within(dialog).getByLabelText('Подтвердить ручное решение'))
    await user.click(within(dialog).getByRole('button', { name: 'Применить решение' }))

    expect(await within(dialog).findByText(/decision и evidence/)).toBeTruthy()
    expect(screen.queryByText(/Ручное решение применено/)).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('без owner ручное решение недоступно, но баннер объясняет', () => {
    renderSection({ commands: [command({ status: 'unknown' })], total: 1, canResolve: false })
    expect(screen.queryByRole('button', { name: 'Ручное решение' })).toBeNull()
    expect(screen.getByText(/Ручное решение доступно только владельцу/)).toBeTruthy()
  })
})

describe('TerminalCommandsSection: фильтры и состояния', () => {
  it('фильтр статуса и пагинация', async () => {
    const user = userEvent.setup()
    const handles = renderSection({ total: 31, filters: { status: 'all', page: 1 } })
    await user.selectOptions(screen.getByLabelText('Фильтр по статусу терминальной команды'), 'unknown')
    expect(handles.onFiltersChange).toHaveBeenCalledWith({ status: 'unknown', page: 0 })
    await user.click(screen.getByRole('button', { name: /Вперёд/ }))
    expect(handles.onFiltersChange).toHaveBeenCalledWith({ status: 'all', page: 2 })
  })

  it('пусто/ошибка/поллинг', async () => {
    const user = userEvent.setup()
    const handles = renderSection({ commands: [], total: 0 })
    expect(screen.getByText('Команд терминала нет')).toBeTruthy()
    cleanup()
    const errorHandles = renderSection({ error: new Error('boom'), commands: [] })
    expect(screen.getByText('История команд не загружена')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(errorHandles.onRetry).toHaveBeenCalled()
    cleanup()
    renderSection({ commands: [command({ status: 'pending' })], total: 1 })
    expect(screen.getByText('автообновление')).toBeTruthy()
    void handles
  })
})
