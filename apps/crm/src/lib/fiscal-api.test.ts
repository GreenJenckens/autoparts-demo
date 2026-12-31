import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, ApiUnavailableError, setUnauthorizedHandler } from './api'
import {
  KOMTET_VAT_RATES,
  checkFiscalAccess,
  createFiscalReceipt,
  describeFiscalError,
  fiscalIssuesFromMessage,
  getFiscalReceipt,
  getFiscalSettings,
  isFiscalNotConfigured,
  isPreviewChanged,
  isReceiptUnknownNoRetry,
  listFiscalReceipts,
  normalizeFiscalPreviewResponse,
  previewFiscalReceipt,
  saveFiscalSettings,
  sendFiscalReceipt,
  syncFiscalReceipt,
} from './fiscal-api'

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

const SETTINGS = {
  enabled: true,
  paymentAddress: 'г. Примероград, ул. Демонстрационная, 1',
  companyInn: '5501012345',
  sno: 5,
  defaultVat: '20',
  fiscalResponsibility: 'crm',
  version: 3,
  lastCheckedAt: '2026-11-07T10:00:00.000Z',
  lastCheckStatus: 'blocked_external',
  lastCheckError: 'нет секрета',
  secretConfigured: false,
  updatedAt: '2026-11-07T09:00:00.000Z',
}

const PREVIEW = {
  previewVersion: 1,
  previewHash: 'a'.repeat(64),
  purpose: 'payment',
  paymentMethod: 'full_payment',
  currency: 'RUB',
  totalKopecks: 1133800,
  lines: [
    {
      orderLineId: 'line-1',
      name: 'Колодки',
      article: '04465-33450',
      brand: 'BOSCH',
      qty: 2,
      priceKopecks: 389900,
      totalKopecks: 779800,
      vat: '20',
      paymentMethod: 'full_payment',
      paymentObject: 'product',
    },
  ],
  payments: [{ type: 'cash', amountKopecks: 1133800, sourceMethod: 'cash' }],
  company: { paymentAddress: 'г. Примероград', inn: '5501012345', sno: 5 },
  recipient: { email: 'fixture-94@example.test', phone: null },
  print: false,
  canSend: true,
  issues: [],
  warnings: ['Электронный чек не отправляется без email'],
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('настройки КОМТЕТ', () => {
  it('GET отдаёт настройки и secretConfigured', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ settings: SETTINGS }))
    const settings = await getFiscalSettings()
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/settings/fiscal/komtet`)
    expect(settings).toMatchObject({ enabled: true, sno: 5, version: 3, secretConfigured: false })
  })

  it('PUT передаёт expectedVersion и поля, возвращает новую версию', async () => {
    document.cookie = 'csrf_token=csrf-fiscal; path=/'
    const fetchMock = mockFetch(() => jsonResponse({ settings: { ...SETTINGS, version: 4 } }))
    const settings = await saveFiscalSettings({
      expectedVersion: 3,
      enabled: true,
      companyInn: '5501012345',
      sno: 5,
      defaultVat: '20',
      fiscalResponsibility: 'crm',
      paymentAddress: 'г. Примероград',
    })
    expect(settings.version).toBe(4)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/settings/fiscal/komtet`)
    expect(init.method).toBe('PUT')
    expect((init.headers as Headers).get('x-csrf-token')).toBe('csrf-fiscal')
    expect(JSON.parse(String(init.body))).toMatchObject({
      expectedVersion: 3,
      enabled: true,
      sno: 5,
      defaultVat: '20',
      fiscalResponsibility: 'crm',
    })
  })

  it('неожиданный ответ → INVALID_RESPONSE', async () => {
    mockFetch(() => jsonResponse({ nope: true }))
    await expect(getFiscalSettings()).rejects.toBeInstanceOf(ApiError)
  })
})

describe('проверка доступа', () => {
  it('POST /settings/fiscal/check: ready с queueId', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({ provider: 'comitet', status: 'ready', at: '2026-11-07T10:05:00Z', queueId: 'queue-1' }),
    )
    const result = await checkFiscalAccess()
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBe('POST')
    expect(result).toMatchObject({ status: 'ready', queueId: 'queue-1' })
  })

  it('blocked_external с причиной не превращается в успех', async () => {
    mockFetch(() =>
      jsonResponse({
        provider: 'comitet',
        status: 'blocked_external',
        at: '2026-11-07T10:05:00Z',
        reason: 'Проверка не выполнялась: фискальный контур не включён',
      }),
    )
    const result = await checkFiscalAccess()
    expect(result.status).toBe('blocked_external')
    expect(result.reason).toContain('не выполнялась')
  })
})

describe('предпросмотр чека', () => {
  it('POST /fiscal/preview передаёт тело и нормализует результат', async () => {
    document.cookie = 'csrf_token=csrf-preview; path=/'
    const fetchMock = mockFetch(() =>
      jsonResponse({
        preview: PREVIEW,
        previewHash: PREVIEW.previewHash,
        canSend: true,
        issues: [],
        warnings: PREVIEW.warnings,
      }),
    )
    const result = await previewFiscalReceipt({
      orderId: 'order-1',
      purpose: 'payment',
      paymentMethod: 'full_payment',
      recipient: { email: 'fixture-94@example.test', phone: null },
      print: false,
    })
    expect(result.canSend).toBe(true)
    expect(result.preview.lines[0]).toMatchObject({ brand: 'BOSCH', totalKopecks: 779800, vat: '20' })
    expect(result.preview.totalKopecks).toBe(1133800)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/fiscal/preview`)
    expect(JSON.parse(String(init.body))).toEqual({
      orderId: 'order-1',
      purpose: 'payment',
      paymentMethod: 'full_payment',
      recipient: { email: 'fixture-94@example.test', phone: null },
      print: false,
    })
  })

  it('issues попадают в ответ: canSend=false', () => {
    const result = normalizeFiscalPreviewResponse({
      preview: { ...PREVIEW, canSend: false, issues: ['Нет успешных оплат по заказу'] },
      previewHash: PREVIEW.previewHash,
      canSend: false,
      issues: ['Нет успешных оплат по заказу'],
      warnings: [],
    })
    expect(result.canSend).toBe(false)
    expect(result.issues[0]).toContain('Нет успешных оплат')
  })

  it('FISCAL_NOT_CONFIGURED объясняется и разбирается на пункты', async () => {
    const message =
      'Фискальный контур не настроен: фискальный контур не включён; секрет КОМТЕТ не настроен (shopId/secretKey/queueId)'
    mockFetch(() => jsonResponse({ error: { code: 'FISCAL_NOT_CONFIGURED', message } }, 409))
    let error: unknown
    try {
      await previewFiscalReceipt({ orderId: 'order-1', purpose: 'payment', paymentMethod: 'full_payment', print: false })
    } catch (caught) {
      error = caught
    }
    expect(isFiscalNotConfigured(error)).toBe(true)
    const issues = fiscalIssuesFromMessage((error as ApiError).message)
    expect(issues).toHaveLength(2)
    expect(issues[0]).toContain('не включён')
    expect(issues[1]).toContain('секрет КОМТЕТ')
    expect(describeFiscalError(error)).toContain('не настроен')
  })
})

describe('ошибки', () => {
  it('VERSION_CONFLICT и 503 объясняются без подмены успеха', () => {
    expect(
      describeFiscalError(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 })),
    ).toContain('Обновить данные')
    expect(
      describeFiscalError(new ApiError({ code: 'SECRETS_KEY_MISSING', message: 'x', status: 503 })),
    ).toContain('ключ шифрования')
  })

  it('сеть → честное «не выполнено»', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    let error: unknown
    try {
      await getFiscalSettings()
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(ApiUnavailableError)
    expect(describeFiscalError(error)).toContain('Нет связи')
  })
})

describe('константы', () => {
  it('НДС-теги совпадают с КОМТЕТ API v2', () => {
    expect([...KOMTET_VAT_RATES]).toEqual(['no', '0', '5', '7', '10', '20', '22', '105', '107', '110', '120', '122'])
  })
})

describe('фискальные чеки 10B2b', () => {
  const RECEIPT = {
    id: '77777777-7777-4777-8777-777777777777',
    requestId: '88888888-8888-4888-8888-888888888888',
    orderId: '11111111-1111-4111-8111-111111111111',
    paymentId: null,
    refundId: null,
    kind: 'sale',
    purpose: 'payment',
    amountKopecks: 125000,
    status: 'pending',
    taskId: null,
    providerState: null,
    previewHash: 'a'.repeat(64),
    fiscalDocNo: null,
    fiscalData: null,
    preview: { orderId: '11111111-1111-4111-8111-111111111111' },
    errorMessage: null,
    dispatchedAt: null,
    lastSyncedAt: null,
    createdAt: '2026-11-08T10:00:00.000Z',
    updatedAt: '2026-11-08T10:00:00.000Z',
  }

  it('создание: POST /fiscal/receipts с previewHash и requestId, 201 {receipt}', async () => {
    document.cookie = 'csrf_token=csrf-receipt; path=/'
    const fetchMock = mockFetch(() => jsonResponse({ receipt: RECEIPT }, 201))
    const receipt = await createFiscalReceipt({
      orderId: RECEIPT.orderId,
      requestId: RECEIPT.requestId,
      previewHash: RECEIPT.previewHash,
      purpose: 'payment',
      paymentMethod: 'full_payment',
      recipient: { email: 'fixture-94@example.test', phone: null },
      print: false,
      vat: '20',
    })
    expect(receipt).toMatchObject({ id: RECEIPT.id, status: 'pending', amountKopecks: 125000 })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/fiscal/receipts`)
    expect(init.method).toBe('POST')
    expect((init.headers as Headers).get('x-csrf-token')).toBe('csrf-receipt')
    expect(JSON.parse(String(init.body))).toMatchObject({
      orderId: RECEIPT.orderId,
      requestId: RECEIPT.requestId,
      previewHash: RECEIPT.previewHash,
      purpose: 'payment',
      paymentMethod: 'full_payment',
      recipient: { email: 'fixture-94@example.test', phone: null },
      print: false,
      vat: '20',
    })
  })

  it('отправка и сверка: POST /:id/send и /:id/sync', async () => {
    const fetchMock = mockFetch((url) =>
      jsonResponse({ receipt: { ...RECEIPT, status: url.endsWith('/send') ? 'queued' : 'succeeded', taskId: 't-1' } }),
    )
    const sent = await sendFiscalReceipt(RECEIPT.id)
    const synced = await syncFiscalReceipt(RECEIPT.id)
    expect(sent.status).toBe('queued')
    expect(synced.status).toBe('succeeded')
    const calls = fetchMock.mock.calls as [string, RequestInit][]
    expect(calls[0]?.[0]).toBe(`${API_BASE_URL}/fiscal/receipts/${RECEIPT.id}/send`)
    expect(calls[0]?.[1].method).toBe('POST')
    expect(calls[1]?.[0]).toBe(`${API_BASE_URL}/fiscal/receipts/${RECEIPT.id}/sync`)
  })

  it('журнал: фильтры orderId/status/limit/offset и total', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({ items: [RECEIPT, { ...RECEIPT, id: 'other', status: 'succeeded' }], total: 23 }),
    )
    const page = await listFiscalReceipts({
      orderId: RECEIPT.orderId,
      status: 'pending',
      limit: 10,
      offset: 20,
    })
    expect(page.total).toBe(23)
    expect(page.items).toHaveLength(2)
    expect(page.items[1]?.status).toBe('succeeded')
    const url = (fetchMock.mock.calls[0] as [string, RequestInit])[0]
    expect(url).toContain(`orderId=${RECEIPT.orderId}`)
    expect(url).toContain('status=pending')
    expect(url).toContain('limit=10')
    expect(url).toContain('offset=20')
  })

  it('GET /:id возвращает чек', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ receipt: { ...RECEIPT, status: 'unknown', taskId: 't-2' } }))
    const receipt = await getFiscalReceipt(RECEIPT.id)
    expect(receipt).toMatchObject({ status: 'unknown', taskId: 't-2' })
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe(
      `${API_BASE_URL}/fiscal/receipts/${RECEIPT.id}`,
    )
  })

  it('PREVIEW_CHANGED и RECEIPT_UNKNOWN_NO_RETRY объясняются без фейкового успеха', () => {
    const changed = new ApiError({ code: 'PREVIEW_CHANGED', message: 'changed', status: 409 })
    expect(isPreviewChanged(changed)).toBe(true)
    expect(describeFiscalError(changed)).toContain('Обновите предпросмотр')
    const unknown = new ApiError({ code: 'RECEIPT_UNKNOWN_NO_RETRY', message: 'unknown', status: 409 })
    expect(isReceiptUnknownNoRetry(unknown)).toBe(true)
    expect(describeFiscalError(unknown)).toContain('автоматический повтор запрещён')
  })

  it('некорректный ответ по чеку → INVALID_RESPONSE', async () => {
    mockFetch(() => jsonResponse({ receipt: { id: 'x' } }))
    await expect(sendFiscalReceipt('x')).rejects.toBeInstanceOf(ApiError)
  })
})
