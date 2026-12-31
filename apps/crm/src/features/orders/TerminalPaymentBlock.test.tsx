import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { OrderDetailDto } from '../../lib/orders-api'
import type { TerminalCapabilityDto, TerminalCommandDto } from '../../lib/terminal-api'

const mocks = vi.hoisted(() => ({
  preview: { mutateAsync: vi.fn(), isPending: false },
  create: { mutateAsync: vi.fn(), isPending: false },
  cancel: { mutateAsync: vi.fn(), isPending: false },
  commands: {
    data: null as { items: TerminalCommandDto[]; total: number; capabilities?: TerminalCapabilityDto[] } | null,
    isPending: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
}))

vi.mock('../terminal/queries', () => ({
  useTerminalCommandsQuery: () => mocks.commands,
  usePreviewTerminalCommandMutation: () => mocks.preview,
  useCreateTerminalCommandMutation: () => mocks.create,
  useCancelTerminalCommandMutation: () => mocks.cancel,
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}))

import { TerminalPaymentBlock } from './TerminalPaymentBlock'

beforeEach(() => {
  mocks.commands.data = { items: [], total: 0 }
  mocks.commands.error = null
})

afterEach(() => {
  cleanup()
  mocks.preview.mutateAsync.mockReset()
  mocks.create.mutateAsync.mockReset()
  mocks.cancel.mutateAsync.mockReset()
  mocks.commands.refetch.mockReset()
  mocks.commands.data = { items: [], total: 0 }
  mocks.commands.error = null
})

const ORDER = {
  id: '11111111-1111-4111-8111-111111111111',
  number: '1',
  totalRetailKopecks: 125000,
} as unknown as OrderDetailDto

const COMMAND: TerminalCommandDto = {
  id: '22222222-2222-4222-8222-222222222222',
  orderId: ORDER.id,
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
}

const PREVIEW_READY = {
  preview: {
    orderId: ORDER.id,
    orderNumber: '1',
    orderVersion: 1,
    kind: 'purchase_card' as const,
    amountKopecks: 125000,
    currency: 'RUB',
    terminalId: 'term-1',
    contractId: 'TERM-1',
    sourceCommandId: null,
    sourceBankOperation: null,
  },
  previewHash: 'a'.repeat(64),
  terminalReady: true,
  blockedReason: null,
}

describe('TerminalPaymentBlock: RBAC и отображение', () => {
  it('бухгалтеру без orders:payment блок скрыт', () => {
    const { container } = render(<TerminalPaymentBlock order={ORDER} role="accountant" />)
    expect(container.textContent).toBe('')
  })

  it('менеджер видит оплату картой, СБП disabled, пустую историю', () => {
    render(<TerminalPaymentBlock order={ORDER} role="manager" />)
    expect(screen.getByRole('heading', { name: 'Оплата через терминал' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Оплата картой/ })).toBeTruthy()
    expect((screen.getByRole('button', { name: /СБП/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Терминальных команд по заказу ещё нет.')).toBeTruthy()
  })

  it('unknown-команда: баннер и блокировка новых оплат', () => {
    mocks.commands.data = { items: [{ ...COMMAND, status: 'unknown', agentState: 'unknown' }], total: 1 }
    render(<TerminalPaymentBlock order={ORDER} role="owner" />)
    expect(screen.getByText(/новые терминальные оплаты заблокированы/)).toBeTruthy()
    expect((screen.getByRole('button', { name: /Оплата картой/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('TerminalPaymentBlock: предпросмотр и создание', () => {
  it('предпросмотр готового терминала и создание команды', async () => {
    const user = userEvent.setup()
    mocks.preview.mutateAsync.mockResolvedValue(PREVIEW_READY)
    mocks.create.mutateAsync.mockResolvedValue(COMMAND)
    render(<TerminalPaymentBlock order={ORDER} role="owner" />)

    await user.click(screen.getByRole('button', { name: /Оплата картой/ }))
    const dialog = await screen.findByRole('dialog')
    expect((within(dialog).getByLabelText('Сумма оплаты терминалом') as HTMLInputElement).value).toBe('1 250,00')
    await user.click(within(dialog).getByRole('button', { name: 'Предпросмотр команды' }))
    expect(await within(dialog).findByText('терминал готов')).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Создать команду' }))

    await waitFor(() => expect(mocks.create.mutateAsync).toHaveBeenCalledTimes(1))
    const input = mocks.create.mutateAsync.mock.calls[0]?.[0] as Record<string, unknown>
    expect(input).toMatchObject({
      previewHash: PREVIEW_READY.previewHash,
      orderId: ORDER.id,
      kind: 'purchase_card',
      amountKopecks: 125000,
    })
    expect(String(input['requestId'])).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText(/Команда создана/)).toBeTruthy()
  })

  it('терминал не готов: причина и disabled-создание', async () => {
    const user = userEvent.setup()
    mocks.preview.mutateAsync.mockResolvedValue({ ...PREVIEW_READY, terminalReady: false, blockedReason: 'Нет активного агента терминала' })
    render(<TerminalPaymentBlock order={ORDER} role="owner" />)
    await user.click(screen.getByRole('button', { name: /Оплата картой/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Предпросмотр команды' }))
    expect(await within(dialog).findByText(/Нет активного агента терминала/)).toBeTruthy()
    expect((within(dialog).getByRole('button', { name: 'Создать команду' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('PREVIEW_CHANGED при создании: честное сообщение и обновление предпросмотра', async () => {
    const user = userEvent.setup()
    mocks.preview.mutateAsync.mockResolvedValue(PREVIEW_READY)
    mocks.create.mutateAsync.mockRejectedValue(new ApiError({ code: 'PREVIEW_CHANGED', message: 'x', status: 409 }))
    render(<TerminalPaymentBlock order={ORDER} role="owner" />)
    await user.click(screen.getByRole('button', { name: /Оплата картой/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Предпросмотр команды' }))
    await within(dialog).findByText('терминал готов')
    await user.click(within(dialog).getByRole('button', { name: 'Создать команду' }))
    expect(await within(dialog).findByText(/Данные команды изменились после предпросмотра/)).toBeTruthy()
    expect((within(dialog).getByRole('button', { name: 'Создать команду' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('отмена незапущенной команды', async () => {
    const user = userEvent.setup()
    mocks.commands.data = { items: [COMMAND], total: 1 }
    mocks.cancel.mutateAsync.mockResolvedValue({ ...COMMAND, status: 'cancelled' })
    render(<TerminalPaymentBlock order={ORDER} role="owner" />)
    await user.click(screen.getByRole('button', { name: 'Отменить' }))
    await waitFor(() => expect(mocks.cancel.mutateAsync).toHaveBeenCalledWith(COMMAND.id))
    expect(await screen.findByText('Команда отменена до выдачи агенту.')).toBeTruthy()
  })
})

describe('TerminalPaymentBlock: P8 СБП по контракту', () => {
  const CAP_CARD = { kind: 'purchase_card', supported: true, reviewed: true, available: true, reason: null }
  const CAP_SBP = { kind: 'purchase_sbp', supported: true, reviewed: true, available: true, reason: null }
  const SBP_PREVIEW = {
    ...PREVIEW_READY,
    preview: { ...PREVIEW_READY.preview, kind: 'purchase_sbp' as const },
  }

  it('полный контракт: СБП доступен, preview/create идут с purchase_sbp', async () => {
    const user = userEvent.setup()
    mocks.commands.data = { items: [], total: 0, capabilities: [CAP_CARD, CAP_SBP] }
    mocks.preview.mutateAsync.mockResolvedValue(SBP_PREVIEW)
    mocks.create.mutateAsync.mockResolvedValue({ ...COMMAND, kind: 'purchase_sbp', protocolKind: 'purchase_sbp' })
    render(<TerminalPaymentBlock order={ORDER} role="manager" />)
    const sbpButton = screen.getByRole('button', { name: 'Оплата СБП' }) as HTMLButtonElement
    expect(sbpButton.disabled).toBe(false)
    await user.click(sbpButton)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Оплата СБП через терминал/)).toBeTruthy()
    expect((within(dialog).getByLabelText('Сумма оплаты терминалом') as HTMLInputElement).value).toBe('1 250,00')
    await user.click(within(dialog).getByRole('button', { name: 'Предпросмотр команды' }))
    await waitFor(() => expect(mocks.preview.mutateAsync).toHaveBeenCalledWith({ orderId: ORDER.id, kind: 'purchase_sbp', amountKopecks: 125000 }))
    await within(dialog).findByText('терминал готов')
    await user.click(within(dialog).getByRole('button', { name: 'Создать команду' }))
    await waitFor(() => expect(mocks.create.mutateAsync).toHaveBeenCalledTimes(1))
    expect(mocks.create.mutateAsync.mock.calls[0]?.[0]).toMatchObject({ kind: 'purchase_sbp', amountKopecks: 125000 })
  })

  it('card-only контракт: СБП disabled с причиной, карта доступна', () => {
    mocks.commands.data = { items: [], total: 0, capabilities: [CAP_CARD] }
    render(<TerminalPaymentBlock order={ORDER} role="manager" />)
    expect((screen.getByRole('button', { name: 'Оплата картой' }) as HTMLButtonElement).disabled).toBe(false)
    const sbpButton = screen.getByRole('button', { name: 'Оплата СБП' }) as HTMLButtonElement
    expect(sbpButton.disabled).toBe(true)
    expect(sbpButton.getAttribute('title')).toContain('не разрешает')
    expect(screen.getByText(/СБП недоступен:.*не разрешает/)).toBeTruthy()
  })

  it('непроверенный контракт: СБП disabled, причина не фейковая', () => {
    mocks.commands.data = { items: [], total: 0, capabilities: [{ ...CAP_SBP, reviewed: false }] }
    render(<TerminalPaymentBlock order={ORDER} role="manager" />)
    const sbpButton = screen.getByRole('button', { name: 'Оплата СБП' }) as HTMLButtonElement
    expect(sbpButton.disabled).toBe(true)
    expect(screen.getByText(/СБП недоступен:.*не проверен/i)).toBeTruthy()
  })

  it('история purchase_sbp отображается как «Оплата СБП», не card', () => {
    mocks.commands.data = { items: [{ ...COMMAND, id: 'sbp-1', kind: 'purchase_sbp', protocolKind: 'purchase_sbp' }], total: 1, capabilities: [CAP_CARD, CAP_SBP] }
    render(<TerminalPaymentBlock order={ORDER} role="owner" />)
    const history = screen.getByLabelText('Терминальные команды заказа')
    expect(within(history).getByText('Оплата СБП')).toBeTruthy()
  })
})
