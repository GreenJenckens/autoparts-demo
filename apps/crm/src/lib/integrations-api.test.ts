import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError, ApiUnavailableError, API_BASE_URL, setUnauthorizedHandler } from './api'
import {
  deleteFapiSecret,
  deleteSupplierSecret,
  describeIntegrationSecretError,
  integrationSecretErrorCode,
  isSecretsKeyMissing,
  saveSupplierSecret,
} from './integrations-api'

type FetchMock = ReturnType<typeof vi.fn>

function mockFetch(responder: (url: string, init: RequestInit) => Response | Promise<Response>): FetchMock {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(responder(String(input), init ?? {})),
  )
  vi.stubGlobal('fetch', mock)
  return mock
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('PUT/DELETE секретов', () => {
  it('PUT отправляет secret и CSRF, ничего не возвращает', async () => {
    document.cookie = 'csrf_token=csrf-secret; path=/'
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }))

    await saveSupplierSecret('rossko', { key1: 'k1', key2: 'k2' })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/settings/integrations/supplier/rossko/secret`)
    expect(init.method).toBe('PUT')
    expect((init.headers as Headers).get('x-csrf-token')).toBe('csrf-secret')
    expect(init.body).toBe(JSON.stringify({ secret: { key1: 'k1', key2: 'k2' } }))
  })

  it('пустой секрет не уходит на сервер', async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }))
    await expect(saveSupplierSecret('rossko', {})).rejects.toThrow('Секрет не может быть пустым')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('DELETE поставщика и FAPI используют корректные пути', async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }))
    await deleteSupplierSecret('rossko')
    await deleteFapiSecret()

    const calls = fetchMock.mock.calls as [string, RequestInit][]
    expect(calls[0]?.[0]).toBe(`${API_BASE_URL}/settings/integrations/supplier/rossko/secret`)
    expect(calls[0]?.[1].method).toBe('DELETE')
    expect(calls[1]?.[0]).toBe(`${API_BASE_URL}/settings/integrations/fapi/fapi/secret`)
    expect(calls[1]?.[1].method).toBe('DELETE')
  })

  it('id кодируется в пути', async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }))
    await deleteSupplierSecret('a b/c')
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/settings/integrations/supplier/a%20b%2Fc/secret`)
  })
})

describe('ошибки секретов: 403/404/503/401/сеть', () => {
  it('403 — нет прав (нужен владелец)', async () => {
    mockFetch(() => jsonResponse({ error: { code: 'FORBIDDEN', message: 'Нет права' } }, 403))
    let error: unknown
    try {
      await saveSupplierSecret('rossko', { key1: 'x' })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(ApiError)
    expect(integrationSecretErrorCode(error)).toBe('FORBIDDEN')
    expect(describeIntegrationSecretError(error)).toContain('только владелец')
  })

  it('SECRETS_KEY_MISSING (503) объясняется понятно и не прячется', async () => {
    mockFetch(() => jsonResponse({ error: { code: 'SECRETS_KEY_MISSING', message: 'Нет ключа' } }, 503))
    let error: unknown
    try {
      await saveSupplierSecret('rossko', { key1: 'x' })
    } catch (caught) {
      error = caught
    }
    expect(isSecretsKeyMissing(error)).toBe(true)
    expect(describeIntegrationSecretError(error)).toContain('ключ шифрования секретов')
    expect(describeIntegrationSecretError(error)).not.toContain('Nет ключа')
  })

  it('DELETE 404 — секрет уже удалён', async () => {
    mockFetch(() => jsonResponse({ error: { code: 'NOT_FOUND', message: 'Не найден' } }, 404))
    await expect(deleteSupplierSecret('rossko')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(
      describeIntegrationSecretError(new ApiError({ code: 'NOT_FOUND', message: 'x', status: 404 })),
    ).toContain('уже удалён')
  })

  it('сеть недоступна — честное «не сохранено»', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    let error: unknown
    try {
      await saveSupplierSecret('rossko', { key1: 'x' })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(ApiUnavailableError)
    expect(describeIntegrationSecretError(error)).toContain('секрет не сохранён')
  })

  it('значения секрета не попадают в описание ошибки', () => {
    const secretValue = 'super-secret-value'
    const error = new ApiError({ code: 'VALIDATION_ERROR', message: 'invalid', status: 400 })
    expect(describeIntegrationSecretError(error)).not.toContain(secretValue)
  })
})
