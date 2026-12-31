import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, setUnauthorizedHandler } from './api'
import {
  activateAvitoGeneration,
  changeAvitoFeedToken,
  copyAvitoProfile,
  createAvitoGeneration,
  createAvitoProfile,
  deleteAvitoProfile,
  describeAvitoError,
  downloadAvitoGenerationXml,
  downloadPrivateAvitoFeed,
  getAvitoCapabilities,
  getAvitoFeedToken,
  listAvitoGenerations,
  listAvitoProfiles,
  setAvitoProfileEnabled,
  updateAvitoProfile,
} from './avito-api'

const mockFetch = (responder: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(responder(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const PROFILE = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Авито ads',
  format: 'ads',
  baseProfileId: null,
  definition: {
    priceProfileId: '22222222-2222-4222-8222-222222222222',
    priceProfileVersion: 1,
    sources: [{ sourceId: 's1', warehouseIds: [] }],
    filters: { retailPriceMinKopecks: null, retailPriceMaxKopecks: null, brandsInclude: [], brandsExclude: [], minimumGuaranteedQuantity: null, maxSourceAgeHours: null },
    dedup: { mode: 'price_stock_delivery' },
    content: { category: '', goodsType: '', adType: '', condition: '', availability: '', titleTemplate: '{brand} {article}', descriptionTemplate: 'x', managerName: '', contactPhone: '', address: '', ownStockConfirmed: false, photoSource: 'price', requirePhotos: false },
    maxDropPercent: 20,
  },
  version: 3,
  activeGenerationId: null,
  enabled: false,
  sourceIds: ['s1'],
  createdAt: '2026-11-08T10:00:00.000Z',
  updatedAt: '2026-11-08T10:00:00.000Z',
}
const REPORT = {
  read: 10, eligible: 8, excluded: 2, invalid: 0, duplicates: 1, generated: 7,
  reasons: { brand_excluded: 2 }, issues: [{ rowId: 'r1', code: 'price_invalid', message: 'bad' }],
  preview: [{ adId: 'a1', productKey: 'p1', price: '1234.00', title: 'BOSCH A-1', condition: 'new', availability: 'in_stock' }],
  diff: { added: 1, removed: 0, priceChanged: 2, previousCount: 6, dropPercent: 0 },
  guards: [{ code: 'address_missing', message: 'Не задан адрес' }],
  withPhotos: 5,
  photoMissing: 1,
  photoAmbiguous: 2,
  photoServerError: 0,
}
const GENERATION = {
  id: '33333333-3333-4333-8333-333333333333', profileId: PROFILE.id, profileVersion: 3, format: 'ads',
  requestId: 'req-1', status: 'candidate', xmlSha256: 'a'.repeat(64), xmlSizeBytes: 2048,
  guards: [{ code: 'address_missing', message: 'Не задан адрес' }], report: REPORT, preview: REPORT.preview,
  failureMessage: null, createdAt: '2026-11-08T10:00:00.000Z', completedAt: '2026-11-08T10:00:01.000Z', activatedAt: null,
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('Avito capabilities/profiles', () => {
  it('capabilities: контракт не подтверждён, планировщик недоступен, maxRows из ответа', async () => {
    mockFetch(() => json({ storage: { ready: true, reason: null }, scheduler: { ready: false, reason: '10G2 не реализован' }, publicFeed: { ready: false, reason: 'нет key' }, contract: { verified: false, reason: 'черновик' }, maxRows: 20_000 }))
    const capabilities = await getAvitoCapabilities()
    expect(capabilities).toMatchObject({ scheduler: { ready: false }, contract: { verified: false }, maxRows: 20_000, publicFeed: { ready: false } })
  })

  it('profiles: list/create/update/enable/copy/delete paths & bodies', async () => {
    const mock = mockFetch((url, init) => {
      const method = init.method ?? 'GET'
      if (url.endsWith('/avito-exports/profiles') && method === 'GET') return json({ items: [PROFILE] })
      if (url.endsWith('/avito-exports/profiles') && method === 'POST') return json(PROFILE, 201)
      if (url.endsWith('/enable')) return json({ ...PROFILE, enabled: true })
      if (url.endsWith('/copy')) return json({ ...PROFILE, id: 'copy-1' }, 201)
      if (method === 'PATCH') return json({ ...PROFILE, version: 4 })
      if (method === 'DELETE') return new Response(null, { status: 204 })
      return json({})
    })
    expect(await listAvitoProfiles()).toHaveLength(1)
    await createAvitoProfile({ requestId: 'req-12345678', draft: { name: 'Авито ads', format: 'ads', definition: PROFILE.definition as never } })
    await updateAvitoProfile(PROFILE.id, { version: 3, draft: { name: 'Новое имя' } })
    await setAvitoProfileEnabled(PROFILE.id, { version: 3, enabled: true })
    await copyAvitoProfile(PROFILE.id, { requestId: 'req-copy-1', name: 'Копия' })
    await deleteAvitoProfile(PROFILE.id)
    const calls = mock.mock.calls as [string, RequestInit][]
    expect(calls[0]?.[0]).toBe(`${API_BASE_URL}/avito-exports/profiles`)
    expect(JSON.parse(String(calls[1]?.[1].body))).toMatchObject({ requestId: 'req-12345678', draft: { name: 'Авито ads' } })
    expect(JSON.parse(String(calls[2]?.[1].body))).toEqual({ version: 3, draft: { name: 'Новое имя' } })
    expect(calls[3]?.[0]).toBe(`${API_BASE_URL}/avito-exports/profiles/${PROFILE.id}/enable`)
    expect(calls[4]?.[0]).toBe(`${API_BASE_URL}/avito-exports/profiles/${PROFILE.id}/copy`)
    // D-UI2: copy body строго {requestId, name}; никакого profileId/лишних полей.
    const copyBody = JSON.parse(String(calls[4]?.[1].body)) as Record<string, unknown>
    expect(copyBody).toEqual({ requestId: 'req-copy-1', name: 'Копия' })
    expect(Object.keys(copyBody).sort()).toEqual(['name', 'requestId'])
    expect(calls[5]?.[1].method).toBe('DELETE')
  })
})

describe('Avito generations/feed', () => {
  it('generate/list/activate + report/guards нормализованы', async () => {
    const mock = mockFetch((url, init) => {
      const method = init.method ?? 'GET'
      if (url.endsWith('/generations') && method === 'POST') return json(GENERATION, 201)
      if (url.endsWith('/generations') && method === 'GET') return json({ items: [GENERATION] })
      if (url.endsWith('/activate')) return json({ ...PROFILE, activeGenerationId: GENERATION.id })
      return json({})
    })
    const generation = await createAvitoGeneration(PROFILE.id, { version: 3, requestId: 'req-12345678' })
    expect(generation.report).toMatchObject({ generated: 7, diff: { priceChanged: 2 } })
    expect(generation.guards[0]?.code).toBe('address_missing')
    // 10I2: фото-счётчики нормализуются; отчёт может содержать их в корне/photoCounters.
    expect(generation.report?.photoCounters).toEqual({ withPhotos: 5, photoMissing: 1, photoAmbiguous: 2, photoServerError: 0 })
    expect(await listAvitoGenerations(PROFILE.id)).toHaveLength(1)
    const profile = await activateAvitoGeneration(PROFILE.id, GENERATION.id)
    expect(profile.activeGenerationId).toBe(GENERATION.id)
    const [generationUrl, generationInit] = mock.mock.calls[0] as [string, RequestInit]
    expect(generationUrl).toBe(`${API_BASE_URL}/avito-exports/profiles/${PROFILE.id}/generations`)
    // D-UI1: generations body строго {version, requestId}; никакого profileId.
    const generationBody = JSON.parse(String(generationInit.body)) as Record<string, unknown>
    expect(generationBody).toEqual({ version: 3, requestId: 'req-12345678' })
    expect(Object.keys(generationBody).sort()).toEqual(['requestId', 'version'])
    expect(generationBody['profileId']).toBeUndefined()
  })

  it('XML downloaded через attachment', async () => {
    mockFetch(() => new Response('<Ads/>', { status: 200, headers: { 'content-type': 'application/xml', 'content-disposition': 'attachment; filename="avito.xml"', etag: '"h"' } }))
    const file = await downloadAvitoGenerationXml(PROFILE.id, GENERATION.id)
    expect(file.filename).toBe('avito.xml')
    expect(await file.blob.text()).toBe('<Ads/>')
  })

  it('feed-token: GET без URL; POST create возвращает URL один раз; rotate/disable', async () => {
    const mock = mockFetch((url, init) => {
      if ((init.method ?? 'GET') === 'GET') return json({ enabled: true, tokenVersion: 2 })
      const body = JSON.parse(String(init.body)) as { action: string }
      if (body.action === 'disable') return json({ version: 3, action: 'disable', feedTokenVersion: 2, enabled: false })
      return json({ version: 3, action: body.action, feedTokenVersion: 3, enabled: true, url: `https://public.example/feed/${'a'.repeat(64)}/feed.xml` })
    })
    expect(await getAvitoFeedToken(PROFILE.id)).toEqual({ enabled: true, tokenVersion: 2 })
    const created = await changeAvitoFeedToken(PROFILE.id, { version: 3, action: 'create' })
    expect(created.url).toContain('https://public.example/feed/')
    const disabled = await changeAvitoFeedToken(PROFILE.id, { version: 3, action: 'disable' })
    expect(disabled).toMatchObject({ action: 'disable', enabled: false })
  })

  it('task-118: GET постоянной ссылки отдаёт url/permanent; старый API без полей не выдумывает', async () => {
    mockFetch(() => json({ enabled: true, tokenVersion: 3, permanent: true, url: `https://public.example/feed/${'c'.repeat(64)}/feed.xml` }))
    const permanent = await getAvitoFeedToken(PROFILE.id)
    expect(permanent).toMatchObject({ enabled: true, permanent: true })
    expect(permanent.url).toContain('https://public.example/feed/')

    mockFetch(() => json({ enabled: true, tokenVersion: 2 }))
    const legacy = await getAvitoFeedToken(PROFILE.id)
    expect(legacy.url).toBeUndefined()
    expect(legacy.permanent).toBeUndefined()
  })

  it('private feed: Bearer-заголовок и credentials omit', async () => {
    const mock = mockFetch(() => new Response('<Ads/>', { status: 200, headers: { 'content-type': 'application/xml' } }))
    await downloadPrivateAvitoFeed(PROFILE.id, 'b'.repeat(64))
    const [, init] = mock.mock.calls[0] as [string, RequestInit]
    expect((init.headers as Headers).get('authorization')).toBe(`Bearer ${'b'.repeat(64)}`)
    expect(init.credentials).toBe('omit')
  })
})

describe('Avito errors', () => {
  it('распознаёт own error codes и 403', () => {
    const warehouse = describeAvitoError(new ApiError({ code: 'WAREHOUSE_FILTER_UNSUPPORTED', message: 'x', status: 400 }))
    const photo = describeAvitoError(new ApiError({ code: 'PHOTO_SOURCE_UNSUPPORTED', message: 'x', status: 400 }))
    const blocked = describeAvitoError(new ApiError({ code: 'ACTIVATION_BLOCKED', message: 'x', status: 409 }))
    const forbidden = describeAvitoError(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))
    expect(warehouse).toContain('по складам не поддерживается')
    expect(warehouse).not.toMatch(/warehouseIds|10F1|10G1/u)
    expect(photo).toContain('Фото из библиотеки')
    expect(photo).not.toMatch(/10I|10G|photoSource/u)
    expect(blocked).toContain('Активация запрещена')
    expect(blocked).not.toContain('guards')
    expect(describeAvitoError(new ApiError({ code: 'GENERATION_STALE', message: 'x', status: 409 }))).toContain('устарела')
    expect(forbidden).toContain('владельца')
    expect(forbidden).not.toContain('settings:manage')
    const inUse = describeAvitoError(new ApiError({ code: 'PROFILE_IN_USE', message: 'x', status: 409 }))
    expect(inUse).toContain('базовый для профиля остатков')
    expect(inUse).not.toMatch(/stock|base/u)
  })
})
