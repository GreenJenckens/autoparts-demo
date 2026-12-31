import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  SITE_API_BASE,
  SiteApiError,
  confirmPasswordReset,
  getCatalogBrands,
  getAiSelectionStatus,
  loginCustomer,
  me,
  normalizeAiAnalogGroups,
  registerCustomer,
  runAiSelection,
  searchCatalog,
} from './site-api'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const mockFetch = (handler: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}

beforeEach(() => {
  document.cookie = 'site_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('site-api: CSRF и контракт', () => {
  it('GET csrf, затем POST с credentials include и x-site-csrf-token из site_csrf', async () => {
    const mock = mockFetch((url, init) => {
      if (url.endsWith('/auth/csrf')) {
        document.cookie = 'site_csrf=token-123; path=/'
        return new Response(null, { status: 204 })
      }
      if (url.endsWith('/auth/register')) return json({ status: 'verification_sent', emailDelivery: { status: 'sent' } }, 201)
      return json({}, 404)
    })
    const result = await registerCustomer({ email: ' fixture-570@example.test ', password: 'longpassword1', firstName: 'Иван', lastName: 'Петров', phone: '+7 000 000 0032' })
    expect(result.emailDelivery).toEqual({ status: 'sent' })
    const calls = mock.mock.calls as [string, RequestInit][]
    expect(calls[0]?.[0]).toBe(`${SITE_API_BASE}/auth/csrf`)
    expect(calls[1]?.[0]).toBe(`${SITE_API_BASE}/auth/register`)
    expect(calls[1]?.[1].credentials).toBe('include')
    expect(new Headers(calls[1]?.[1].headers).get('x-site-csrf-token')).toBe('token-123')
    expect(JSON.parse(String(calls[1]?.[1].body))).toMatchObject({ email: 'fixture-570@example.test', consent: true, firstName: 'Иван' })
  })

  it('без site_csrf POST не отправляется', async () => {
    mockFetch(() => new Response(null, { status: 204 }))
    await expect(registerCustomer({ email: 'fixture-2@example.test', password: 'longpassword1', firstName: 'A', lastName: 'B', phone: '+70000000032' }))
      .rejects.toMatchObject({ code: 'CSRF_UNAVAILABLE' })
  })

  it('me 401 → null; login error → SiteApiError с кодом/сообщением; reset confirm 204', async () => {
    mockFetch((url) => {
      if (url.endsWith('/auth/csrf')) {
        document.cookie = 'site_csrf=token-xyz; path=/'
        return new Response(null, { status: 204 })
      }
      if (url.endsWith('/auth/password-reset/confirm')) return new Response(null, { status: 204 })
      return json({ error: { code: 'INVALID_CREDENTIALS', message: 'Неверный email или пароль' } }, 401)
    })
    expect(await me()).toBeNull()
    await expect(loginCustomer('fixture-2@example.test', 'password12345')).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' })
    expect(await confirmPasswordReset('tok', 'password12345')).toBeUndefined()
  })
})

describe('site-api: публичный поиск каталога и подсказки брендов', () => {
  it('searchCatalog: GET /catalog/search с article/brand, credentials include и нормализация предложений', async () => {
    const mock = mockFetch(() =>
      json({
        availability: 'in_stock',
        offers: [
          {
            brand: 'TOYOTA',
            article: '4851080494',
            name: 'Амортизатор подвески',
            retailPriceKopecks: 2499000,
            quantity: 1,
            deliveryDays: 0,
            isOriginal: true,
          },
          {
            brand: 'KYB',
            article: '340085',
            retailPriceKopecks: 1178400,
            quantity: 2,
            deliveryDays: 0,
            isOriginal: false,
          },
          // битые предложения отбрасываются
          { brand: 'BAD', article: '1', retailPriceKopecks: -1, quantity: 1, deliveryDays: 0 },
          { brand: '', article: '2', retailPriceKopecks: 100, quantity: 1, deliveryDays: 0 },
          'nope',
        ],
        photo: null,
        yandexUrl: null,
        fetchedAt: '2026-12-18T08:05:00.000Z',
      }),
    )

    const result = await searchCatalog(' 4851080494 ', ' TOYOTA ')

    expect(result.offers).toEqual([
      {
        brand: 'TOYOTA',
        article: '4851080494',
        name: 'Амортизатор подвески',
        retailPriceKopecks: 2499000,
        quantity: 1,
        deliveryDays: 0,
        isOriginal: true,
      },
      {
        brand: 'KYB',
        article: '340085',
        name: 'KYB 340085',
        retailPriceKopecks: 1178400,
        quantity: 2,
        deliveryDays: 0,
        isOriginal: false,
      },
    ])
    expect(result.availability).toBe('in_stock')
    expect(result.fetchedAt).toBe('2026-12-18T08:05:00.000Z')

    const calls = mock.mock.calls as [string, RequestInit][]
    expect(calls).toHaveLength(1)
    expect(calls[0]?.[0]).toBe(`${SITE_API_BASE}/catalog/search?article=4851080494&brand=TOYOTA`)
    expect(calls[0]?.[1].method).toBe('GET')
    expect(calls[0]?.[1].credentials).toBe('include')
    expect(calls[0]?.[1].signal).toBeUndefined()
    expect(new Headers(calls[0]?.[1].headers).get('accept')).toBe('application/json')
  })

  it('searchCatalog без бренда не добавляет пустой brand, передаёт AbortSignal и ошибки сервера', async () => {
    const controller = new AbortController()
    const mock = mockFetch(() => json({ availability: 'unknown', offers: [], photo: null, yandexUrl: null }))
    const empty = await searchCatalog('  abc  ', undefined, { signal: controller.signal })
    expect(empty.offers).toEqual([])
    const calls = mock.mock.calls as [string, RequestInit][]
    expect(calls[0]?.[0]).toBe(`${SITE_API_BASE}/catalog/search?article=abc`)
    expect(calls[0]?.[1].signal).toBe(controller.signal)

    mockFetch(() => json({ error: { code: 'RATE_LIMITED', message: 'Слишком много запросов' } }, 429))
    await expect(searchCatalog('abc')).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 })
  })

  it('getCatalogBrands: публичный GET /catalog/brands?article=..., нормализация items и отбрасывание мусора', async () => {
    const mock = mockFetch(() =>
      json({
        items: [
          { brand: 'TOYOTA', count: 4, minRetailPriceKopecks: 1984000 },
          { brand: 'KYB', count: 2.9, minRetailPriceKopecks: 1178400.7 },
          { brand: '', count: 1, minRetailPriceKopecks: 100 },
          { brand: 'BAD', count: -1, minRetailPriceKopecks: 100 },
          { brand: 'BAD2', count: 1, minRetailPriceKopecks: -100 },
          { brand: 'BAD3', count: '1', minRetailPriceKopecks: 100 },
          { brand: 'BAD4', count: 1, minRetailPriceKopecks: null },
          null,
          'nope',
        ],
      }),
    )

    const items = await getCatalogBrands(' 4851080494 ')
    expect(items).toEqual([
      { brand: 'TOYOTA', count: 4, minRetailPriceKopecks: 1984000 },
      { brand: 'KYB', count: 2, minRetailPriceKopecks: 1178400 },
    ])

    const calls = mock.mock.calls as [string, RequestInit][]
    expect(calls).toHaveLength(1)
    expect(calls[0]?.[0]).toBe(`${SITE_API_BASE}/catalog/brands?article=4851080494`)
    expect(calls[0]?.[1].method).toBe('GET')
    expect(calls[0]?.[1].credentials).toBe('include')
    expect(calls[0]?.[1].signal).toBeUndefined()
    expect(new Headers(calls[0]?.[1].headers).get('accept')).toBe('application/json')
  })

  it('getCatalogBrands: пустой артикул — без запроса; ответ без items → INVALID_RESPONSE; ошибки пробрасываются', async () => {
    const mock = mockFetch(() => json({ items: [] }))
    expect(await getCatalogBrands('   ')).toEqual([])
    expect(mock).not.toHaveBeenCalled()

    mockFetch(() => json({}))
    await expect(getCatalogBrands('4851080494')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })

    mockFetch(() => json({ error: { code: 'CATALOG_UNAVAILABLE', message: 'Каталог недоступен' } }, 503))
    await expect(getCatalogBrands('4851080494')).rejects.toMatchObject({
      code: 'CATALOG_UNAVAILABLE',
      status: 503,
      message: 'Каталог недоступен',
    })

    const controller = new AbortController()
    const withSignal = mockFetch(() => json({ items: [{ brand: 'TOYOTA', count: 1, minRetailPriceKopecks: 100 }] }))
    expect(await getCatalogBrands('4851080494', { signal: controller.signal })).toHaveLength(1)
    expect((withSignal.mock.calls as [string, RequestInit][])[0]?.[1].signal).toBe(controller.signal)
  })
})

const AI_OFFER = {
  brand: 'TOYOTA',
  article: '04152-YZZA1',
  name: 'Фильтр масляный',
  retailPriceKopecks: 129000,
  quantity: 3,
  deliveryDays: 1,
  isOriginal: true,
}

const AI_RESULT = {
  requestId: 'req-1',
  model: 'deepseek-flash-4.1',
  modelLabel: 'DeepSeek Flash 4.1',
  inputType: 'vin',
  vehicle: {
    vinMasked: '000DEMAE*********',
    make: 'Toyota',
    model: 'Corolla',
    year: 2012,
    engine: '1.8',
    bodyType: 'Седан',
    confidence: 'high',
    notes: ['VIN распознан полностью'],
  },
  query: 'масляный фильтр',
  items: [
    {
      id: 'item-1',
      brand: 'TOYOTA',
      article: '04152-YZZA1',
      name: 'Фильтр масляный',
      kind: 'oem',
      reason: 'Подходит для планового ТО',
      confidence: 'high',
      availability: 'in_stock',
      offers: [AI_OFFER, { ...AI_OFFER, brand: 'MANN', article: 'W 610/9', isOriginal: false, retailPriceKopecks: 89000 }],
      bestOffer: AI_OFFER,
      photo: { sha256: 'abc123', mime: 'image/jpeg' },
      yandexUrl: 'https://yandex.ru/search/?text=04152-YZZA1',
    },
  ],
  warnings: ['Часть предложений под заказ'],
  fetchedAt: '2026-12-17T02:45:00.000Z',
}

function mockCsrf(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  return mockFetch((url, init) => {
    if (url.endsWith('/auth/csrf')) {
      document.cookie = 'site_csrf=ai-token; path=/'
      return new Response(null, { status: 204 })
    }
    return handler(url, init)
  })
}

describe('site-api: ИИ-подбор', () => {
  it('getAiSelectionStatus — публичный GET без CSRF, нормализует статус и лимиты', async () => {
    const mock = mockFetch(() => json({
      available: true,
      model: 'deepseek-flash-4.1',
      modelLabel: 'DeepSeek Flash 4.1',
      inputModes: ['vin', 'photo'],
      photo: { maxBytes: 8388608, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] },
      query: { minLength: 2, maxLength: 300 },
    }))

    const status = await getAiSelectionStatus()
    expect(status).toEqual({
      available: true,
      model: 'deepseek-flash-4.1',
      modelLabel: 'DeepSeek Flash 4.1',
      inputModes: ['vin', 'photo'],
      photo: { maxBytes: 8388608, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] },
      query: { minLength: 2, maxLength: 300 },
    })
    const calls = mock.mock.calls as [string, RequestInit][]
    expect(calls).toHaveLength(1)
    expect(calls[0]?.[0]).toBe(`${SITE_API_BASE}/ai-selection/status`)
    expect(calls[0]?.[1].method).toBe('GET')
    expect(calls[0]?.[1].credentials).toBe('include')
    expect(new Headers(calls[0]?.[1].headers).get('accept')).toBe('application/json')
  })

  it('статус без лимитов получает безопасные значения по умолчанию, а мусорный ответ — INVALID_RESPONSE', async () => {
    mockFetch(() => json({ available: false }))
    const status = await getAiSelectionStatus()
    expect(status.available).toBe(false)
    expect(status.modelLabel).toBe('DeepSeek Flash 4.1')
    expect(status.inputModes).toEqual(['vin', 'photo'])
    expect(status.photo).toEqual({ maxBytes: 8388608, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] })
    expect(status.query).toEqual({ minLength: 2, maxLength: 300 })

    mockFetch(() => json({ available: 'yes' }))
    await expect(getAiSelectionStatus()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('runAiSelection (VIN): CSRF, POST /ai-selection, credentials include и точное тело', async () => {
    const mock = mockCsrf(() => json(AI_RESULT))
    const result = await runAiSelection({
      inputType: 'vin',
      vin: ' 000demae8t0000005 ',
      query: '  масляный фильтр  ',
      consent: true,
    })

    expect(result.requestId).toBe('req-1')
    expect(result.vehicle).toMatchObject({ make: 'Toyota', model: 'Corolla', vinMasked: '000DEMAE*********', confidence: 'high' })
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.bestOffer.retailPriceKopecks).toBe(129000)
    expect(result.items[0]?.photo).toEqual({ sha256: 'abc123', mime: 'image/jpeg' })
    expect(result.warnings).toEqual(['Часть предложений под заказ'])

    const calls = mock.mock.calls as [string, RequestInit][]
    expect(calls.map((call) => call[0])).toEqual([`${SITE_API_BASE}/auth/csrf`, `${SITE_API_BASE}/ai-selection`])
    const init = calls[1]?.[1]
    expect(init?.method).toBe('POST')
    expect(init?.credentials).toBe('include')
    const headers = new Headers(init?.headers)
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('x-site-csrf-token')).toBe('ai-token')
    expect(JSON.parse(String(init?.body))).toEqual({
      inputType: 'vin',
      vin: '000DEMAE8T0000005',
      query: 'масляный фильтр',
      consent: true,
    })
  })

  it('runAiSelection (фото): отправляет mediaType и base64 без data-префикса', async () => {
    const mock = mockCsrf(() => json({ ...AI_RESULT, inputType: 'photo' }))
    const result = await runAiSelection({
      inputType: 'photo',
      image: { mediaType: 'image/jpeg', dataBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' },
      query: 'передние тормозные колодки',
      consent: true,
    })
    expect(result.inputType).toBe('photo')
    const calls = mock.mock.calls as [string, RequestInit][]
    expect(JSON.parse(String(calls[1]?.[1].body))).toEqual({
      inputType: 'photo',
      image: { mediaType: 'image/jpeg', dataBase64: '/9j/4AAQSkZJRg==' },
      query: 'передние тормозные колодки',
      consent: true,
    })
  })

  it('нормализует результат: bestOffer из первого предложения, отбрасывает позиции без цены, чистит ссылки', async () => {
    mockCsrf(() => json({
      ...AI_RESULT,
      items: [
        {
          ...AI_RESULT.items[0],
          id: 'fallback-best',
          bestOffer: undefined,
          photo: { sha256: 'abc' },
          yandexUrl: 'javascript:alert(1)',
          kind: 'weird',
          confidence: 'unknown',
          availability: 'soon',
          offers: [AI_OFFER],
        },
        { id: 'no-price', brand: 'X', article: 'Y', name: 'Без предложений', reason: '—', offers: [], bestOffer: null },
      ],
      warnings: ['ок', 42, '  '],
    }))
    const result = await runAiSelection({ inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true })
    expect(result.items).toHaveLength(1)
    const item = result.items[0]
    expect(item?.id).toBe('fallback-best')
    expect(item?.bestOffer).toEqual(AI_OFFER)
    expect(item?.kind).toBe('unknown')
    expect(item?.confidence).toBe('low')
    expect(item?.availability).toBe('unknown')
    expect(item?.photo).toBeNull()
    expect(item?.yandexUrl).toBeNull()
    expect(result.warnings).toEqual(['ок'])
  })

  it('ошибки сервера пробрасываются как SiteApiError с кодом/статусом/сообщением', async () => {
    mockCsrf(() => json({ error: { code: 'AI_NOT_CONFIGURED', message: 'ИИ-подбор не настроен' } }, 503))
    await expect(runAiSelection({ inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true }))
      .rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED', status: 503, message: 'ИИ-подбор не настроен' })

    mockCsrf(() => json({ error: { code: 'AI_RATE_LIMITED', message: 'Слишком много запросов' } }, 429))
    const error = await runAiSelection({ inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true })
      .catch((err: unknown) => err)
    expect(error).toBeInstanceOf(SiteApiError)
    expect(error).toMatchObject({ code: 'AI_RATE_LIMITED', status: 429 })
  })

  it('неполный ответ 200 → INVALID_RESPONSE, а не пустой «успешный» результат', async () => {
    mockCsrf(() => json({ requestId: 'req-2', items: [] }))
    await expect(runAiSelection({ inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true }))
      .rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('передаёт AbortSignal в fetch для /ai-selection (отмена запроса при уходе со страницы)', async () => {
    const mock = mockCsrf(() => json(AI_RESULT))
    const controller = new AbortController()
    await runAiSelection(
      { inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true },
      { signal: controller.signal },
    )
    const calls = mock.mock.calls as [string, RequestInit][]
    expect(calls[1]?.[1].signal).toBe(controller.signal)
    // GET статуса и CSRF-запрос без явного сигнала — сигнал не добавляется.
    expect(calls[0]?.[1].signal).toBeUndefined()
  })

  it('понимает и плоский {code,message}, и вложенный {error:{code,message}} в теле ошибки', async () => {
    mockCsrf(() => json({ code: 'AI_PHOTO_INVALID', message: 'Фото не распознано' }, 400))
    await expect(runAiSelection({
      inputType: 'photo',
      image: { mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=' },
      query: 'фильтр',
      consent: true,
    })).rejects.toMatchObject({ code: 'AI_PHOTO_INVALID', status: 400, message: 'Фото не распознано' })

    mockCsrf(() => json({ error: { code: 'AI_PHOTO_INVALID', message: 'Вложенный формат' } }, 400))
    await expect(runAiSelection({
      inputType: 'photo',
      image: { mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=' },
      query: 'фильтр',
      consent: true,
    })).rejects.toMatchObject({ code: 'AI_PHOTO_INVALID', message: 'Вложенный формат' })
  })

  it('если сервер задал minLength больше 300 без валидного maxLength — верхняя граница не становится меньше нижней', async () => {
    mockFetch(() => json({ available: true, query: { minLength: 500, maxLength: 'bad' } }))
    const status = await getAiSelectionStatus()
    expect(status.query).toEqual({ minLength: 500, maxLength: 500 })
  })

  it('research: чистит инструменты и источники — только http(s), без дублей, title до 200, до 8 источников', async () => {
    mockCsrf(() => json({
      ...AI_RESULT,
      research: {
        reasoningEnabled: true,
        steps: 4.9,
        toolCalls: 7,
        toolsUsed: [
          'decode_vin',
          'decode_vin',
          'web_search',
          'unknown_tool',
          42,
          'fapi_get_crosses',
          ' web_fetch ',
          'check_offers',
          'web_search',
        ],
        sources: [
          { title: '  Первый   источник  ', url: 'https://example.com/a' },
          { title: 'Дубль', url: 'https://example.com/a' },
          { title: 'JS', url: 'javascript:alert(1)' },
          { title: 'FTP', url: 'ftp://example.com/file' },
          { title: 'Bad', url: 'not a url' },
          { title: 'Data', url: 'data:text/html,<script>alert(1)</script>' },
          { title: 'Creds', url: 'https://demo-user:fixture-only@example.com/secret' },
          { title: 'Второй\u0000\nисточник', url: 'https://example.com/b' },
          { title: 'x'.repeat(500), url: 'https://example.com/long' },
          { title: '', url: 'https://no-title.example/path?q=1' },
          { title: 'C', url: 'https://example.com/c' },
          { title: 'D', url: 'https://example.com/d' },
          { title: 'E', url: 'https://example.com/e' },
          { title: 'F', url: 'https://example.com/f' },
          { title: 'G', url: 'https://example.com/g' },
          { title: 'H', url: 'https://example.com/h' },
        ],
        reasoningTokens: 1234.7,
        fapiCredits: 7.2,
      },
    }))
    const result = await runAiSelection({ inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true })

    expect(result.research).toBeDefined()
    expect(result.research?.reasoningEnabled).toBe(true)
    expect(result.research?.steps).toBe(4)
    expect(result.research?.toolCalls).toBe(7)
    expect(result.research?.toolsUsed).toEqual(['decode_vin', 'web_search', 'fapi_get_crosses', 'web_fetch', 'check_offers'])
    expect(result.research?.reasoningTokens).toBe(1234)
    expect(result.research?.fapiCredits).toBe(7)
    expect(result.research?.sources).toHaveLength(8)
    expect(result.research?.sources.map((source) => source.url)).toEqual([
      'https://example.com/a',
      'https://example.com/b',
      'https://example.com/long',
      'https://no-title.example/path?q=1',
      'https://example.com/c',
      'https://example.com/d',
      'https://example.com/e',
      'https://example.com/f',
    ])
    expect(result.research?.sources[0]?.title).toBe('Первый источник')
    expect(result.research?.sources[1]?.title).toBe('Второй источник')
    expect(result.research?.sources[2]?.title).toHaveLength(200)
    expect(result.research?.sources[3]?.title).toBe('no-title.example')
    expect(JSON.stringify(result.research)).not.toContain('javascript:')
    expect(JSON.stringify(result.research)).not.toContain('ftp://')
    expect(JSON.stringify(result.research)).not.toContain('user:pass')
  })

  it('research отсутствует или некорректен → research: undefined, результат ИИ-подбора не ломается', async () => {
    mockCsrf(() => json(AI_RESULT))
    const withoutResearch = await runAiSelection({ inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true })
    expect(withoutResearch.research).toBeUndefined()
    expect(withoutResearch.items).toHaveLength(1)

    const validResearch = {
      reasoningEnabled: true,
      steps: 2,
      toolCalls: 1,
      toolsUsed: ['decode_vin'],
      sources: [],
      reasoningTokens: 10,
      fapiCredits: 0,
    }
    const broken: unknown[] = [
      null,
      'nope',
      { ...validResearch, reasoningEnabled: false },
      { ...validResearch, steps: -1 },
      { ...validResearch, toolCalls: '1' },
      { ...validResearch, reasoningTokens: null },
      { ...validResearch, fapiCredits: 0.5, steps: Number.NaN },
    ]
    for (const research of broken) {
      mockCsrf(() => json({ ...AI_RESULT, research }))
      const result = await runAiSelection({ inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true })
      expect(result.research).toBeUndefined()
      expect(result.items).toHaveLength(1)
    }
  })

  it('analogGroups: чистит строки/рейтинги/статусы, фильтрует аналоги, total не меньше длины, itemId string|null', async () => {
    mockCsrf(() => json({
      ...AI_RESULT,
      analogGroups: [
        {
          id: ' analog-1 ',
          itemId: 'item-1',
          brand: ' TOYOTA ',
          article: '04152-YZZA1',
          name: '  Фильтр   масляный ',
          reason: '  Подходит по двигателю  ',
          confidence: 'high',
          analogsStatus: 'ready',
          analogs: [
            {
              brand: ' BILSTEIN ',
              article: ' 24-184991 ',
              articleOriginal: ' 04152-YZZA1 ',
              name: ' Амортизатор ',
              rating: { positive: 3.9, negative: -2, manufacturerConfirmed: true, level: 'manufacturer' },
              isOriginal: true,
            },
            { brand: '', article: 'X', name: 'нет бренда' },
            { brand: 'MANN', article: '   ', name: 'нет артикула' },
            {
              brand: 'MANN',
              article: 'W 610/9',
              name: 'Фильтр',
              rating: { positive: 1, negative: 0, manufacturerConfirmed: false, level: 'weird' },
            },
            { brand: 'FEBI', article: 'A-2', name: 'x'.repeat(300), rating: null },
            42,
          ],
          analogsTotal: 2,
          analogsTruncated: false,
          warning: '  Часть аналогов не проверена\u0000 ',
        },
        {
          id: 'analog-2',
          itemId: null,
          brand: 'TOYOTA',
          article: '90919-01253',
          name: '',
          reason: '',
          confidence: 'unknown',
          analogsStatus: 'blocked_external',
          analogs: [],
          analogsTotal: 0,
          analogsTruncated: false,
          warning: '   ',
        },
        {
          id: 'analog-3',
          itemId: 42,
          brand: 'TOYOTA',
          article: '90919-01254',
          name: null,
          reason: 'r',
          confidence: 'medium',
          analogsStatus: 'weird',
          analogs: 'not-array',
          analogsTotal: -5,
          analogsTruncated: true,
        },
        { id: '', brand: 'X', article: 'Y' },
        { id: 'analog-4', brand: 'X' },
      ],
    }))
    const result = await runAiSelection({ inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true })
    expect(result.analogGroups).toHaveLength(3)
    const [first, second, third] = result.analogGroups ?? []
    expect(first).toEqual({
      id: 'analog-1',
      itemId: 'item-1',
      brand: 'TOYOTA',
      article: '04152-YZZA1',
      name: 'Фильтр масляный',
      reason: 'Подходит по двигателю',
      confidence: 'high',
      analogsStatus: 'ready',
      analogs: [
        {
          brand: 'BILSTEIN',
          article: '24-184991',
          articleOriginal: '04152-YZZA1',
          name: 'Амортизатор',
          rating: { positive: 3, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' },
          isOriginal: false,
        },
        { brand: 'MANN', article: 'W 610/9', name: 'Фильтр', rating: null, isOriginal: false },
        {
          brand: 'FEBI',
          article: 'A-2',
          name: 'x'.repeat(200),
          rating: null,
          isOriginal: false,
        },
      ],
      analogsTotal: 3,
      analogsTruncated: false,
      warning: 'Часть аналогов не проверена',
    })
    expect(second).toEqual({
      id: 'analog-2',
      itemId: null,
      brand: 'TOYOTA',
      article: '90919-01253',
      name: null,
      reason: '',
      confidence: 'low',
      analogsStatus: 'blocked_external',
      analogs: [],
      analogsTotal: 0,
      analogsTruncated: false,
    })
    expect(second).not.toHaveProperty('warning')
    expect(third).toEqual({
      id: 'analog-3',
      itemId: null,
      brand: 'TOYOTA',
      article: '90919-01254',
      name: null,
      reason: 'r',
      confidence: 'medium',
      analogsStatus: 'error',
      analogs: [],
      analogsTotal: 0,
      analogsTruncated: true,
    })

    const clamped = normalizeAiAnalogGroups([
      {
        id: 'clamp',
        itemId: null,
        brand: 'A',
        article: '1',
        name: null,
        reason: '',
        confidence: 'low',
        analogsStatus: 'ready',
        analogs: [
          { brand: 'B', article: '2', name: '', rating: null },
          { brand: 'C', article: '3', name: '', rating: null },
        ],
        analogsTotal: 1,
        analogsTruncated: false,
      },
      {
        id: 'truncated',
        itemId: null,
        brand: 'A',
        article: '4',
        name: null,
        reason: '',
        confidence: 'low',
        analogsStatus: 'ready',
        analogs: [{ brand: 'B', article: '2', name: '', rating: null }],
        analogsTotal: 9,
        analogsTruncated: false,
      },
    ])
    expect(clamped?.[0]?.analogsTotal).toBe(2)
    expect(clamped?.[0]?.analogsTruncated).toBe(false)
    expect(clamped?.[1]?.analogsTotal).toBe(9)
    expect(clamped?.[1]?.analogsTruncated).toBe(true)
  })

  it('analogGroups: отсутствие/не массив → undefined (legacy), пустой массив сохраняется', async () => {
    mockCsrf(() => json(AI_RESULT))
    const legacy = await runAiSelection({ inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true })
    expect(legacy.analogGroups).toBeUndefined()

    for (const bad of ['nope', {}, 42, null]) {
      mockCsrf(() => json({ ...AI_RESULT, analogGroups: bad }))
      const result = await runAiSelection({ inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true })
      expect(result.analogGroups).toBeUndefined()
      expect(result.items).toHaveLength(1)
    }

    mockCsrf(() => json({ ...AI_RESULT, analogGroups: [] }))
    const empty = await runAiSelection({ inputType: 'vin', vin: '000DEMAE8T0000005', query: 'фильтр', consent: true })
    expect(empty.analogGroups).toEqual([])
  })
})
