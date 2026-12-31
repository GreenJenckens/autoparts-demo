import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { OrderDetailDto } from '../../lib/orders-api'

const mocks = vi.hoisted(() => ({
  preview: { mutateAsync: vi.fn(), isPending: false },
  create: { mutateAsync: vi.fn(), isPending: false },
  send: { mutateAsync: vi.fn(), isPending: false },
  sync: { mutateAsync: vi.fn(), isPending: false },
  receipts: {
    data: { items: [] as unknown[], total: 0 },
    isPending: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
}))

vi.mock('../fiscal/queries', () => ({
  useFiscalPreviewMutation: () => mocks.preview,
  useCreateFiscalReceiptMutation: () => mocks.create,
  useSendFiscalReceiptMutation: () => mocks.send,
  useSyncFiscalReceiptMutation: () => mocks.sync,
  useFiscalReceiptsQuery: () => mocks.receipts,
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}))

import { FiscalReceiptPanel } from './FiscalReceiptPanel'

beforeAll(() => {
  // requestId должен быть UUID — проверяем формат в тесте создания.
})

afterEach(() => {
  cleanup()
  mocks.preview.mutateAsync.mockReset()
  mocks.create.mutateAsync.mockReset()
  mocks.send.mutateAsync.mockReset()
  mocks.sync.mutateAsync.mockReset()
  mocks.receipts.refetch.mockReset()
  mocks.receipts.data = { items: [], total: 0 }
  mocks.receipts.error = null
})

const ORDER = {
  id: '11111111-1111-4111-8111-111111111111',
  number: '1',
  clientEmail: 'fixture-94@example.test',
  clientPhone: '+7 000 000-00-30',
} as unknown as OrderDetailDto

const PREVIEW_RESPONSE = {
  preview: {
    previewVersion: 1 as const,
    previewHash: 'b'.repeat(64),
    purpose: 'payment' as const,
    paymentMethod: 'full_payment' as const,
    currency: 'RUB',
    totalKopecks: 779800,
    lines: [
      {
        orderLineId: '22222222-2222-4222-8222-222222222222',
        name: 'Колодки тормозные',
        article: '04465-33450',
        brand: 'BOSCH',
        qty: 2,
        priceKopecks: 389900,
        totalKopecks: 779800,
        vat: '20' as const,
        paymentMethod: 'full_payment' as const,
        paymentObject: 'product',
      },
    ],
    payments: [{ type: 'cash' as const, amountKopecks: 779800, sourceMethod: 'cash' }],
    company: { paymentAddress: 'г. Примероград', inn: '5501012345', sno: 5 as const },
    recipient: { email: 'fixture-94@example.test', phone: null },
    print: false,
    canSend: true,
    issues: [] as string[],
    warnings: [] as string[],
  },
  previewHash: 'b'.repeat(64),
  canSend: true,
  issues: [] as string[],
  warnings: [] as string[],
}

const RECEIPT_PENDING = {
  id: '33333333-3333-4333-8333-333333333333',
  requestId: '44444444-4444-4444-8444-444444444444',
  orderId: ORDER.id,
  paymentId: null,
  refundId: null,
  kind: 'sale',
  purpose: 'payment',
  amountKopecks: 779800,
  status: 'pending' as const,
  taskId: null,
  providerState: null,
  previewHash: PREVIEW_RESPONSE.previewHash,
  fiscalDocNo: null,
  fiscalData: null,
  preview: null,
  errorMessage: null,
  dispatchedAt: null,
  lastSyncedAt: null,
  createdAt: '2026-11-08T10:00:00.000Z',
  updatedAt: '2026-11-08T10:00:00.000Z',
}

const RECEIPT_QUEUED = { ...RECEIPT_PENDING, id: '55555555-5555-4555-8555-555555555555', status: 'queued' as const, taskId: 'task-1' }
const RECEIPT_UNKNOWN = { ...RECEIPT_PENDING, id: '66666666-6666-4666-8666-666666666666', status: 'unknown' as const, taskId: 'task-2', errorMessage: 'Таймаут КОМТЕТ' }

describe('FiscalReceiptPanel: RBAC и журнал', () => {
  it('бухгалтеру с finance:read доступен только журнал (без предпросмотра и действий)', () => {
    render(<FiscalReceiptPanel order={ORDER} role="accountant" />)
    expect(screen.getByRole('heading', { name: 'Фискальный чек' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Предпросмотр чека' })).toBeNull()
    expect(screen.getByText(/только чтение/)).toBeTruthy()
    expect(screen.getByLabelText('Фильтр по статусу чека')).toBeTruthy()
  })

  it('журнал: пустое состояние честное', () => {
    render(<FiscalReceiptPanel order={ORDER} role="owner" />)
    expect(screen.getByText('Чеков нет')).toBeTruthy()
    expect(screen.getByText(/Создайте чек из предпросмотра/)).toBeTruthy()
  })

  it('журнал: unknown не отправляется повторно, доступна сверка', () => {
    mocks.receipts.data = { items: [RECEIPT_UNKNOWN], total: 1 }
    render(<FiscalReceiptPanel order={ORDER} role="owner" />)
    expect(screen.getAllByText('результат неизвестен').length).toBeGreaterThan(0)
    expect(screen.getByText(/автоповтор запрещён/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Отправить' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Сверить' })).toBeTruthy()
  })

  it('журнал: pending отправляется, кнопка вызывает send', async () => {
    const user = userEvent.setup()
    mocks.receipts.data = { items: [RECEIPT_PENDING], total: 1 }
    mocks.send.mutateAsync.mockResolvedValue(RECEIPT_QUEUED)
    render(<FiscalReceiptPanel order={ORDER} role="owner" />)
    await user.click(screen.getByRole('button', { name: 'Отправить' }))
    await waitFor(() => expect(mocks.send.mutateAsync).toHaveBeenCalledWith(RECEIPT_PENDING.id))
    await waitFor(() => expect(screen.getAllByText(/в очереди/).length).toBeGreaterThan(0))
  })

  it('журнал: queued сверяется через sync', async () => {
    const user = userEvent.setup()
    mocks.receipts.data = { items: [RECEIPT_QUEUED], total: 1 }
    mocks.sync.mutateAsync.mockResolvedValue({ ...RECEIPT_QUEUED, status: 'succeeded', fiscalDocNo: 'FD-1' })
    render(<FiscalReceiptPanel order={ORDER} role="owner" />)
    await user.click(screen.getByRole('button', { name: 'Сверить' }))
    await waitFor(() => expect(mocks.sync.mutateAsync).toHaveBeenCalledWith(RECEIPT_QUEUED.id))
    await waitFor(() => expect(screen.getAllByText(/фискализирован/).length).toBeGreaterThan(0))
    expect(screen.getByText(/ФД № FD-1/)).toBeTruthy()
  })
})

describe('FiscalReceiptPanel: создание чека из предпросмотра', () => {
  it('создаёт чек с previewHash и UUID requestId, затем показывает pending', async () => {
    const user = userEvent.setup()
    mocks.preview.mutateAsync.mockResolvedValue(PREVIEW_RESPONSE)
    mocks.create.mutateAsync.mockResolvedValue(RECEIPT_PENDING)
    render(<FiscalReceiptPanel order={ORDER} role="owner" />)

    await user.click(screen.getByRole('button', { name: 'Предпросмотр чека' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Сформировать предпросмотр' }))
    expect(await within(dialog).findByText('можно создать и отправить')).toBeTruthy()

    await user.click(within(dialog).getByRole('button', { name: 'Создать чек' }))
    await waitFor(() => expect(mocks.create.mutateAsync).toHaveBeenCalledTimes(1))
    const input = mocks.create.mutateAsync.mock.calls[0]?.[0] as Record<string, unknown>
    expect(input['orderId']).toBe(ORDER.id)
    expect(input['previewHash']).toBe(PREVIEW_RESPONSE.previewHash)
    expect(input['purpose']).toBe('payment')
    expect(input['print']).toBe(false)
    expect(String(input['requestId'])).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText(/Чек создан \(7 798,00 ₽, ожидает отправки\)/)).toBeTruthy()
    expect(screen.getAllByText('ожидает отправки').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Отправить чек' })).toBeTruthy()
  })

  it('409 PREVIEW_CHANGED: понятное сообщение и обновление предпросмотра', async () => {
    const user = userEvent.setup()
    mocks.preview.mutateAsync.mockResolvedValue(PREVIEW_RESPONSE)
    mocks.create.mutateAsync.mockRejectedValue(
      new ApiError({ code: 'PREVIEW_CHANGED', message: 'preview changed', status: 409 }),
    )
    render(<FiscalReceiptPanel order={ORDER} role="owner" />)
    await user.click(screen.getByRole('button', { name: 'Предпросмотр чека' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Сформировать предпросмотр' }))
    await within(dialog).findByText('можно создать и отправить')
    await user.click(within(dialog).getByRole('button', { name: 'Создать чек' }))

    expect(await within(dialog).findByText('Чек не создан')).toBeTruthy()
    expect(within(dialog).getByText(/Обновите предпросмотр и создайте чек заново/)).toBeTruthy()
    expect(within(dialog).getAllByText(/Данные чека изменились после предпросмотра/).length).toBeGreaterThan(0)
    expect((within(dialog).getByRole('button', { name: 'Создать чек' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('503 SECRETS_KEY_MISSING при создании: без фейкового успеха', async () => {
    const user = userEvent.setup()
    mocks.preview.mutateAsync.mockResolvedValue(PREVIEW_RESPONSE)
    mocks.create.mutateAsync.mockRejectedValue(
      new ApiError({ code: 'SECRETS_KEY_MISSING', message: 'no key', status: 503 }),
    )
    render(<FiscalReceiptPanel order={ORDER} role="owner" />)
    await user.click(screen.getByRole('button', { name: 'Предпросмотр чека' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Сформировать предпросмотр' }))
    await within(dialog).findByText('можно создать и отправить')
    await user.click(within(dialog).getByRole('button', { name: 'Создать чек' }))

    expect(await within(dialog).findByText(/ключ шифрования секретов/)).toBeTruthy()
    expect(screen.queryByText(/Чек создан/)).toBeNull()
  })

  it('FISCAL_NOT_CONFIGURED: issues и ссылка в настройки', async () => {
    const user = userEvent.setup()
    mocks.preview.mutateAsync.mockRejectedValue(
      new ApiError({
        code: 'FISCAL_NOT_CONFIGURED',
        message:
          'Фискальный контур не настроен: фискальный контур не включён; секрет КОМТЕТ не настроен (shopId/secretKey/queueId)',
        status: 409,
      }),
    )
    render(<FiscalReceiptPanel order={ORDER} role="owner" />)
    await user.click(screen.getByRole('button', { name: 'Предпросмотр чека' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Сформировать предпросмотр' }))

    expect(await within(dialog).findByText('Предпросмотр не сформирован')).toBeTruthy()
    expect(within(dialog).getAllByText(/фискальный контур не включён/).length).toBeGreaterThan(0)
    expect(within(dialog).getByRole('link', { name: 'Настройки → Интеграции' })).toBeTruthy()
  })
})
