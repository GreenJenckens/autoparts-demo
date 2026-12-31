import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, ApiUnavailableError, setUnauthorizedHandler } from './api'
import {
  cancelPayment,
  createFinanceCategory,
  createFinanceEntry,
  createPayment,
  describeFinanceError,
  getFinanceSummary,
  getOrderPayments,
  getTerminalStatus,
  listFinanceCategories,
  listFinanceEntries,
  refundPayment,
  reverseFinanceEntry,
  updateFinanceCategory,
} from './finance-api'

type FetchMock = ReturnType<typeof vi.fn>

function mockFetch(responder: (url: string, init: RequestInit) => Response | Promise<Response>): FetchMock {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(responder(String(input), init ?? {})),
  )
  vi.stubGlobal('fetch', mock)
  return mock
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function clearCookies(): void {
  for (const chunk of document.cookie.split(';')) {
    const name = chunk.split('=')[0]?.trim()
    if (name) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`
    }
  }
}

const PAYMENTS_FIXTURE = {
  payments: [
    {
      id: 'pay-1',
      orderId: 'order-1',
      requestId: 'req-1',
      method: 'cash',
      amountKopecks: 100000,
      status: 'succeeded',
      comment: 'Наличные',
      paidAt: '2026-11-06T00:00:00.000Z',
      createdAt: '2026-11-06T00:00:00.000Z',
      terminalCommand: null,
      fiscalReceipt: null,
    },
    {
      id: 'pay-2',
      orderId: 'order-1',
      method: 'terminal_card',
      amountKopecks: 50000,
      status: 'pending',
      createdAt: '2026-11-06T00:00:01.000Z',
      terminalCommand: {
        id: 'cmd-1',
        provider: 'alfa',
        kind: 'charge',
        amountKopecks: 50000,
        status: 'blocked_external',
        errorCode: 'not_configured',
        errorMessage: 'Ключи Альфа-Банка не заданы',
      },
    },
  ],
  refunds: [
    {
      id: 'ref-1',
      orderId: 'order-1',
      paymentId: 'pay-1',
      method: 'cash',
      amountKopecks: 25000,
      status: 'succeeded',
      reason: 'Брак',
      createdAt: '2026-11-06T00:00:02.000Z',
    },
  ],
  balance: { totalKopecks: 200000, paidKopecks: 100000, refundedKopecks: 25000, balanceKopecks: 125000, paymentStatus: 'partial' },
  paymentStatus: 'partial',
  terminal: { status: 'blocked_external', provider: 'alfa', reason: 'Ключи не заданы', missing: ['ALFA_TOKEN'] },
  fiscal: { status: 'blocked_external', provider: 'comitet', reason: 'Нет токена', missing: ['KOMTET_TOKEN'] },
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  clearCookies()
})

describe('оплаты заказа', () => {
  it('GET /orders/:id/payments нормализует платежи/возвраты/интеграции', async () => {
    const fetchMock = mockFetch(() => jsonResponse(PAYMENTS_FIXTURE))
    const data = await getOrderPayments('order-1')

    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/orders/order-1/payments`)
    expect(data.payments).toHaveLength(2)
    expect(data.payments[0]).toMatchObject({ method: 'cash', status: 'succeeded', amountKopecks: 100000 })
    expect(data.payments[1]?.terminalCommand).toMatchObject({ status: 'blocked_external', errorCode: 'not_configured' })
    expect(data.refunds[0]).toMatchObject({ status: 'succeeded', amountKopecks: 25000 })
    expect(data.serverBalanceKopecks).toBe(125000)
    expect(data.serverPaymentStatus).toBe('partial')
    expect(data.terminal).toMatchObject({ status: 'blocked_external', missing: ['ALFA_TOKEN'] })
    expect(data.fiscal?.provider).toBe('comitet')
  })

  it('числовой balance тоже принимается', async () => {
    mockFetch(() => jsonResponse({ payments: [], refunds: [], balance: 0, paymentStatus: 'paid', terminal: null, fiscal: null }))
    const data = await getOrderPayments('order-1')
    expect(data.serverBalanceKopecks).toBe(0)
  })

  it('POST оплаты: тело, CSRF, ответ payment', async () => {
    document.cookie = 'csrf_token=csrf-pay; path=/'
    const fetchMock = mockFetch(() =>
      jsonResponse(
        { payment: { id: 'pay-1', orderId: 'order-1', method: 'cash', amountKopecks: 100000, status: 'succeeded' } },
        201,
      ),
    )
    const payment = await createPayment('order-1', { method: 'cash', amountKopecks: 100000, requestId: 'req-1', comment: 'Наличные' })

    expect(payment).toMatchObject({ id: 'pay-1', status: 'succeeded', method: 'cash' })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/orders/order-1/payments`)
    expect(init.method).toBe('POST')
    expect((init.headers as Headers).get('x-csrf-token')).toBe('csrf-pay')
    expect(init.body).toBe(
      JSON.stringify({ method: 'cash', amountKopecks: 100000, requestId: 'req-1', comment: 'Наличные' }),
    )
  })

  it('возврат и отмена используют правильные пути', async () => {
    const fetchMock = mockFetch((url) =>
      url.includes('/refunds')
        ? jsonResponse({ refund: { id: 'ref-1', orderId: 'o', paymentId: 'p', method: 'cash', amountKopecks: 5000, status: 'succeeded', reason: 'Брак' } }, 201)
        : new Response(null, { status: 204 }),
    )
    const refund = await refundPayment('pay-1', { amountKopecks: 5000, requestId: 'r-2', reason: 'Брак' })
    expect(refund).toMatchObject({ id: 'ref-1', status: 'succeeded' })
    await cancelPayment('pay-1')
    const calls = fetchMock.mock.calls as [string, RequestInit][]
    expect(calls[0]?.[0]).toBe(`${API_BASE_URL}/payments/pay-1/refunds`)
    expect(calls[0]?.[1].body).toBe(JSON.stringify({ amountKopecks: 5000, requestId: 'r-2', reason: 'Брак' }))
    expect(calls[1]?.[0]).toBe(`${API_BASE_URL}/payments/pay-1/cancel`)
    expect(calls[1]?.[1].method).toBe('POST')
  })

  it('терминал/чек: blocked_external с missing', async () => {
    mockFetch(() =>
      jsonResponse({ status: 'blocked_external', provider: 'alfa', reason: 'Нет ключей', missing: ['ALFA_TOKEN'] }),
    )
    const terminal = await getTerminalStatus()
    expect(terminal).toMatchObject({ status: 'blocked_external', missing: ['ALFA_TOKEN'] })
  })

  it('некорректный ответ оплат → INVALID_RESPONSE', async () => {
    mockFetch(() => jsonResponse({ nope: true }))
    await expect(getOrderPayments('order-1')).rejects.toBeInstanceOf(ApiError)
  })
})

describe('ошибки денег', () => {
  it('ORDER_NOT_PAID объясняется и распознаётся', async () => {
    mockFetch(() => jsonResponse({ error: { code: 'ORDER_NOT_PAID', message: 'Не оплачен' } }, 409))
    let error: unknown
    try {
      await createPayment('order-1', { method: 'cash', amountKopecks: 1, requestId: 'x' })
    } catch (caught) {
      error = caught
    }
    expect(describeFinanceError(error)).toContain('не оплачен')
    expect(describeFinanceError(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))).toContain(
      'бновите',
    )
    expect(
      describeFinanceError(new ApiError({ code: 'REFUND_EXCEEDS_PAYMENT', message: 'x', status: 409 })),
    ).toContain('Возврат больше')
  })

  it('403 и сеть пробрасываются как раньше', async () => {
    mockFetch(() => jsonResponse({ error: { code: 'FORBIDDEN', message: 'Нет права' } }, 403))
    await expect(
      createPayment('order-1', { method: 'cash', amountKopecks: 1, requestId: 'x' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    await expect(getOrderPayments('order-1')).rejects.toBeInstanceOf(ApiUnavailableError)
  })
})

describe('финансовый журнал', () => {
  it('GET entries: даты/вид/limit и нормализация', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({
        items: [
          {
            id: 'entry-1',
            kind: 'income',
            account: 'cash',
            amountKopecks: 100000,
            occurredAt: '2026-11-06',
            source: 'manual',
            category: { name: 'Продажи' },
            createdBy: { id: 'u', name: 'Бухгалтер' },
          },
          { id: 'broken' },
        ],
      }),
    )
    const entries = await listFinanceEntries({ from: '2026-11-01', to: '2026-11-30', kind: 'income' })
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ kind: 'income', categoryName: 'Продажи', createdByName: 'Бухгалтер' })
    const url = (fetchMock.mock.calls[0] as [string, RequestInit])[0]
    expect(url).toContain('from=2026-11-01')
    expect(url).toContain('to=2026-11-30')
    expect(url).toContain('kind=income')
    expect(url).toContain('limit=100')
  })

  it('POST ручной записи и сторно', async () => {
    const fetchMock = mockFetch((url) =>
      url.includes('/reverse')
        ? jsonResponse({ entry: { id: 'entry-2', kind: 'reversal', account: 'cash', amountKopecks: -1000, occurredAt: '2026-11-06' } }, 201)
        : jsonResponse({ entry: { id: 'entry-1', kind: 'expense', account: 'cash', amountKopecks: 1000, occurredAt: '2026-11-06' } }, 201),
    )
    const created = await createFinanceEntry({
      kind: 'expense',
      account: 'cash',
      amountKopecks: 1000,
      occurredAt: '2026-11-06',
      comment: 'Мелочь',
    })
    expect(created).toMatchObject({ id: 'entry-1', kind: 'expense' })
    const reversed = await reverseFinanceEntry('entry-1', 'Ошибка суммы')
    expect(reversed).toMatchObject({ id: 'entry-2', kind: 'reversal' })

    const calls = fetchMock.mock.calls as [string, RequestInit][]
    expect(calls[0]?.[0]).toBe(`${API_BASE_URL}/finance/entries`)
    expect(calls[0]?.[1].body).toContain('"amountKopecks":1000')
    expect(calls[1]?.[0]).toBe(`${API_BASE_URL}/finance/entries/entry-1/reverse`)
    expect(calls[1]?.[1].body).toBe(JSON.stringify({ reason: 'Ошибка суммы' }))
  })

  it('категории: список/создание/активность', async () => {
    const fetchMock = mockFetch((url, init) =>
      url.endsWith('/finance/categories') && (init.method ?? 'GET') === 'GET'
        ? jsonResponse({ items: [{ id: 'cat-1', kind: 'expense', name: 'Закупки', active: true }] })
        : jsonResponse({ category: { id: 'cat-1', kind: 'expense', name: 'Закупки', active: true } }, 201),
    )
    const categories = await listFinanceCategories()
    expect(categories[0]).toMatchObject({ name: 'Закупки', active: true })
    await createFinanceCategory({ kind: 'expense', name: 'Закупки' })
    await updateFinanceCategory('cat-1', { active: false })
    const calls = fetchMock.mock.calls as [string, RequestInit][]
    expect(calls[1]?.[1].method).toBe('POST')
    expect(calls[2]?.[1].method).toBe('PATCH')
    expect(calls[2]?.[1].body).toBe(JSON.stringify({ active: false }))
  })

  it('summary принимает обе схемы имён', async () => {
    mockFetch(() => jsonResponse({ income: 100000, expense: 40000, refunds: 10000, net: 50000 }))
    expect(await getFinanceSummary({ from: '2026-11-01', to: '2026-11-30' })).toEqual({
      incomeKopecks: 100000,
      expenseKopecks: 40000,
      refundsKopecks: 10000,
      netKopecks: 50000,
    })
  })
})
