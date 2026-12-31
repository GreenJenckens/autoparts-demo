import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError } from '../../lib/api'
import { describeFapiPhotoError, fapiPhotoUrl, getCachedFapiPhoto, requestFapiPhoto } from './fapi-photo-api'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const mockFetch = (handler: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('fapi-photo-api', () => {
  it('GET кеша 200 → object URL; 404 → not_fetched; 503 → blocked_external', async () => {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:fapi-1') })
    mockFetch(() => new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), { status: 200, headers: { 'content-type': 'image/jpeg' } }))
    expect(await getCachedFapiPhoto('BOSCH', 'A-1')).toEqual({ status: 'cached', url: 'blob:fapi-1' })

    mockFetch(() => json({ status: 'not_fetched' }, 404))
    expect(await getCachedFapiPhoto('BOSCH', 'A-1')).toEqual({ status: 'not_fetched' })

    mockFetch(() => json({ error: { code: 'FAPI_UNAVAILABLE', message: 'x' } }, 503))
    expect(await getCachedFapiPhoto('BOSCH', 'A-1')).toMatchObject({ status: 'blocked_external' })
  })

  it('POST: путь, confirmCredits=true, только внутренний URL', async () => {
    const mock = mockFetch(() => json({ status: 'ok', url: '/api/v1/catalog/fapi/photos/BOSCH/A-1', creditsSpent: 50, cached: false }))
    const result = await requestFapiPhoto('BOSCH', 'A-1')
    expect(result).toMatchObject({ status: 'ok', creditsSpent: 50, cached: false })
    expect(result.url).toBe(`${API_BASE_URL}/catalog/fapi/photos/BOSCH/A-1`)
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/catalog/fapi/photos`)
    expect(JSON.parse(String(init.body))).toEqual({ brand: 'BOSCH', article: 'A-1', confirmCredits: true })
    expect(() => fapiPhotoUrl('https://evil.test/photo.jpg')).toThrow()
  })

  it('честные тексты ошибок 402/404/409/503', () => {
    expect(describeFapiPhotoError(new ApiError({ code: 'FAPI_CREDITS_REQUIRED', message: 'x', status: 402 }))).toBe('Закончились кредиты FAPI')
    expect(describeFapiPhotoError(new ApiError({ code: 'FAPI_PHOTO_NOT_FOUND', message: 'x', status: 404 }))).toBe('У FAPI нет фото')
    expect(describeFapiPhotoError(new ApiError({ code: 'FAPI_MANUFACTURER_UNKNOWN', message: 'x', status: 409 }))).toContain('Нет данных производителя FAPI')
    expect(describeFapiPhotoError(new ApiError({ code: 'FAPI_PHOTO_IN_PROGRESS', message: 'x', status: 409 }))).toBe('Фото уже запрашивается')
    expect(describeFapiPhotoError(new ApiError({ code: 'FAPI_PHOTO_UNAVAILABLE', message: 'x', status: 503 }))).toBe('FAPI недоступен')
  })
})
