import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, ApiUnavailableError, setUnauthorizedHandler } from './api'
import {
  createQuote,
  createRequestId,
  getQuote,
  getQuoteAnalogs,
  listPriceProfiles,
  listQuoteHistory,
  listSuppliers,
  normalizeAnalogs,
  normalizeOffer,
  normalizeQuoteSearch,
} from './catalog-api'

type FetchMock = ReturnType<typeof vi.fn>

function mockFetch(responder: (url: string, init: RequestInit) => Response | Promise<Response>): FetchMock {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(responder(String(input), init ?? {})),
  )
  vi.stubGlobal('fetch', mock)
  return mock
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function clearCookies(): void {
  for (const chunk of document.cookie.split(';')) {
    const name = chunk.split('=')[0]?.trim()
    if (name) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`
    }
  }
}

const QUOTE_FIXTURE = {
  id: 'quote-1',
  article: '04465-33450',
  brand: 'BOSCH',
  exactOnly: false,
  status: 'partial',
  createdAt: '2026-11-06T00:00:00.000Z',
  completedAt: null,
  profile: { id: 'p1', name: 'Базовая', markupBp: 2500, fixedKopecks: 0, rounding: 'up_1' },
  sources: [
    {
      supplierId: 'rossko',
      title: 'ROSSKO',
      status: 'ready',
      offerCount: 1,
      durationMs: 120,
    },
    {
      supplierId: 'tiss',
      title: 'TISS',
      status: 'blocked_external',
      errorCode: 'not_configured',
      errorMessage: 'Серверный ключ TISS не настроен.',
      offerCount: 0,
      durationMs: 0,
    },
  ],
  offers: [
    {
      id: 'offer-1',
      supplierId: 'rossko',
      supplierTitle: 'ROSSKO',
      brand: 'BOSCH',
      article: '04465-33450',
      name: 'Колодки тормозные передние',
      quantity: 4,
      deliveryDays: 2,
      isOriginal: false,
      crossSource: 'fapi',
      retailPriceKopecks: 123456,
      purchasePriceKopecks: 90000,
      marginKopecks: 33456,
      marginPercentBp: 3717,
    },
  ],
  totalOffers: 1,
  appliedFilters: null,
  fapi: { status: 'ready', analogCount: 12, matchedCount: 1 },
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  clearCookies()
})

describe('createRequestId', () => {
  it('возвращает UUID v4 — контракт идемпотентности POST /quotes', () => {
    const first = createRequestId()
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    expect(createRequestId()).not.toBe(first)
  })
})

describe('createQuote: POST /catalog/quotes', () => {
  it('отправляет артикул/бренд/exactOnly/requestId и CSRF-заголовок', async () => {
    document.cookie = 'csrf_token=csrf-test; path=/'
    const fetchMock = mockFetch(() => jsonResponse(QUOTE_FIXTURE, 201))

    const dto = await createQuote({
      article: '04465-33450',
      brand: 'BOSCH',
      exactOnly: true,
      requestId: '6f1c2b7e-3a4d-4c5e-8f90-123456789abc',
    })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/catalog/quotes`)
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    const headers = init.headers as Headers
    expect(headers.get('x-csrf-token')).toBe('csrf-test')
    expect(init.body).toBe(
      JSON.stringify({ article: '04465-33450', brand: 'BOSCH', exactOnly: true, requestId: '6f1c2b7e-3a4d-4c5e-8f90-123456789abc' }),
    )

    // Нормализация ответа: офферы, статусы источников, профиль.
    expect(dto.id).toBe('quote-1')
    expect(dto.status).toBe('partial')
    expect(dto.sources).toHaveLength(2)
    expect(dto.sources[1]).toMatchObject({ status: 'blocked_external', errorCode: 'not_configured' })
    expect(dto.offers[0]).toMatchObject({
      retailPriceKopecks: 123456,
      purchasePriceKopecks: 90000,
      marginKopecks: 33456,
    })
    expect(dto.profile?.name).toBe('Базовая')
    expect(dto.fapi).toEqual({ status: 'ready', analogCount: 12, matchedCount: 1 })
    expect(dto.offers[0]?.crossSource).toBe('fapi')
  })

  it('не передаёт пустые необязательные поля', async () => {
    const fetchMock = mockFetch(() => jsonResponse(QUOTE_FIXTURE, 201))
    await createQuote({ article: '12345' })
    const init = (fetchMock.mock.calls[0] as [string, RequestInit])[1]
    expect(init.body).toBe(JSON.stringify({ article: '12345' }))
  })
})

describe('getQuote: GET /catalog/quotes/:id с фильтрами', () => {
  it('передаёт query-строку фильтров и не шлёт CSRF на GET', async () => {
    document.cookie = 'csrf_token=present; path=/'
    const fetchMock = mockFetch(() => jsonResponse(QUOTE_FIXTURE))

    await getQuote('quote-1', 'brand=BOSCH&brand=MANN-FILTER&sort=price_asc')

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/catalog/quotes/quote-1?brand=BOSCH&brand=MANN-FILTER&sort=price_asc`)
    const headers = init.headers as Headers
    expect(headers.get('x-csrf-token')).toBeNull()
    expect(init.method).toBe('GET')
  })

  it('экранирует id и работает без query', async () => {
    const fetchMock = mockFetch(() => jsonResponse(QUOTE_FIXTURE))
    await getQuote('q/weird id')
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe(
      `${API_BASE_URL}/catalog/quotes/q%2Fweird%20id`,
    )
  })

  it('без права/при ошибке пробрасывает код API (403 FORBIDDEN)', async () => {
    mockFetch(() => jsonResponse({ error: { code: 'FORBIDDEN', message: 'Нет права catalog:read' } }, 403))
    await expect(getQuote('quote-1')).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
  })

  it('некорректный успешный ответ — INVALID_RESPONSE, а не пустой экран', async () => {
    mockFetch(() => jsonResponse({ something: 'else' }))
    await expect(getQuote('quote-1')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('сетевой сбой — ApiUnavailableError', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    await expect(getQuote('quote-1')).rejects.toBeInstanceOf(ApiUnavailableError)
  })
})

describe('нормализация SearchDto', () => {
  it('не выдумывает цены: оффер без розничной цены отбрасывается', () => {
    const dto = normalizeQuoteSearch({
      ...QUOTE_FIXTURE,
      offers: [
        { id: 'bad', supplierId: 'rossko', brand: 'BOSCH', article: '1', name: 'Без цены' },
        QUOTE_FIXTURE.offers[0],
      ],
    })
    expect(dto.offers).toHaveLength(1)
    expect(dto.offers[0]?.id).toBe('offer-1')
  })

  it('закупка/маржа отсутствуют, если сервер их не прислал (маскировка)', () => {
    const { purchasePriceKopecks: _p, marginKopecks: _m, marginPercentBp: _mp, ...masked } = QUOTE_FIXTURE.offers[0]!
    const dto = normalizeQuoteSearch({ ...QUOTE_FIXTURE, offers: [masked] })
    const offer = dto.offers[0]
    expect(offer).toBeDefined()
    expect(offer && 'purchasePriceKopecks' in offer).toBe(false)
    expect(offer && 'marginKopecks' in offer).toBe(false)
    expect(offer?.retailPriceKopecks).toBe(123456)
  })
})

describe('история и поставщики', () => {
  it('история: limit clamp 1..50 и нормализация SearchSummary', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({
        items: [
          {
            id: 'quote-1',
            article: '04465-33450',
            brand: 'BOSCH',
            exactOnly: true,
            status: 'completed',
            createdAt: '2026-11-06T00:00:00.000Z',
            completedAt: '2026-11-06T00:00:05.000Z',
            profile: null,
            totalOffers: 3,
            sourcesReady: 7,
            sourcesBlocked: 0,
            sourcesError: 0,
          },
          { id: 'broken' },
        ],
      }),
    )

    const items = await listQuoteHistory(100)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: 'quote-1', status: 'completed', totalOffers: 3, sourcesReady: 7 })
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe(
      `${API_BASE_URL}/catalog/quotes?limit=50`,
    )

    await listQuoteHistory(0)
    expect((fetchMock.mock.calls[1] as [string, RequestInit])[0]).toContain('limit=1')
  })

  it('поставщики: fallback-название и статус disabled', async () => {
    mockFetch(() =>
      jsonResponse({
        items: [
          { id: 'rossko', status: 'ready', enabled: true },
          { supplierId: 'tiss', title: 'TISS', status: 'blocked_external', enabled: true },
          { id: 'megaros', title: 'Мегарос', status: 'weird', enabled: false },
        ],
      }),
    )

    const suppliers = await listSuppliers()
    expect(suppliers).toHaveLength(3)
    expect(suppliers[0]).toMatchObject({ id: 'rossko', title: 'ROSSKO', status: 'ready' })
    expect(suppliers[1]?.title).toBe('TISS')
    expect(suppliers[2]).toMatchObject({ status: 'disabled', enabled: false })
  })

  it('профили цен: чтение и флаги', async () => {
    mockFetch(() =>
      jsonResponse({
        items: [
          { id: 'p1', name: 'Базовая', markupBp: 2500, fixedKopecks: 0, rounding: 'up_1', isDefault: true, active: true },
        ],
      }),
    )
    const profiles = await listPriceProfiles()
    expect(profiles).toHaveLength(1)
    expect(profiles[0]).toMatchObject({ name: 'Базовая', isDefault: true, markupBp: 2500 })
  })
})

describe('аналоги FAPI', () => {
  it('ready: каталог аналогов без цен', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({
        status: 'ready',
        article: '04465-33450',
        items: [
          {
            brand: 'AISIN',
            article: 'BOSCH-04465',
            articleOriginal: '04465-33450',
            articleNormalized: '0446533450',
            name: 'Колодки',
            isOriginal: false,
          },
          { brand: 'BROKEN' },
        ],
      }),
    )

    const result = await getQuoteAnalogs('quote-1')
    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.items).toHaveLength(1)
      expect(result.items[0]).toMatchObject({ brand: 'AISIN', article: 'BOSCH-04465' })
      expect('retailPriceKopecks' in result.items[0]!).toBe(false)
    }
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/catalog/quotes/quote-1/analogs`)
    expect(init.method).toBe('POST')
    // Сервер принимает POST только с application/json: клиент шлёт пустое JSON-тело.
    expect(init.body).toBe('{}')
    expect((init.headers as Headers).get('content-type')).toBe('application/json')
  })

  it('blocked_external: причина и missing-переменные', async () => {
    mockFetch(() =>
      jsonResponse({
        status: 'blocked_external',
        article: '04465-33450',
        reason: 'FAPI-ключ не настроен',
        missing: ['FAPI_API_KEY', 'FAPI_LOGIN'],
      }),
    )
    const result = await getQuoteAnalogs('quote-1')
    expect(result).toMatchObject({
      status: 'blocked_external',
      reason: 'FAPI-ключ не настроен',
      missing: ['FAPI_API_KEY', 'FAPI_LOGIN'],
    })
  })

  it('error: код и сообщение из контракта', async () => {
    mockFetch(() =>
      jsonResponse({
        status: 'error',
        article: '1',
        error: { code: 'timeout', message: 'Сервис не ответил', retryable: true },
      }),
    )
    const result = await getQuoteAnalogs('quote-1')
    expect(result).toMatchObject({
      status: 'error',
      error: { code: 'timeout', message: 'Сервис не ответил', retryable: true },
    })
  })

  it('неизвестный статус — честная ошибка формата', async () => {
    mockFetch(() => jsonResponse({ status: 'maybe' }))
    await expect(getQuoteAnalogs('quote-1')).rejects.toBeInstanceOf(ApiError)
  })
})

describe('task-120: рейтинг аналогов FAPI', () => {
  it('нормализует три уровня и счётчики, отсутствующий/битый рейтинг не выдумывает', () => {
    const result = normalizeAnalogs({
      status: 'ready',
      article: 'A-1',
      items: [
        { brand: 'B1', article: 'A1', name: 'one', isOriginal: false, rating: { positive: 3, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' } },
        { brand: 'B2', article: 'A2', name: 'two', isOriginal: false, rating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' } },
        { brand: 'B3', article: 'A3', name: 'three', isOriginal: false, rating: { positive: 1, negative: 1, manufacturerConfirmed: false, level: 'consultation' } },
        { brand: 'B4', article: 'A4', name: 'none', isOriginal: false },
        { brand: 'B5', article: 'A5', name: 'broken', isOriginal: false, rating: { positive: 'x', negative: 0, manufacturerConfirmed: false, level: 'suitable' } },
      ],
    })
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.items[0]?.rating).toMatchObject({ positive: 3, level: 'manufacturer', manufacturerConfirmed: true })
    expect(result.items[1]?.rating?.level).toBe('suitable')
    expect(result.items[2]?.rating?.negative).toBe(1)
    expect(result.items[3]?.rating).toBeUndefined()
    expect(result.items[4]?.rating).toBeUndefined()
  })
})

describe('task-123: presentation маршрута в оффере', () => {
  const base = { id: 'o1', supplierId: 'rossko', supplierTitle: 'ROSSKO', brand: 'BOSCH', article: 'A-1', name: 'Деталь', quantity: 1, deliveryDays: 0, isOriginal: true, crossSource: null, retailPriceKopecks: 1000 }
  const presentation = {
    routeId: 'route-1', routeCode: 'DEMO_CITY', displayName: 'Склад Примероград', color: '#2E7D32',
    delivery: { mode: 'supplier', minHours: 2, maxHours: 4, minDays: 0, maxDays: 1, text: null },
  }

  it('читает presentation и нормализует hex-цвет в нижний регистр', () => {
    const offer = normalizeOffer({ ...base, presentation }, 0)
    expect(offer?.presentation).toMatchObject({ routeId: 'route-1', displayName: 'Склад Примероград', color: '#2e7d32' })
    expect(offer?.presentation?.delivery?.maxDays).toBe(1)
  })

  it('невалидный/пустой цвет → null; битый presentation → без поля', () => {
    expect(normalizeOffer({ ...base, presentation: { ...presentation, color: 'red' } }, 0)?.presentation?.color).toBeNull()
    expect(normalizeOffer({ ...base, presentation: { ...presentation, color: null } }, 0)?.presentation?.color).toBeNull()
    expect(normalizeOffer({ ...base, presentation: null }, 0)?.presentation).toBeUndefined()
    expect(normalizeOffer({ ...base, presentation: { routeId: 'r' } }, 0)?.presentation).toBeUndefined()
  })
})

describe('task-124: crossRating в OfferDto', () => {
  const base = { id: 'o1', supplierId: 'rossko', supplierTitle: 'ROSSKO', brand: 'BOSCH', article: 'A-1', name: 'Деталь', quantity: 1, deliveryDays: 0, isOriginal: false, crossSource: 'fapi', retailPriceKopecks: 1000 }
  it('читает валидный рейтинг и сохраняет null', () => {
    const offer = normalizeOffer({ ...base, crossRating: { positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' } }, 0)
    expect(offer?.crossRating).toEqual({ positive: 2, negative: 0, manufacturerConfirmed: false, level: 'suitable' })
    expect(normalizeOffer({ ...base, crossRating: null }, 0)?.crossRating).toBeNull()
  })
  it('отсутствующий/битый рейтинг не выдумывает числа', () => {
    expect(normalizeOffer({ ...base }, 0)?.crossRating).toBeUndefined()
    expect(normalizeOffer({ ...base, crossRating: { positive: -1, negative: 0, manufacturerConfirmed: false, level: 'suitable' } }, 0)?.crossRating).toBeNull()
    expect(normalizeOffer({ ...base, crossRating: { positive: 1, negative: 0, manufacturerConfirmed: false, level: 'unknown' } }, 0)?.crossRating).toBeNull()
  })
})

describe('неподтверждённые сроки', () => {
  it.each([undefined, null, -1, ''])('не превращает %p в сегодня', days => {
    expect(normalizeOffer({ supplierId: 'fixture', brand: 'Fixture', article: 'X', name: 'X', retailPriceKopecks: 10, quantity: 1, deliveryDays: days }, 0)?.deliveryDays).toBeNull()
  })
})
