import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, setUnauthorizedHandler } from './api'
import {
  activatePriceVersion,
  checkSourceMail,
  createPriceSource,
  createPriceVersion,
  deletePriceSource,
  describePriceError,
  isPriceImportEmpty,
  listPriceSources,
  listPriceVersionOffers,
  listPriceVersions,
  previewPriceFile,
  updatePriceSource,
  uploadPriceFile,
} from './price-import-api'

const mockFetch = (responder: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(responder(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const SOURCE = {
  id: '11111111-1111-4111-8111-111111111111',
  supplierId: 'rossko',
  name: 'Прайс ROSSKO',
  kind: 'manual',
  url: null,
  enabled: true,
  mapping: null,
  activeVersionId: null,
  createdAt: '2026-11-08T10:00:00.000Z',
  updatedAt: '2026-11-08T10:00:00.000Z',
}
const VERSION = {
  id: '22222222-2222-4222-8222-222222222222',
  sourceId: SOURCE.id,
  fileId: '33333333-3333-4333-8333-333333333333',
  parserVersion: 'pulse-price-2',
  rowCount: 3,
  errorCount: 1,
  status: 'preview',
  activatedAt: null,
  createdAt: '2026-11-08T10:00:00.000Z',
}
const OFFER = { id: 'o1', brand: 'BOSCH', article: 'A-1', priceKopecks: 123450, currency: 'RUB', deliveryDays: 2, quantity: 5 }

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('источники прайсов', () => {
  it('список/создание/изменение/удаление: пути и тела', async () => {
    const mock = mockFetch((url, init) => {
      const method = init.method ?? 'GET'
      if (url.includes('/supplier-prices/sources?') && method === 'GET') return json({ items: [SOURCE] })
      if (url.endsWith('/supplier-prices/sources') && method === 'POST') return json({ source: SOURCE }, 201)
      if (url.includes('/supplier-prices/sources/') && method === 'PATCH') return json({ source: { ...SOURCE, name: 'Прайс 2' } })
      if (url.includes('/supplier-prices/sources/') && method === 'DELETE') return new Response(null, { status: 204 })
      return json({})
    })
    expect((await listPriceSources('rossko'))[0]).toMatchObject({ name: 'Прайс ROSSKO', kind: 'manual' })
    await createPriceSource({ supplierId: 'rossko', name: 'Прайс ROSSKO', kind: 'manual' })
    await updatePriceSource(SOURCE.id, { name: 'Прайс 2', enabled: false })
    await deletePriceSource(SOURCE.id)

    const calls = mock.mock.calls as [string, RequestInit][]
    expect(calls[0]?.[0]).toBe(`${API_BASE_URL}/supplier-prices/sources?supplierId=rossko`)
    expect(calls[1]?.[0]).toBe(`${API_BASE_URL}/supplier-prices/sources`)
    expect(JSON.parse(String(calls[1]?.[1].body))).toEqual({ supplierId: 'rossko', name: 'Прайс ROSSKO', kind: 'manual' })
    expect(calls[2]?.[0]).toBe(`${API_BASE_URL}/supplier-prices/sources/${SOURCE.id}`)
    expect(calls[2]?.[1].method).toBe('PATCH')
    expect(JSON.parse(String(calls[2]?.[1].body))).toEqual({ name: 'Прайс 2', enabled: false })
    expect(calls[3]?.[1].method).toBe('DELETE')
  })

  it('url-источник передаёт HTTPS URL', async () => {
    const mock = mockFetch(() => json({ source: { ...SOURCE, kind: 'url', url: 'https://x.test/price.csv' } }, 201))
    const source = await createPriceSource({ supplierId: 'rossko', name: 'URL', kind: 'url', url: 'https://x.test/price.csv' })
    expect(source.url).toContain('https://')
    expect(JSON.parse(String((mock.mock.calls[0] as [string, RequestInit])[1].body))).toMatchObject({ kind: 'url', url: 'https://x.test/price.csv' })
  })
})

describe('файлы, preview, версии, офферы', () => {
  it('загрузка base64: POST files', async () => {
    const mock = mockFetch(() => json({ file: { id: 'f1', sourceId: SOURCE.id, filename: 'p.csv', sizeBytes: 10, sha256: 'h', kind: 'manual', status: 'received', errorMessage: null, createdAt: '' } }, 201))
    const file = await uploadPriceFile(SOURCE.id, { fileName: 'p.csv', contentBase64: 'YWJj' })
    expect(file.filename).toBe('p.csv')
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/supplier-prices/sources/${SOURCE.id}/files`)
  })

  it('preview: mapping сериализуется строго (column refs)', async () => {
    const mock = mockFetch(() =>
      json({ preview: { parserVersion: 'pulse-price-2', format: 'csv', encoding: 'utf-8', delimiter: ';', sheet: null, columns: ['Бренд', 'Артикул', 'Цена'], totalDataRows: 2, validCount: 1, errorCount: 1, rows: [OFFER], errors: [{ row: 2, field: 'price', message: 'Некорректная цена' }] } }),
    )
    const preview = await previewPriceFile(SOURCE.id, 'f1', {
      format: 'csv',
      encoding: 'utf-8',
      delimiter: ';',
      headerRow: 1,
      article: { name: 'Артикул' },
      brand: { name: 'Бренд' },
      price: { index: 2 },
    })
    expect(preview).toMatchObject({ validCount: 1, errorCount: 1, rows: [{ article: 'A-1' }] })
    const body = JSON.parse(String((mock.mock.calls[0] as [string, RequestInit])[1].body))
    expect(body.mapping).toEqual({
      format: 'csv',
      encoding: 'utf-8',
      delimiter: ';',
      headerRow: 1,
      article: { name: 'Артикул' },
      brand: { name: 'Бренд' },
      price: { index: 2 },
    })
  })

  it('создание версии, активация, список и офферы', async () => {
    const mock = mockFetch((url, init) => {
      const method = init.method ?? 'GET'
      if (url.endsWith('/activate')) return json({ version: { ...VERSION, status: 'active', activatedAt: '2026-11-08T11:00:00Z' } })
      if (url.includes('/offers?')) return json({ items: [OFFER], total: 21, version: VERSION })
      if (url.endsWith('/versions') && method === 'GET') return json({ items: [VERSION] })
      if (url.endsWith('/versions') && method === 'POST') return json({ version: VERSION }, 201)
      return json({})
    })
    const version = await createPriceVersion(SOURCE.id, {
      fileId: VERSION.fileId,
      mapping: { article: { name: 'Артикул' }, price: { name: 'Цена' }, fixedBrand: 'BOSCH' },
    })
    expect(version.status).toBe('preview')
    const active = await activatePriceVersion(VERSION.id)
    expect(active.status).toBe('active')
    expect(await listPriceVersions(SOURCE.id)).toHaveLength(1)
    const offers = await listPriceVersionOffers(VERSION.id, { limit: 20, offset: 20 })
    expect(offers.total).toBe(21)
    expect(offers.items[0]?.priceKopecks).toBe(123450)

    const calls = mock.mock.calls as [string, RequestInit][]
    expect(calls[0]?.[0]).toBe(`${API_BASE_URL}/supplier-prices/sources/${SOURCE.id}/versions`)
    expect(calls[1]?.[0]).toBe(`${API_BASE_URL}/supplier-prices/versions/${VERSION.id}/activate`)
    expect(calls[1]?.[1].method).toBe('POST')
    expect(calls[2]?.[0]).toBe(`${API_BASE_URL}/supplier-prices/sources/${SOURCE.id}/versions`)
    expect(calls[3]?.[0]).toContain('/offers?limit=20&offset=20')
  })
})

describe('ошибки прайсов', () => {
  it('лимиты/битый файл/пустая версия/нет прав объясняются', () => {
    expect(describePriceError(new ApiError({ code: 'PRICE_FILE_TOO_LARGE', message: 'x', status: 400 }))).toContain('5 МиБ')
    expect(describePriceError(new ApiError({ code: 'PRICE_FILE_INVALID', message: 'x', status: 400 }))).toContain('не удалось разобрать')
    expect(describePriceError(new ApiError({ code: 'PRICE_IMPORT_EMPTY', message: 'x', status: 409 }))).toContain('нет валидных строк')
    expect(describePriceError(new ApiError({ code: 'CONFLICT', message: 'x', status: 409 }))).toContain('уже существует')
    expect(describePriceError(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))).toContain('владелец')
    expect(isPriceImportEmpty(new ApiError({ code: 'PRICE_IMPORT_EMPTY', message: 'x', status: 409 }))).toBe(true)
  })
})

describe('task-118: почтовый канал источника и проверка ящика', () => {
  it('GET нормализует channel/automaticImport/mail/lastMailAt', async () => {
    mockFetch(() => json({
      items: [{
        ...SOURCE,
        channel: 'mail',
        automaticImport: true,
        mailSenders: ['fixture-418@example.test'],
        mailSubjectFilter: '*прайс*',
        mailFilenameFilter: '*.xlsx',
        lastMailAt: '2026-11-15T09:00:00.000Z',
      }],
    }))
    const [source] = await listPriceSources()
    expect(source).toMatchObject({
      channel: 'mail',
      automaticImport: true,
      mailSenders: ['fixture-418@example.test'],
      mailSubjectFilter: '*прайс*',
      mailFilenameFilter: '*.xlsx',
      lastMailAt: '2026-11-15T09:00:00.000Z',
    })
  })

  it('старый API без новых полей: channel/mail остаются undefined', async () => {
    mockFetch(() => json({ items: [SOURCE] }))
    const [source] = await listPriceSources()
    expect(source?.channel).toBeUndefined()
    expect(source?.mail).toBeUndefined()
  })

  it('PATCH отправляет channel/automaticImport/mail ровно как передали', async () => {
    const mock = mockFetch(() => json({ source: { ...SOURCE, channel: 'mail' } }))
    await updatePriceSource(SOURCE.id, {
      channel: 'mail',
      automaticImport: true,
      mailSenders: ['*@rossko.ru'],
      mailSubjectFilter: '*прайс*',
      mailFilenameFilter: '*.xlsx',
    })
    expect(JSON.parse(String((mock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({
      channel: 'mail',
      automaticImport: true,
      mailSenders: ['*@rossko.ru'],
      mailSubjectFilter: '*прайс*',
      mailFilenameFilter: '*.xlsx',
    })
  })

  it('POST mail/check: путь и разбор found/from/subject/filename', async () => {
    const mock = mockFetch(() => json({ found: true, from: 'fixture-418@example.test', subject: 'Прайс', receivedAt: '2026-11-15T09:00:00Z', filename: 'r.xlsx' }))
    const result = await checkSourceMail(SOURCE.id)
    expect(result).toMatchObject({ found: true, from: 'fixture-418@example.test', filename: 'r.xlsx' })
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/supplier-prices/sources/${SOURCE.id}/mail/check`)
    expect((mock.mock.calls[0] as [string, RequestInit])[1].method).toBe('POST')
  })
})
