import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from './api'
import { buildAuditQuery, describeAuditError, isAuditForbidden, listAuditPage, normalizeAuditItem } from './audit-api'
import { getCompany, isVersionConflict, patchCompany } from './company-api'
import { normalizeOverview } from './overview-api'
import {
  downloadSalesCsv,
  getProfitReport,
  getSalesReport,
  normalizeProfitReport,
  normalizeSalesReport,
} from './reports-api'
import {
  createApiKey,
  describeSettingsError,
  listApiKeys,
  listSessions,
  revokeSession,
  updateProfile,
} from './settings-api'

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

function errorResponse(code: string, message: string, status: number): Response {
  return jsonResponse({ error: { code, message, requestId: 'req-1' } }, status)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('компания: GET/PATCH и конфликт версии', () => {
  it('GET /company читает DTO из { company }', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({
        company: {
          id: 'c1',
          name: 'AutoParts Demo',
          legalForm: 'ooo',
          inn: '5503012345',
          timezone: 'Etc/GMT-6',
          version: 2,
        },
      }),
    )
    const company = await getCompany()
    expect(company.version).toBe(2)
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('/company')
  })

  it('PATCH /company отправляет поля и обязательный expectedVersion', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({ company: { id: 'c1', name: 'Новое', legalForm: 'ooo', timezone: 'Etc/GMT-6', version: 3 } }),
    )
    const company = await patchCompany({ fields: { name: 'Новое', phone: null }, expectedVersion: 2, changed: ['name', 'phone'] })
    expect(company.version).toBe(3)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/company')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(String(init.body))).toEqual({ name: 'Новое', phone: null, expectedVersion: 2 })
  })

  it('409 VERSION_CONFLICT распознаётся и объясняется', async () => {
    mockFetch(() => errorResponse('VERSION_CONFLICT', 'Версия устарела', 409))
    const error = await patchCompany({ fields: {}, expectedVersion: 1, changed: [] }).catch((caught: unknown) => caught)
    expect(isVersionConflict(error)).toBe(true)
  })
})

describe('настройки: сессии, профиль, ключи', () => {
  it('GET /auth/sessions нормализует список', async () => {
    mockFetch(() =>
      jsonResponse({
        items: [
          { id: 's1', createdAt: '2026-11-06T08:00:00.000Z', ip: '127.0.0.1', userAgent: 'Chrome', current: true },
          { id: 's2', current: false },
        ],
      }),
    )
    const sessions = await listSessions()
    expect(sessions).toHaveLength(2)
    expect(sessions[0]?.current).toBe(true)
    expect(sessions[1]?.current).toBe(false)
  })

  it('DELETE /auth/sessions/:id кодирует id и не ждёт тела', async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }))
    await revokeSession('a/b')
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/auth/sessions/a%2Fb')
    expect(init.method).toBe('DELETE')
  })

  it('PATCH /auth/profile отправляет только переданные поля', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({ user: { id: 'u1', name: 'Иван', email: 'fixture-356@example.test' } }),
    )
    const user = await updateProfile({ email: 'fixture-356@example.test', currentPassword: 'secret' })
    expect(user.email).toBe('fixture-356@example.test')
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toEqual({ email: 'fixture-356@example.test', currentPassword: 'secret' })
  })

  it('GET /settings/api-keys не содержит сырых ключей, POST возвращает ключ один раз', async () => {
    mockFetch((url, init) => {
      if (init.method === 'POST') {
        return jsonResponse({
          key: 'pa_ab12cd34_0123456789abcdef0123456789abcdef',
          apiKey: { id: 'k2', name: 'Новый', prefix: 'ab12cd34', scopes: ['company:read'] },
        })
      }
      return jsonResponse({
        items: [{ id: 'k1', name: 'Сайт', prefix: 'ab12cd34', scopes: ['company:read'], createdAt: null }],
      })
    })
    const keys = await listApiKeys()
    expect(keys[0]?.prefix).toBe('ab12cd34')
    expect('rawKey' in (keys[0] ?? {})).toBe(false)

    const created = await createApiKey('Новый')
    expect(created.rawKey.startsWith('pa_')).toBe(true)
    expect(created.apiKey.id).toBe('k2')
  })

  it('ошибки настроек объясняются по коду и статусу', () => {
    expect(describeSettingsError(new ApiError({ code: 'CONFLICT', message: 'x', status: 409 }))).toContain('email')
    expect(describeSettingsError(new ApiError({ code: 'INVITE_INVALID', message: 'x', status: 400 }))).toContain(
      'недействительно',
    )
    expect(describeSettingsError(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))).toContain('прав')
  })
})

describe('аудит: запрос с курсором и нормализация', () => {
  it('buildAuditQuery: фильтры, курсор и лимит в допустимых границах', () => {
    const query = buildAuditQuery({
      filters: { action: 'company.updated', entity: '', actorUserId: 'u1', from: '2026-11-01', to: '' },
      cursor: 'abc',
      limit: 1000,
    })
    expect(query).toContain('action=company.updated')
    expect(query).toContain('actorUserId=u1')
    expect(query).toContain('from=2026-11-01')
    expect(query).toContain('cursor=abc')
    expect(query).toContain('limit=200')
    expect(query).not.toContain('entity=')
  })

  it('listAuditPage возвращает items и nextCursor', async () => {
    mockFetch(() =>
      jsonResponse({
        items: [
          {
            id: 'a1',
            createdAt: '2026-11-06T08:00:00.000Z',
            action: 'company.updated',
            entity: 'company',
            entityId: 'c1',
            actor: { id: 'u1', name: 'Иван', email: 'fixture-76@example.test' },
            metadata: { changed: ['phone'] },
          },
        ],
        nextCursor: 'next-page',
      }),
    )
    const page = await listAuditPage({ filters: { action: '', entity: '', actorUserId: '', from: '', to: '' } })
    expect(page.items).toHaveLength(1)
    expect(page.nextCursor).toBe('next-page')
    expect(page.items[0]?.actor?.name).toBe('Иван')
  })

  it('actor = null для системных событий; 403 — отдельное состояние', () => {
    const item = normalizeAuditItem({
      id: 'a1',
      action: 'auth.login',
      entity: 'user',
      actor: null,
      metadata: null,
    })
    expect(item?.actor).toBeNull()
    const forbidden = new ApiError({ code: 'FORBIDDEN', message: 'no', status: 403 })
    expect(isAuditForbidden(forbidden)).toBe(true)
    expect(describeAuditError(forbidden)).toContain('владельцу')
  })
})

describe('отчёты: маппинг и CSV', () => {
  it('GET /reports/sales передаёт период и группировку', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({
        from: '2026-11-01',
        to: '2026-11-06',
        groupBy: 'brand',
        rows: [{ key: 'BOSCH', label: 'BOSCH', salesQty: 2, salesKopecks: 500_000, returnsQty: 0, returnsKopecks: 0, netKopecks: 500_000 }],
        totals: { salesQty: 2, salesKopecks: 500_000, returnsQty: 0, returnsKopecks: 0, netKopecks: 500_000 },
        ordersCount: 1,
        truncated: true,
      }),
    )
    const report = await getSalesReport({ from: '2026-11-01', to: '2026-11-06', groupBy: 'brand' })
    expect(report.truncated).toBe(true)
    expect(report.rows[0]?.netKopecks).toBe(500_000)
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('from=2026-11-01')
    expect(url).toContain('groupBy=brand')
  })

  it('GET /reports/profit: partial, unknownCostQty, ДДС, notes', async () => {
    mockFetch(() =>
      jsonResponse({
        from: '2026-11-01',
        to: '2026-11-06',
        revenueKopecks: 500_000,
        costKopecks: 300_000,
        grossMarginKopecks: 200_000,
        unknownCostQty: 2,
        partial: true,
        cashFlow: { incomeKopecks: 500_000, expenseKopecks: 0, refundKopecks: 0, netKopecks: 500_000 },
        byDay: [{ date: '2026-11-06', revenueKopecks: 500_000, costKopecks: 300_000, grossMarginKopecks: 200_000, netCashKopecks: 500_000 }],
        notes: ['у 2 позиций нет закупочной цены'],
      }),
    )
    const report = await getProfitReport({ from: '2026-11-01', to: '2026-11-06' })
    expect(report.partial).toBe(true)
    expect(report.unknownCostQty).toBe(2)
    expect(report.cashFlow.netKopecks).toBe(500_000)
    expect(report.byDay).toHaveLength(1)
    expect(report.notes[0]).toContain('закупочной цены')
  })

  it('CSV скачивается как blob с именем из Content-Disposition', async () => {
    mockFetch(
      () =>
        new Response(new Blob(['Период;Группа\n'], { type: 'text/csv; charset=utf-8' }), {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="sales-2026-11-01-2026-11-06.csv"',
          },
        }),
    )
    const file = await downloadSalesCsv({ from: '2026-11-01', to: '2026-11-06', groupBy: 'day' })
    expect(file.filename).toBe('sales-2026-11-01-2026-11-06.csv')
    expect(file.blob.size).toBeGreaterThan(0)
  })

  it('нормализация устойчива к отсутствующим полям', () => {
    const sales = normalizeSalesReport({ from: '2026-11-01', to: '2026-11-06' })
    expect(sales.rows).toEqual([])
    expect(sales.totals.salesKopecks).toBe(0)
    expect(sales.groupBy).toBe('day')

    const profit = normalizeProfitReport({ from: '2026-11-01', to: '2026-11-06' })
    expect(profit.cashFlow).toEqual({ incomeKopecks: 0, expenseKopecks: 0, refundKopecks: 0, netKopecks: 0 })
    expect(profit.partial).toBe(false)
  })
})

describe('обзор', () => {
  it('GET /overview нормализует счётчики; finance=null сохраняется', () => {
    const payload = normalizeOverview({
      orders: { total: 1, byStatus: { new: 1 }, active: 1 },
      clients: { total: 0 },
      warehouse: { lotsWithStock: 0, remainingQty: 0 },
      receipts: { awaiting: 0 },
      documents: { last7Days: 0 },
      finance: null,
      suppliers: { ready: 0, blockedExternal: 7, error: 0 },
    })
    expect(payload.finance).toBeNull()
    expect(payload.suppliers.blockedExternal).toBe(7)
  })
})
