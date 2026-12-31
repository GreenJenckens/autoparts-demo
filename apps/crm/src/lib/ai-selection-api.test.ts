import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, ApiUnavailableError, setUnauthorizedHandler } from './api'
import {
  AI_MODEL_LABEL,
  describeAiSelectionError,
  getCrmAiSelectionStatus,
  normalizeAiAnalogGroups,
  normalizeAiSelectionResult,
  normalizeAiSelectionStatus,
  runCrmAiSelection,
  stripBase64DataUrl,
} from './ai-selection-api'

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

const STATUS_FIXTURE = {
  available: true,
  model: 'deepseek-flash',
  modelLabel: 'DeepSeek Flash 4.1',
  inputModes: ['vin', 'photo'],
  photo: { maxBytes: 8_388_608, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] },
  query: { minLength: 2, maxLength: 300 },
}

const FIRST_OFFER = {
  brand: 'BOSCH',
  article: 'F-1',
  name: 'Фильтр Bosch F-1',
  retailPriceKopecks: 12000,
  quantity: 4,
  deliveryDays: 2,
  isOriginal: false,
}

const SECOND_OFFER = {
  brand: 'MANN-FILTER',
  article: 'W-1',
  name: 'Фильтр MANN W-1',
  retailPriceKopecks: 13500,
  quantity: 1,
  deliveryDays: 1,
  isOriginal: true,
}

const RESULT_FIXTURE = {
  requestId: 'req-ai-1',
  model: 'deepseek-flash',
  modelLabel: 'DeepSeek Flash 4.1',
  inputType: 'vin',
  vehicle: {
    vinMasked: '000D•••••••••0001',
    make: 'Honda',
    model: 'Accord',
    year: 2009,
    engine: '2.4 K24Z2',
    bodyType: 'седан',
    confidence: 'high',
    notes: ['Поколение VIII'],
  },
  query: 'масляный фильтр',
  items: [
    {
      id: 'ai-1',
      brand: 'BOSCH',
      article: 'F-1',
      name: 'Фильтр Bosch F-1',
      kind: 'aftermarket',
      reason: 'Подходит по двигателю',
      confidence: 'high',
      availability: 'in_stock',
      offers: [FIRST_OFFER, SECOND_OFFER],
      bestOffer: FIRST_OFFER,
      photo: { sha256: 'a'.repeat(64), mime: 'image/jpeg' },
      yandexUrl: 'https://yandex.ru/images/search?text=BOSCH%20F-1',
    },
  ],
  warnings: ['Цены предварительные'],
  fetchedAt: '2026-12-17T10:00:00.000Z',
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  clearCookies()
})

describe('getCrmAiSelectionStatus', () => {
  it('делает GET /ai-selection/status с cookie, без CSRF, передаёт signal и нормализует лимиты', async () => {
    document.cookie = 'csrf_token=present; path=/'
    const controller = new AbortController()
    const fetchMock = mockFetch(() =>
      jsonResponse({
        ...STATUS_FIXTURE,
        modelLabel: 'Какая-то другая модель',
        inputModes: ['photo', 'photo', 'video', 'vin'],
        photo: {
          maxBytes: 1_048_576,
          mediaTypes: ['image/png', 'image/gif', 'image/png'],
        },
        query: { minLength: 3, maxLength: 120 },
      }),
    )

    const status = await getCrmAiSelectionStatus({ signal: controller.signal })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/ai-selection/status`)
    expect(init.method).toBe('GET')
    expect(init.credentials).toBe('include')
    expect(init.signal).toBe(controller.signal)
    const headers = init.headers as Headers
    expect(headers.get('x-csrf-token')).toBeNull()

    expect(status).toEqual({
      available: true,
      model: 'deepseek-flash',
      modelLabel: AI_MODEL_LABEL,
      inputModes: ['photo', 'vin'],
      photo: { maxBytes: 1_048_576, mediaTypes: ['image/png'] },
      query: { minLength: 3, maxLength: 120 },
    })
  })

  it('available:false и отсутствующие лимиты не выдумывают доступность, подставляют безопасные дефолты', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ available: false }))

    const status = await getCrmAiSelectionStatus()

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.signal).toBeUndefined()
    expect(status).toMatchObject({
      available: false,
      model: '',
      modelLabel: 'DeepSeek Flash 4.1',
      inputModes: ['vin', 'photo'],
      photo: { maxBytes: 8_388_608, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] },
      query: { minLength: 2, maxLength: 300 },
    })
  })

  it('некорректный статус без available — INVALID_RESPONSE', async () => {
    mockFetch(() => jsonResponse({ model: 'deepseek' }))
    await expect(getCrmAiSelectionStatus()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect(() => normalizeAiSelectionStatus(null)).toThrow(ApiError)
  })
})

describe('runCrmAiSelection: VIN', () => {
  it('отправляет POST с CSRF, нормализует VIN/запрос, передаёт signal и разбирает полный ответ', async () => {
    document.cookie = 'csrf_token=csrf-ai; path=/'
    const controller = new AbortController()
    const fetchMock = mockFetch(() => jsonResponse(RESULT_FIXTURE))
    const onUnhandled = vi.fn()
    setUnauthorizedHandler(onUnhandled)

    const result = await runCrmAiSelection(
      {
        inputType: 'vin',
        vin: ' 000demaa 5t0000001 ',
        query: '  масляный фильтр  ',
        consent: true,
      },
      { signal: controller.signal },
    )

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/ai-selection`)
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(init.signal).toBe(controller.signal)
    const headers = init.headers as Headers
    expect(headers.get('x-csrf-token')).toBe('csrf-ai')
    expect(headers.get('content-type')).toBe('application/json')
    expect(init.body).toBe(
      JSON.stringify({
        inputType: 'vin',
        vin: '000DEMAA5T0000001',
        query: 'масляный фильтр',
        consent: true,
      }),
    )

    expect(result.requestId).toBe('req-ai-1')
    expect(result.model).toBe('deepseek-flash')
    expect(result.modelLabel).toBe('DeepSeek Flash 4.1')
    expect(result.inputType).toBe('vin')
    expect(result.vehicle).toEqual(RESULT_FIXTURE.vehicle)
    expect(result.query).toBe('масляный фильтр')
    expect(result.warnings).toEqual(['Цены предварительные'])
    expect(result.fetchedAt).toBe('2026-12-17T10:00:00.000Z')
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({
      id: 'ai-1',
      brand: 'BOSCH',
      article: 'F-1',
      name: 'Фильтр Bosch F-1',
      kind: 'aftermarket',
      reason: 'Подходит по двигателю',
      confidence: 'high',
      availability: 'in_stock',
      yandexUrl: 'https://yandex.ru/images/search?text=BOSCH%20F-1',
      photo: { sha256: 'a'.repeat(64), mime: 'image/jpeg' },
    })
    expect(result.items[0]?.offers).toHaveLength(2)
    expect(result.items[0]?.bestOffer.retailPriceKopecks).toBe(12000)
    expect(result.items[0]?.offers[1]?.retailPriceKopecks).toBe(13500)
    expect(onUnhandled).not.toHaveBeenCalled()
  })
})

describe('runCrmAiSelection: фото', () => {
  it('передаёт mediaType и base64 без data-префикса и переводов строк', async () => {
    document.cookie = 'csrf_token=csrf-photo; path=/'
    const fetchMock = mockFetch(() =>
      jsonResponse({ ...RESULT_FIXTURE, inputType: 'photo' }),
    )

    const result = await runCrmAiSelection({
      inputType: 'photo',
      image: {
        mediaType: 'image/jpeg',
        dataBase64: 'data:image/jpeg;base64,QUJD\nREVG',
      },
      query: 'колодки передние',
      consent: true,
    })

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.body).toBe(
      JSON.stringify({
        inputType: 'photo',
        image: { mediaType: 'image/jpeg', dataBase64: 'QUJDREVG' },
        query: 'колодки передние',
        consent: true,
      }),
    )
    expect(result.inputType).toBe('photo')

    expect(stripBase64DataUrl('data:image/webp;base64,AAAA')).toBe('AAAA')
    expect(stripBase64DataUrl('AAAA\nBBBB')).toBe('AAAABBBB')
  })
})

describe('runCrmAiSelection: ошибки и устойчивость', () => {
  it('плоский {code,message} и вложенный {error:{code,message}} → ApiError с кодом/статусом', async () => {
    mockFetch(() => jsonResponse({ code: 'AI_PROVIDER_RATE_LIMITED', message: 'Лимит провайдера' }, 429))
    await expect(
      runCrmAiSelection({ inputType: 'vin', vin: '000DEMAA5T0000001', query: 'фильтр', consent: true }),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_RATE_LIMITED', status: 429, message: 'Лимит провайдера' })

    mockFetch(() =>
      jsonResponse(
        { error: { code: 'AI_NOT_CONFIGURED', message: 'ИИ-подбор не настроен', requestId: 'req-err' } },
        503,
      ),
    )
    await expect(
      runCrmAiSelection({ inputType: 'vin', vin: '000DEMAA5T0000001', query: 'фильтр', consent: true }),
    ).rejects.toMatchObject({
      code: 'AI_NOT_CONFIGURED',
      status: 503,
      message: 'ИИ-подбор не настроен',
      requestId: 'req-err',
    })
  })

  it('сетевой сбой — ApiUnavailableError', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    await expect(getCrmAiSelectionStatus()).rejects.toBeInstanceOf(ApiUnavailableError)
  })

  it('AbortError не маскируется под «API недоступен» и пробрасывается вызывающему', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))))
    await expect(getCrmAiSelectionStatus()).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('неполный успешный ответ — INVALID_RESPONSE, а не пустой экран', async () => {
    mockFetch(() => jsonResponse({ requestId: 'x', vehicle: {}, items: 'nope' }))
    await expect(
      runCrmAiSelection({ inputType: 'vin', vin: '000DEMAA5T0000001', query: 'фильтр', consent: true }),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 200 })
    expect(() => normalizeAiSelectionResult({ vehicle: {} }, 'vin')).toThrow(ApiError)
  })

  it('нормализация не принимает мусорные офферы/ссылки и фиксирует модель', () => {
    const result = normalizeAiSelectionResult(
      {
        ...RESULT_FIXTURE,
        modelLabel: 'другая',
        items: [
          {
            ...RESULT_FIXTURE.items[0],
            offers: [{ ...FIRST_OFFER, retailPriceKopecks: -1 }, FIRST_OFFER, SECOND_OFFER],
            bestOffer: { ...FIRST_OFFER, retailPriceKopecks: '12' },
            yandexUrl: 'javascript:alert(1)',
            confidence: 'unknown-level',
          },
          { id: 'bad', brand: 'BOSCH', article: 'X', offers: [{ ...FIRST_OFFER, retailPriceKopecks: 1.5 }] },
          null,
        ],
      },
      'vin',
    )
    expect(result.modelLabel).toBe('DeepSeek Flash 4.1')
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.offers).toHaveLength(2)
    expect(result.items[0]?.bestOffer.retailPriceKopecks).toBe(12000)
    expect(result.items[0]?.yandexUrl).toBeNull()
    expect(result.items[0]?.confidence).toBe('low')
  })
})

describe('normalizeAiSelectionResult: research', () => {
  it('чистит инструменты и источники: только http(s), без дублей, title до 200, до 8 источников', () => {
    const result = normalizeAiSelectionResult(
      {
        ...RESULT_FIXTURE,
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
          ],
          sources: [
            { title: '  Первый   источник  ', url: 'https://example.com/a' },
            { title: 'Дубль', url: 'https://example.com/a' },
            { title: 'JS', url: 'javascript:alert(1)' },
            { title: 'FTP', url: 'ftp://example.com/file' },
            { title: 'Bad', url: 'not a url' },
            { title: 'Data', url: 'data:text/html,<script>' },
            { title: 'Creds', url: 'https://demo-user:fixture-only@example.com/secret' },
            { title: 'Второй\u0000\nисточник', url: 'https://example.com/b' },
            { title: 'x'.repeat(500), url: 'https://example.com/long' },
            { title: '', url: 'https://no-title.example/path' },
            { title: 'C', url: 'https://example.com/c' },
            { title: 'D', url: 'https://example.com/d' },
            { title: 'E', url: 'https://example.com/e' },
            { title: 'F', url: 'https://example.com/f' },
            { title: 'G', url: 'https://example.com/g' },
          ],
          reasoningTokens: 1234.7,
          fapiCredits: 7.2,
        },
      },
      'vin',
    )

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
      'https://no-title.example/path',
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
    expect(JSON.stringify(result.research)).not.toContain('user:pass')
    expect(result.items).toHaveLength(1)
  })

  it('отсутствующий или некорректный research → undefined, результат не ломается', () => {
    const withoutResearch = normalizeAiSelectionResult(RESULT_FIXTURE, 'vin')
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
      const result = normalizeAiSelectionResult({ ...RESULT_FIXTURE, research }, 'vin')
      expect(result.research).toBeUndefined()
      expect(result.items).toHaveLength(1)
    }
  })

  it('research с пустым toolsUsed сохраняется как данные, но без инструментов (UI сам скрывает блок)', () => {
    const result = normalizeAiSelectionResult(
      {
        ...RESULT_FIXTURE,
        research: {
          reasoningEnabled: true,
          steps: 1,
          toolCalls: 0,
          toolsUsed: [],
          sources: [{ title: 'Пример', url: 'https://example.com/' }],
          reasoningTokens: 0,
          fapiCredits: 0,
        },
      },
      'vin',
    )
    expect(result.research?.toolsUsed).toEqual([])
    expect(result.research?.sources).toEqual([{ title: 'Пример', url: 'https://example.com/' }])
  })
})

describe('normalizeAiSelectionResult: analogGroups', () => {
  it('чистит строки/рейтинги/статусы, фильтрует аналоги, total не меньше длины, itemId string|null', () => {
    const result = normalizeAiSelectionResult(
      {
        ...RESULT_FIXTURE,
        analogGroups: [
          {
            id: ' analog-1 ',
            itemId: 'ai-1',
            brand: ' HONDA ',
            article: ' 17220-RAA-A01 ',
            name: '  Фильтр   воздушный ',
            reason: '  Подходит по двигателю  ',
            confidence: 'high',
            analogsStatus: 'ready',
            analogs: [
              {
                brand: ' BILSTEIN ',
                article: ' 24-184991 ',
                articleOriginal: ' 17220-RAA-A01 ',
                name: ' Амортизатор ',
                rating: { positive: 3.9, negative: -2, manufacturerConfirmed: true, level: 'manufacturer' },
                isOriginal: true,
              },
              { brand: '', article: 'X', name: 'нет бренда' },
              { brand: 'MANN', article: '   ', name: 'нет артикула' },
              {
                brand: 'MANN',
                article: 'C 1000',
                name: 'Фильтр',
                rating: { positive: 1, negative: 0, manufacturerConfirmed: false, level: 'weird' },
              },
              { brand: 'FEBI', article: 'A-2', name: 'x'.repeat(300), rating: null },
              null,
            ],
            analogsTotal: 1,
            analogsTruncated: false,
            warning: '  Часть аналогов не проверена\u0000 ',
          },
          {
            id: 'analog-2',
            itemId: null,
            brand: 'HONDA',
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
            brand: 'HONDA',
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
      },
      'vin',
    )
    expect(result.analogGroups).toHaveLength(3)
    const [first, second, third] = result.analogGroups ?? []
    expect(first).toEqual({
      id: 'analog-1',
      itemId: 'ai-1',
      brand: 'HONDA',
      article: '17220-RAA-A01',
      name: 'Фильтр воздушный',
      reason: 'Подходит по двигателю',
      confidence: 'high',
      analogsStatus: 'ready',
      analogs: [
        {
          brand: 'BILSTEIN',
          article: '24-184991',
          articleOriginal: '17220-RAA-A01',
          name: 'Амортизатор',
          rating: { positive: 3, negative: 0, manufacturerConfirmed: true, level: 'manufacturer' },
          isOriginal: false,
        },
        { brand: 'MANN', article: 'C 1000', name: 'Фильтр', rating: null, isOriginal: false },
        { brand: 'FEBI', article: 'A-2', name: 'x'.repeat(200), rating: null, isOriginal: false },
      ],
      analogsTotal: 3,
      analogsTruncated: false,
      warning: 'Часть аналогов не проверена',
    })
    expect(second).toEqual({
      id: 'analog-2',
      itemId: null,
      brand: 'HONDA',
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
      brand: 'HONDA',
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
    expect(result.items).toHaveLength(1)
  })

  it('analogGroups: отсутствие/не массив → undefined (legacy), пустой массив сохраняется', () => {
    const legacy = normalizeAiSelectionResult(RESULT_FIXTURE, 'vin')
    expect(legacy.analogGroups).toBeUndefined()

    for (const bad of ['nope', {}, 42, null]) {
      const result = normalizeAiSelectionResult({ ...RESULT_FIXTURE, analogGroups: bad }, 'vin')
      expect(result.analogGroups).toBeUndefined()
      expect(result.items).toHaveLength(1)
    }

    const empty = normalizeAiSelectionResult({ ...RESULT_FIXTURE, analogGroups: [] }, 'vin')
    expect(empty.analogGroups).toEqual([])
  })
})

describe('describeAiSelectionError: человеческие тексты для role=alert', () => {
  const describe = (status: number, code: string) =>
    describeAiSelectionError(new ApiError({ status, code, message: 'сырое сообщение сервера' }))

  it('401/403 — понятные права и сессия', () => {
    expect(describe(401, 'UNAUTHORIZED')).toMatchObject({ kind: 'auth', title: 'Сессия истекла' })
    expect(describe(403, 'FORBIDDEN')).toMatchObject({ kind: 'forbidden', title: 'Недостаточно прав' })
    expect(describe(403, 'FORBIDDEN').message).toContain('catalog:read')
  })

  it('429/503/504 и ошибки провайдера', () => {
    expect(describe(429, 'RATE_LIMITED')).toMatchObject({ kind: 'rate-limit', title: 'Слишком много запросов' })
    expect(describe(429, 'AI_PROVIDER_RATE_LIMITED')).toMatchObject({ kind: 'rate-limit' })
    expect(describe(503, 'AI_NOT_CONFIGURED')).toMatchObject({
      kind: 'not-configured',
      title: 'ИИ-подбор временно недоступен',
    })
    expect(describe(503, 'AI_PROVIDER_AUTH')).toMatchObject({ kind: 'provider' })
    expect(describe(504, 'AI_TIMEOUT')).toMatchObject({ kind: 'timeout', title: 'ИИ-сервис не ответил вовремя' })
    expect(describe(502, 'AI_INVALID_RESPONSE')).toMatchObject({ kind: 'invalid-response' })
    expect(describe(503, 'AI_SUPPLIER_CHECK_FAILED').title).toContain('поставщиков')
    expect(describe(503, 'SERVICE_UNAVAILABLE').message).toContain('Сервис CRM')
    expect(describe(413, 'PAYLOAD_TOO_LARGE')).toMatchObject({ kind: 'photo' })
  })

  it('400 VALIDATION_ERROR / AI_PHOTO_INVALID сохраняют понятный текст сервера', () => {
    expect(describe(400, 'AI_PHOTO_INVALID')).toMatchObject({
      kind: 'photo',
      title: 'Фото не удалось обработать',
      message: 'сырое сообщение сервера',
    })
    expect(describe(400, 'VALIDATION_ERROR')).toMatchObject({ kind: 'validation' })
  })

  it('сеть и неизвестная ошибка', () => {
    expect(describeAiSelectionError(new ApiUnavailableError())).toMatchObject({ kind: 'network' })
    expect(describeAiSelectionError(new Error('boom'))).toMatchObject({ message: 'boom' })
  })
})
