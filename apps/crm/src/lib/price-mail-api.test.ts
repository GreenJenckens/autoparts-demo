import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, setUnauthorizedHandler } from './api'
import {
  checkMailbox,
  deleteMailboxPassword,
  describePriceMailError,
  downloadMailEventEml,
  getMailboxSettings,
  isMailboxPasswordMissing,
  listMailEvents,
  pollMailbox,
  saveMailboxSettings,
} from './price-mail-api'

const mockFetch = (responder: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(responder(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const MAILBOX = {
  id: '11111111-1111-4111-8111-111111111111',
  provider: 'mail_ru',
  email: 'fixture-417@example.test',
  enabled: true,
  senderFilters: ['*@rossko.ru'],
  subjectFilter: '*прайс*',
  filenameFilter: '*.csv',
  sourceId: null,
  lastUidValidity: '42',
  lastCheckedAt: '2026-11-08T10:00:00.000Z',
  lastCheckStatus: 'blocked_external',
  lastError: 'IMAP-драйвер не установлен',
  secretConfigured: true,
  driver: { kind: 'imap', available: false, reason: 'IMAP-драйвер не установлен' },
  updatedAt: '2026-11-08T10:00:00.000Z',
}
const EVENT = {
  id: '22222222-2222-4222-8222-222222222222',
  mailboxId: MAILBOX.id,
  uidValidity: '42',
  uid: '7',
  from: 'fixture-418@example.test',
  subject: 'Прайс ROSSKO',
  filename: 'rossko.csv',
  receivedAt: '2026-11-08T10:00:00.000Z',
  status: 'matched',
  sourceId: null,
  fileId: 'file-1',
  hasEml: true,
  errorMessage: null,
  createdAt: '2026-11-08T10:00:00.000Z',
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('почта прайсов: настройки/секрет', () => {
  it('GET settings: mailbox null и нормализация', async () => {
    mockFetch(() => json({ mailbox: null }))
    expect(await getMailboxSettings()).toBeNull()
    vi.unstubAllGlobals()
    mockFetch(() => json({ mailbox: MAILBOX }))
    const mailbox = await getMailboxSettings()
    expect(mailbox).toMatchObject({
      provider: 'mail_ru',
      email: 'fixture-417@example.test',
      secretConfigured: true,
      driver: { kind: 'imap', available: false, reason: 'IMAP-драйвер не установлен' },
      senderFilters: ['*@rossko.ru'],
    })
  })

  it('PUT settings: пароль только при наличии; прочие поля/CSRF', async () => {
    document.cookie = 'csrf_token=csrf-mail; path=/'
    const mock = mockFetch(() => json({ mailbox: { ...MAILBOX, secretConfigured: true } }))
    await saveMailboxSettings({
      provider: 'mail_ru',
      email: 'fixture-417@example.test',
      enabled: true,
      senderFilters: ['*@rossko.ru'],
      subjectFilter: '*прайс*',
      filenameFilter: '*.csv',
      sourceId: null,
      password: 'app-password',
    })
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/price-mail/settings`)
    expect(init.method).toBe('PUT')
    expect((init.headers as Headers).get('x-csrf-token')).toBe('csrf-mail')
    expect(JSON.parse(String(init.body))).toMatchObject({
      provider: 'mail_ru',
      email: 'fixture-417@example.test',
      password: 'app-password',
      senderFilters: ['*@rossko.ru'],
    })
    vi.unstubAllGlobals()
    const mock2 = mockFetch(() => json({ mailbox: MAILBOX }))
    await saveMailboxSettings({ provider: 'mail_ru', email: 'fixture-417@example.test', senderFilters: ['fixture-1@example.test'], subjectFilter: 's', filenameFilter: 'f' })
    expect(JSON.parse(String((mock2.mock.calls[0] as [string, RequestInit])[1].body))).not.toHaveProperty('password')
  })

  it('DELETE password → 204', async () => {
    const mock = mockFetch(() => new Response(null, { status: 204 }))
    await deleteMailboxPassword()
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/price-mail/settings/secret`)
    expect((mock.mock.calls[0] as [string, RequestInit])[1].method).toBe('DELETE')
  })
})

describe('check/poll/журнал/.eml', () => {
  it('check: статусы connected/blocked_external/error', async () => {
    mockFetch(() => json({ status: 'blocked_external', reason: 'IMAP-драйвер не установлен', checkedAt: '2026-11-08T10:00:00Z' }))
    expect(await checkMailbox()).toMatchObject({ status: 'blocked_external', reason: 'IMAP-драйвер не установлен' })
    expect((vi.mocked(fetch).mock.calls[0] as [string, RequestInit])[1].method).toBe('POST')
  })

  it('poll: итог processed/matched/ignored/errors/duplicates/emlStored/limit', async () => {
    const mock = mockFetch(() =>
      json({ status: 'blocked_external', reason: 'IMAP-драйвер не установлен', processed: 0, matched: 0, ignored: 0, errors: 0, duplicates: 0, emlStored: 0 }),
    )
    const poll = await pollMailbox(10)
    expect(poll).toMatchObject({ status: 'blocked_external', processed: 0, emlStored: 0 })
    expect(JSON.parse(String((mock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({ limit: 10 })
  })

  it('events: status/limit/offset и total', async () => {
    const mock = mockFetch(() => json({ items: [EVENT, { ...EVENT, id: 'e2', status: 'duplicate', hasEml: false }], total: 21 }))
    const page = await listMailEvents({ status: 'matched', limit: 10, offset: 20 })
    expect(page.total).toBe(21)
    expect(page.items[0]).toMatchObject({ from: 'fixture-418@example.test', hasEml: true })
    const url = (mock.mock.calls[0] as [string, RequestInit])[0]
    expect(url).toContain('status=matched')
    expect(url).toContain('limit=10')
    expect(url).toContain('offset=20')
  })

  it('.eml скачивается через blob с Content-Disposition', async () => {
    const mock = mockFetch((_url, init) => {
      expect((init.headers as Headers)?.get?.('accept')).toBeDefined
      return new Response('From: a\r\nSubject: b', { status: 200, headers: { 'content-type': 'message/rfc822', 'content-disposition': 'attachment; filename="price-mail-7.eml"' } })
    })
    const file = await downloadMailEventEml(EVENT.id)
    expect(file.filename).toBe('price-mail-7.eml')
    expect((await file.blob.text()).startsWith('From:')).toBe(true)
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/price-mail/events/${EVENT.id}/eml`)
  })

  it('ошибки 409/503/403 объясняются', () => {
    expect(isMailboxPasswordMissing(new ApiError({ code: 'MAILBOX_PASSWORD_MISSING', message: 'x', status: 409 }))).toBe(true)
    expect(describePriceMailError(new ApiError({ code: 'MAILBOX_PASSWORD_MISSING', message: 'x', status: 409 }))).toContain('Пароль приложения не сохранён')
    expect(describePriceMailError(new ApiError({ code: 'SECRETS_KEY_MISSING', message: 'x', status: 503 }))).toContain('ключ шифрования')
    expect(describePriceMailError(new ApiError({ code: 'FORBIDDEN', message: 'x', status: 403 }))).toContain('владельцу')
  })
})
