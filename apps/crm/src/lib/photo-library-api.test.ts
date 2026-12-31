import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, setUnauthorizedHandler } from './api'
import {
  checkPhotoSettings,
  deletePhotoApiKey,
  describePhotoError,
  getPhotoSettings,
  savePhotoSettings,
} from './photo-library-api'

const mockFetch = (responder: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(responder(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const SETTINGS = { enabled: true, url: 'https://photos.example.com', secretConfigured: true, lastCheckStatus: 'connected', lastCheckAt: '2026-11-08T10:00:00Z', lastError: null, allowPrivateOrigin: true }

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('фото-сервер: настройки', () => {
  it('GET/PUT: ключ только при наличии; поля сервера', async () => {
    const mock = mockFetch((url, init) => (init.method === 'GET' ? json({ settings: SETTINGS }) : json({ settings: { ...SETTINGS, secretConfigured: false } })))
    expect(await getPhotoSettings()).toMatchObject({ enabled: true, url: 'https://photos.example.com', secretConfigured: true, allowPrivateOrigin: true })
    const saved = await savePhotoSettings({ enabled: false, url: null, apiKey: 'secret-key' })
    expect(saved.secretConfigured).toBe(false)
    const [url, init] = mock.mock.calls[1] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/settings/photos`)
    expect(init.method).toBe('PUT')
    expect(JSON.parse(String(init.body))).toEqual({ enabled: false, url: null, apiKey: 'secret-key' })

    vi.unstubAllGlobals()
    const mock2 = mockFetch(() => json({ settings: SETTINGS }))
    await savePhotoSettings({ enabled: true, url: 'https://photos.example.com' })
    expect(JSON.parse(String((mock2.mock.calls[0] as [string, RequestInit])[1].body))).not.toHaveProperty('apiKey')
  })

  it('DELETE secret: 204', async () => {
    const mock = mockFetch(() => new Response(null, { status: 204 }))
    await deletePhotoApiKey()
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/settings/photos/secret`)
    expect((mock.mock.calls[0] as [string, RequestInit])[1].method).toBe('DELETE')
  })
})

describe('фото-сервер: check/errors', () => {
  it('check: blocked_external + reason', async () => {
    mockFetch(() => json({ status: 'blocked_external', reason: 'Фото-сервер не настроен', checkedAt: '2026-11-08T10:00:00Z', allowPrivateOrigin: false }))
    expect(await checkPhotoSettings()).toMatchObject({ status: 'blocked_external', reason: 'Фото-сервер не настроен', allowPrivateOrigin: false })
  })

  it('ошибки 503/403/validation объясняются', () => {
    expect(describePhotoError(new ApiError({ code: 'SECRETS_KEY_MISSING', message: 'x', status: 503 }))).toContain('AUTOPARTS_DEMO_SECRETS_KEY')
    expect(describePhotoError(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))).toContain('владельцу')
    expect(describePhotoError(new ApiError({ code: 'VALIDATION_ERROR', message: 'x', status: 400 }))).toContain('HTTPS-origin')
    expect(describePhotoError(new ApiError({ code: 'PHOTO_LIBRARY_NOT_CONFIGURED', message: 'x', status: 503 }))).toContain('не подключён')
  })
})
