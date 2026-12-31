import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError } from './api'
import { deleteMailSettings, describeMailError, getMailSettings, saveMailSettings, sendTestMail } from './mail-api'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const mockFetch = (handler: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}

afterEach(() => vi.unstubAllGlobals())

describe('mail-api', () => {
  it('GET нормализует настройки; PUT не отправляет пустой пароль', async () => {
    mockFetch((url, init) =>
      (init.method ?? 'GET') === 'GET'
        ? json({ configured: true, host: 'smtp.mail.ru', port: 465, secure: true, user: 'u', from: 'fixture-172@example.test', fromName: 'F', passwordSet: true, updatedAt: null })
        : json({ configured: true, host: 'smtp.mail.ru', port: 465, secure: true, user: 'u', from: 'fixture-172@example.test', fromName: 'F', passwordSet: true, updatedAt: null }),
    )
    expect((await getMailSettings()).configured).toBe(true)
    const mock = mockFetch(() => json({ configured: true, host: 'h', port: 587, secure: false, user: 'u', from: 'fixture-172@example.test', fromName: 'F', passwordSet: true, updatedAt: null }))
    await saveMailSettings({ host: 'h', port: 587, secure: false, user: 'u', from: 'fixture-172@example.test', fromName: 'F' })
    expect(JSON.parse(String((mock.mock.calls[0] as [string, RequestInit])[1].body))).not.toHaveProperty('password')
    expect(JSON.parse(String((mock.mock.calls[0] as [string, RequestInit])[1].body))).toMatchObject({ host: 'h', port: 587, secure: false })
  })

  it('POST test: пустой to не отправляется; DELETE 204', async () => {
    const mock = mockFetch((_url, init) => (init.method === 'DELETE' ? new Response(null, { status: 204 }) : json({ sent: true })))
    expect(await sendTestMail()).toEqual({ sent: true })
    expect(JSON.parse(String((mock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({})
    await deleteMailSettings()
    expect((mock.mock.calls[1] as [string, RequestInit])[1].method).toBe('DELETE')
    expect((mock.mock.calls[1] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/settings/mail`)
  })

  it('честные ошибки SMTP/403', () => {
    expect(describeMailError(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))).toContain('только владельцу')
    expect(describeMailError(new ApiError({ code: 'SMTP_ERROR', message: 'x', status: 502 }))).toContain('SMTP-сервер')
  })
})
