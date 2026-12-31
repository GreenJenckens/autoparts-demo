import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  API_BASE_URL,
  CSRF_HEADER_NAME,
  ApiError,
  ApiUnavailableError,
  apiFetch,
  describeApiError,
  getCookie,
  resolveApiBase,
  setUnauthorizedHandler,
} from './api'

describe('адрес API для собранной CRM', () => {
  it('на любом рабочем домене использует origin текущей вкладки, в том числе без явной настройки', () => {
    for (const override of [undefined, '', '  ']) {
      const base = resolveApiBase(override, true)
      expect(base).toBe('/api/v1')
      expect(new URL(base + '/auth/me', 'https://crm.example.test/login').href)
        .toBe('https://crm.example.test/api/v1/auth/me')
    }
  })
  it('сохраняет локальный API для разработки и явный адрес в обоих режимах', () => {
    expect(resolveApiBase(undefined, false)).toBe('http://127.0.0.1:3001/api/v1')
    for (const production of [false, true]) {
      expect(resolveApiBase(' https://api.example.test/api/v1/ ', production))
        .toBe('https://api.example.test/api/v1')
      expect(resolveApiBase('/crm-proxy/', production)).toBe('/crm-proxy')
    }
  })
})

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

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  clearCookies()
})

describe('apiFetch: базовые заголовки и cookie', () => {
  it('склеивает URL с базой и отправляет cookie (credentials: include)', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ items: [] }))

    const data = await apiFetch<{ items: unknown[] }>('/staff')

    expect(data).toEqual({ items: [] })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/staff`)
    expect(init.credentials).toBe('include')
    expect(init.method).toBe('GET')
  })

  it('GET не отправляет CSRF-заголовок даже при наличии cookie', async () => {
    document.cookie = 'csrf_token=get-token; path=/'
    const fetchMock = mockFetch(() => jsonResponse({ ok: true }))

    await apiFetch('/auth/me', { skipUnauthorizedHandler: true })

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const headers = init.headers as Headers
    expect(headers.get(CSRF_HEADER_NAME)).toBeNull()
  })

  it('небезопасный метод отправляет CSRF-токен из cookie и JSON-тело', async () => {
    document.cookie = `csrf_token=${encodeURIComponent('token with space')}; path=/`
    const fetchMock = mockFetch(() => jsonResponse({ id: 'u1' }, 201))

    await apiFetch('/staff/invites', { method: 'POST', json: { email: 'fixture-1@example.test', role: 'manager' } })

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const headers = init.headers as Headers
    expect(headers.get(CSRF_HEADER_NAME)).toBe('token with space')
    expect(headers.get('content-type')).toBe('application/json')
    expect(init.body).toBe(JSON.stringify({ email: 'fixture-1@example.test', role: 'manager' }))
  })

  it('/auth/login и /setup освобождены от CSRF по контракту', async () => {
    document.cookie = 'csrf_token=present; path=/'
    const fetchMock = mockFetch(() => jsonResponse({ user: { id: 'u1' } }, 201))

    await apiFetch('/auth/login', { method: 'POST', json: { email: 'fixture-1@example.test', password: 'x' } })
    await apiFetch('/setup', { method: 'POST', json: { companyName: 'ООО' } })

    for (const call of fetchMock.mock.calls) {
      const headers = (call[1] as RequestInit).headers as Headers
      expect(headers.get(CSRF_HEADER_NAME)).toBeNull()
    }
  })

  it('без CSRF-cookie заголовок не подставляется (не выдумываем токен)', async () => {
    const fetchMock = mockFetch(() => jsonResponse({}))
    await apiFetch('/auth/logout', { method: 'POST' })
    const headers = (fetchMock.mock.calls[0] as [string, RequestInit])[1].headers as Headers
    expect(headers.get(CSRF_HEADER_NAME)).toBeNull()
  })
})

describe('apiFetch: ошибки', () => {
  it('401 вызывает глобальный обработчик и пробрасывает error.code', async () => {
    const handler = vi.fn()
    setUnauthorizedHandler(handler)
    mockFetch(() =>
      jsonResponse(
        { error: { code: 'UNAUTHORIZED', message: 'Сессия истекла', requestId: 'req-1' } },
        401,
      ),
    )

    await expect(apiFetch('/orders')).rejects.toMatchObject({
      name: 'ApiError',
      code: 'UNAUTHORIZED',
      status: 401,
      requestId: 'req-1',
      message: 'Сессия истекла',
    })

    expect(handler).toHaveBeenCalledTimes(1)
    const handled = handler.mock.calls[0]?.[0] as ApiError
    expect(handled.code).toBe('UNAUTHORIZED')
  })

  it('401 с skipUnauthorizedHandler не уводит на вход', async () => {
    const handler = vi.fn()
    setUnauthorizedHandler(handler)
    mockFetch(() => jsonResponse({ error: { code: 'UNAUTHORIZED' } }, 401))

    await expect(apiFetch('/auth/me', { skipUnauthorizedHandler: true })).rejects.toBeInstanceOf(ApiError)
    expect(handler).not.toHaveBeenCalled()
  })

  it('пробрасывает код 403 и человеческий текст из конверта', async () => {
    mockFetch(() =>
      jsonResponse({ error: { code: 'FORBIDDEN', message: 'Нет права settings:manage' } }, 403),
    )

    await expect(apiFetch('/settings', { method: 'PATCH', json: {} })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Нет права settings:manage',
    })
  })

  it('404 без конверта получает код HTTP_404 и понятный текст', async () => {
    mockFetch(() => new Response('not found', { status: 404 }))

    await expect(apiFetch('/nope')).rejects.toMatchObject({
      code: 'HTTP_404',
      status: 404,
    })
  })

  it('поддерживает и плоский {code,message} (контракт ИИ-подбора), сохраняя ApiError', async () => {
    mockFetch(() => jsonResponse({ code: 'AI_PROVIDER_RATE_LIMITED', message: 'Лимит ИИ-сервиса' }, 429))
    await expect(apiFetch('/ai-selection', { method: 'POST', json: {} })).rejects.toMatchObject({
      name: 'ApiError',
      code: 'AI_PROVIDER_RATE_LIMITED',
      status: 429,
      message: 'Лимит ИИ-сервиса',
    })
  })

  it('AbortError пробрасывается как отмена, а не как недоступность API', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))),
    )
    await expect(apiFetch('/ai-selection/status')).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('204 возвращает undefined без разбора тела', async () => {
    mockFetch(() => new Response(null, { status: 204 }))
    await expect(apiFetch('/auth/logout', { method: 'POST' })).resolves.toBeUndefined()
  })

  it('сетевой сбой — ApiUnavailableError, а не «неверный пароль»', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    )

    await expect(apiFetch('/auth/me', { skipUnauthorizedHandler: true })).rejects.toBeInstanceOf(
      ApiUnavailableError,
    )
  })

  it('невалидный JSON в успешном ответе — INVALID_RESPONSE, а не падение', async () => {
    mockFetch(() => new Response('<html>oops</html>', { status: 200 }))
    await expect(apiFetch('/health')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })
})

describe('описания ошибок и cookie', () => {
  it('describeApiError не раскрывает лишнего и различает 401/403/429/сеть', () => {
    expect(describeApiError(new ApiError({ code: 'UNAUTHORIZED', message: 'x', status: 401 }))).toBe(
      'Неверный email или пароль.',
    )
    expect(describeApiError(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))).toContain('прав')
    expect(describeApiError(new ApiError({ code: 'RATE_LIMITED', message: 'x', status: 429 }))).toContain('Подождите')
    expect(describeApiError(new ApiUnavailableError())).toContain('Нет связи с сервером')
    expect(describeApiError(new Error('boom'))).toBe('boom')
    expect(describeApiError(null)).toContain('Неизвестная ошибка')
  })

  it('getCookie находит и декодирует значение', () => {
    document.cookie = `csrf_token=${encodeURIComponent('a b+c')}; path=/`
    expect(getCookie('csrf_token')).toBe('a b+c')
    expect(getCookie('missing')).toBeNull()
  })
})
