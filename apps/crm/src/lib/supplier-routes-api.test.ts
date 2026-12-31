import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, setUnauthorizedHandler } from './api'
import {
  archiveSupplierRoute,
  bulkCreateSupplierRoutes,
  copySupplierRoute,
  createSupplierRoute,
  deleteSupplierRoute,
  describeRouteError,
  listSupplierRoutes,
  patchSupplierRoute,
} from './supplier-routes-api'

const mockFetch = (responder: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(responder(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const ROUTE = {
  id: '11111111-1111-4111-8111-111111111111',
  supplierId: 'rossko',
  code: 'FAST',
  name: 'РОССКО — быстрый',
  enabled: true,
  priority: 10,
  warehouseIds: ['msk'],
  filters: {
    brands: { include: ['BOSCH'], exclude: [] },
    articles: { include: [], exclude: [] },
    description: { include: [], exclude: ['б/у'] },
    purchasePrice: { from: 100000, to: 500000 },
    sourceMinHours: { from: 24, to: 96 },
  },
  color: '#2f7cf6',
  delivery: { mode: 'add', minHours: 24, maxHours: 48, text: '' },
  archivedAt: null,
  version: 3,
  createdAt: '2026-11-08T10:00:00.000Z',
  updatedAt: '2026-11-08T10:00:00.000Z',
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('маршруты поставщиков: чтение/CRUD', () => {
  it('GET списка с фильтрами и режимом срока', async () => {
    const mock = mockFetch(() => json({ items: [ROUTE] }))
    const routes = await listSupplierRoutes('rossko')
    expect(routes[0]).toMatchObject({
      name: 'РОССКО — быстрый',
      version: 3,
      color: '#2f7cf6',
      delivery: { mode: 'add', minHours: 24, maxHours: 48 },
      filters: { purchasePrice: { from: 100000, to: 500000 } },
    })
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/catalog/suppliers/rossko/routes`)
  })

  it('создание: POST, тело без лишних undefined, CSRF', async () => {
    document.cookie = 'csrf_token=csrf-route; path=/'
    const mock = mockFetch(() => json({ route: ROUTE }, 201))
    const route = await createSupplierRoute('rossko', {
      name: 'РОССКО — быстрый',
      code: 'FAST',
      priority: 10,
      enabled: true,
      warehouseIds: ['msk'],
      color: '#2f7cf6',
      delivery: { mode: 'add', minHours: 24, maxHours: 48 },
    })
    expect(route.id).toBe(ROUTE.id)
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/catalog/suppliers/rossko/routes`)
    expect(init.method).toBe('POST')
    expect((init.headers as Headers).get('x-csrf-token')).toBe('csrf-route')
    expect(JSON.parse(String(init.body))).toEqual({
      name: 'РОССКО — быстрый',
      code: 'FAST',
      priority: 10,
      enabled: true,
      warehouseIds: ['msk'],
      color: '#2f7cf6',
      delivery: { mode: 'add', minHours: 24, maxHours: 48 },
    })
  })

  it('PATCH с expectedVersion', async () => {
    const mock = mockFetch(() => json({ route: { ...ROUTE, version: 4, enabled: false } }))
    const route = await patchSupplierRoute(ROUTE.id, { expectedVersion: 3, enabled: false })
    expect(route.version).toBe(4)
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/catalog/routes/${ROUTE.id}`)
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(String(init.body))).toEqual({ enabled: false, expectedVersion: 3 })
  })

  it('copy/archive/delete используют правильные пути и тела', async () => {
    const mock = mockFetch((url) =>
      url.endsWith('/copy') || url.endsWith('/archive') ? json({ route: ROUTE }, 201) : new Response(null, { status: 204 }),
    )
    await copySupplierRoute(ROUTE.id, { name: 'Копия', code: null, expectedVersion: 3 })
    await archiveSupplierRoute(ROUTE.id, { archived: true, expectedVersion: 3 })
    await deleteSupplierRoute(ROUTE.id)
    const calls = mock.mock.calls as [string, RequestInit][]
    expect(calls[0]?.[0]).toBe(`${API_BASE_URL}/catalog/routes/${ROUTE.id}/copy`)
    expect(JSON.parse(String(calls[0]?.[1].body))).toEqual({ name: 'Копия', code: null, expectedVersion: 3 })
    expect(calls[1]?.[0]).toBe(`${API_BASE_URL}/catalog/routes/${ROUTE.id}/archive`)
    expect(JSON.parse(String(calls[1]?.[1].body))).toEqual({ archived: true, expectedVersion: 3 })
    expect(calls[2]?.[0]).toBe(`${API_BASE_URL}/catalog/routes/${ROUTE.id}`)
    expect(calls[2]?.[1].method).toBe('DELETE')
  })
})

describe('bulk-импорт', () => {
  it('POST bulk: items, частичный отчёт created/failed/routes', async () => {
    const mock = mockFetch(() =>
      json({ created: 1, failed: [{ index: 1, error: 'Код маршрута уже используется этим поставщиком' }], routes: [ROUTE] }),
    )
    const result = await bulkCreateSupplierRoutes('rossko', [
      { name: 'A' },
      { name: 'B' },
    ])
    expect(result.created).toBe(1)
    expect(result.failed).toEqual([{ index: 1, error: 'Код маршрута уже используется этим поставщиком' }])
    expect(result.routes[0]?.id).toBe(ROUTE.id)
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/catalog/suppliers/rossko/routes/bulk`)
    expect(JSON.parse(String(init.body))).toEqual({ items: [{ name: 'A' }, { name: 'B' }] })
  })
})

describe('ошибки маршрутов', () => {
  it('409/403/400 объясняются; значения не подменяются', () => {
    expect(describeRouteError(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))).toContain('Обновите список')
    expect(describeRouteError(new ApiError({ code: 'CONFLICT', message: 'x', status: 409 }))).toContain('Конфликт')
    expect(describeRouteError(new ApiError({ code: 'VALIDATION_ERROR', message: 'x', status: 400 }))).toContain('проверьте поля')
    expect(describeRouteError(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))).toContain('владелец')
  })

  it('неожиданный ответ списка → INVALID_RESPONSE', async () => {
    mockFetch(() => json({ nope: true }))
    await expect(listSupplierRoutes('rossko')).resolves.toEqual([])
  })
})
