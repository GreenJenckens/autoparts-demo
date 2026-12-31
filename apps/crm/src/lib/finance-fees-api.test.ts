import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, setUnauthorizedHandler } from './api'
import {
  backfillFinanceFees,
  confirmFinanceFee,
  describeFinanceFeeError,
  getFinanceFeeSettings,
  listFinanceFees,
  saveFinanceFeeSettings,
} from './finance-fees-api'

const mockFetch = (responder: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(responder(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const TARIFF = { configured: true, percent: '2.5', fixed: '10.00', minimum: '5.00', refundFixed: '0.00', refundPolicy: 'retained' }
const TARIFFS = Object.fromEntries(['cash', 'bank_transfer', 'terminal_card', 'sbp', 'online_acquiring'].map((method) => [method, { ...TARIFF, configured: method !== 'cash' }]))
const SETTINGS = { effectiveFrom: '2026-01-01', tariffs: TARIFFS, revision: 2, updatedAt: '2026-11-08T10:00:00.000Z' }
const ASSESSMENT = {
  id: '11111111-1111-4111-8111-111111111111', kind: 'payment', method: 'terminal_card', gross: '1000.00', estimated: '25.00', confirmed: null,
  used: '25.00', status: 'estimated', occurredAt: '2026-11-08T10:00:00.000Z', confirmedAt: null, orderId: 'o1', orderNumber: 42,
  paymentId: 'p1', refundId: null, version: 1, linkedExpenseId: null, reason: null, tariff: TARIFF,
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('комиссии: тарифы', () => {
  it('GET/PUT settings: revision и draft 5 методов', async () => {
    const mock = mockFetch((url, init) => ((init.method ?? 'GET') === 'GET' ? json({ settings: SETTINGS }) : json({ settings: { ...SETTINGS, revision: 3 } })))
    const settings = await getFinanceFeeSettings()
    expect(settings.revision).toBe(2)
    expect(Object.keys(settings.tariffs)).toHaveLength(5)
    const saved = await saveFinanceFeeSettings({ revision: 2, draft: { effectiveFrom: '2026-01-01', tariffs: TARIFFS as never } })
    expect(saved.revision).toBe(3)
    const [url, init] = mock.mock.calls[1] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/finance/fees/settings`)
    expect(init.method).toBe('PUT')
    expect(JSON.parse(String(init.body))).toMatchObject({ revision: 2, draft: { effectiveFrom: '2026-01-01' } })
  })
})

describe('комиссии: реестр/backfill/confirm', () => {
  it('GET list: query filters/page/limit и totals/summary', async () => {
    const mock = mockFetch(() => json({
      assessments: [ASSESSMENT], total: 21, page: 2, totalPages: 2, unknownCount: 1,
      totals: { estimated: '25.00', confirmed: '0.00', used: '25.00' },
      summary: [{ method: 'terminal_card', count: 1, estimated: '25.00', confirmed: '0.00', used: '25.00' }],
    }))
    const list = await listFinanceFees({ from: '2026-11-01', to: '2026-11-08', method: 'terminal_card', status: 'estimated', page: 2, limit: 10 })
    expect(list.total).toBe(21)
    expect(list.totals.used).toBe('25.00')
    expect(list.summary[0]?.method).toBe('terminal_card')
    const url = (mock.mock.calls[0] as [string, RequestInit])[0]
    for (const part of ['from=2026-11-01', 'to=2026-11-08', 'method=terminal_card', 'status=estimated', 'page=2', 'limit=10']) expect(url).toContain(part)
  })

  it('POST backfill: период и итог', async () => {
    const mock = mockFetch(() => json({ paymentsScanned: 10, refundsScanned: 2, created: 8, skipped: 4 }))
    const result = await backfillFinanceFees({ from: '2026-11-01', to: '2026-11-08' })
    expect(result).toMatchObject({ paymentsScanned: 10, created: 8, skipped: 4 })
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/finance/fees/backfill`)
    expect(JSON.parse(String(init.body))).toEqual({ from: '2026-11-01', to: '2026-11-08' })
  })

  it('POST confirm: version/amount/occurredAt/reason и ответ assessment', async () => {
    const mock = mockFetch(() => json({ assessment: { ...ASSESSMENT, status: 'confirmed', confirmed: '27.50', used: '27.50', version: 2, linkedExpenseId: 'e1', reason: 'сверено' } }))
    const assessment = await confirmFinanceFee(ASSESSMENT.id, { version: 1, amount: '27.50', occurredAt: '2026-11-08', reason: 'сверено' })
    expect(assessment.status).toBe('confirmed')
    expect(assessment.linkedExpenseId).toBe('e1')
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/finance/fees/${ASSESSMENT.id}/confirm`)
    expect(JSON.parse(String(init.body))).toEqual({ version: 1, amount: '27.50', occurredAt: '2026-11-08', reason: 'сверено' })
  })

  it('errors: VERSION_CONFLICT/CONFLICT/FORBIDDEN', () => {
    const conflict = describeFinanceFeeError(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))
    expect(conflict).toContain('Тарифы уже изменились')
    expect(conflict).not.toMatch(/revision|version/i)
    expect(describeFinanceFeeError(new ApiError({ code: 'CONFLICT', message: 'x', status: 409 }))).toContain('уже подтверждена')
    const forbidden = describeFinanceFeeError(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))
    expect(forbidden).toContain('владельцу')
    expect(forbidden).not.toMatch(/settings:manage|finance:read/)
  })
})
