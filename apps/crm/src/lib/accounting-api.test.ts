import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, setUnauthorizedHandler } from './api'
import {
  createAccountingPackage,
  describeAccountingError,
  downloadAccountingPackage,
  getAccountingContext,
  getAccountingPackage,
  getAccountingSettings,
  saveAccountingSettings,
} from './accounting-api'

const mockFetch = (responder: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(responder(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const SETTINGS = {
  configuration: 'Бухгалтерия предприятия 3.0',
  targetName: 'ООО AutoParts Demo',
  startDate: '2026-01-01',
  bankSource: 'crm',
  cashSource: 'one_c',
  revision: 2,
  sourceInstanceId: 'autopartsdemo-co1',
  status: 'not_connected',
}
const PACKAGE = {
  id: '11111111-1111-4111-8111-111111111111',
  createdAt: '2026-11-08T10:00:00.000Z',
  from: '2026-11-01',
  to: '2026-11-08',
  eventCount: 7,
  contentHash: 'a'.repeat(64),
  state: 'prepared',
  warnings: ['taxRegisterStatus=not_confirmed'],
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('обмен с 1С: контекст/настройки', () => {
  it('GET context: settings/packages/limitations', async () => {
    const mock = mockFetch(() => json({ settings: SETTINGS, packages: [PACKAGE], limitations: ['1С не подключена'] }))
    const context = await getAccountingContext()
    expect(context.settings).toMatchObject({ configuration: 'Бухгалтерия предприятия 3.0', revision: 2, status: 'not_connected' })
    expect(context.packages[0]).toMatchObject({ eventCount: 7, state: 'prepared' })
    expect(context.limitations).toContain('1С не подключена')
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/accounting/exchange`)
  })

  it('GET/PUT settings: revision и draft в теле', async () => {
    const mock = mockFetch((url, init) => ((init.method ?? 'GET') === 'GET' ? json({ settings: SETTINGS }) : json({ settings: { ...SETTINGS, revision: 3 } })))
    expect(await getAccountingSettings()).toMatchObject({ revision: 2 })
    const saved = await saveAccountingSettings({
      revision: 2,
      draft: { configuration: 'Бухгалтерия предприятия 3.0', targetName: 'ООО AutoParts Demo', startDate: '', bankSource: 'unselected', cashSource: 'unselected' },
    })
    expect(saved.revision).toBe(3)
    const [url, init] = mock.mock.calls[1] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/accounting/exchange/settings`)
    expect(init.method).toBe('PUT')
    expect(JSON.parse(String(init.body))).toEqual({
      revision: 2,
      draft: { configuration: 'Бухгалтерия предприятия 3.0', targetName: 'ООО AutoParts Demo', startDate: '', bankSource: 'unselected', cashSource: 'unselected' },
    })
  })
})

describe('обмен с 1С: пакеты/download', () => {
  it('POST package: requestId/revision/from/to; GET detail', async () => {
    const mock = mockFetch((url) => (url.endsWith('/packages') ? json({ package: PACKAGE }, 201) : json({ package: PACKAGE, snapshot: { format: 'autoparts-demo.invalid' } })))
    const packageDto = await createAccountingPackage({ requestId: '22222222-2222-4222-8222-222222222222', revision: 2, from: '2026-11-01', to: '2026-11-08' })
    expect(packageDto.eventCount).toBe(7)
    const detail = await getAccountingPackage(PACKAGE.id)
    expect(detail.snapshot['format']).toBe('autoparts-demo.invalid')
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/accounting/exchange/packages`)
    expect(JSON.parse(String(init.body))).toEqual({ requestId: '22222222-2222-4222-8222-222222222222', revision: 2, from: '2026-11-01', to: '2026-11-08' })
  })

  it('download: blob + Content-Disposition filename', async () => {
    const mock = mockFetch(() => new Response('{"format":"x"}', { status: 200, headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="autopartsdemo-accounting-${PACKAGE.id}.json"`, etag: `"${PACKAGE.contentHash}"` } }))
    const file = await downloadAccountingPackage(PACKAGE.id)
    expect(file.filename).toBe(`autopartsdemo-accounting-${PACKAGE.id}.json`)
    expect(await file.blob.text()).toBe('{"format":"x"}')
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/accounting/exchange/packages/${PACKAGE.id}/download`)
  })

  it('errors: VERSION_CONFLICT/INTEGRITY/FORBIDDEN/404', () => {
    expect(describeAccountingError(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))).toContain('revision')
    expect(describeAccountingError(new ApiError({ code: 'ACCOUNTING_PACKAGE_INTEGRITY', message: 'x', status: 409 }))).toContain('Контрольная сумма')
    expect(describeAccountingError(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))).toContain('владельцу')
    expect(describeAccountingError(new ApiError({ code: 'NOT_FOUND', message: 'x', status: 404 }))).toContain('не найден')
  })
})
