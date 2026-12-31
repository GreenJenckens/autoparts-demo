import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, ApiUnavailableError, setUnauthorizedHandler } from './api'
import {
  addCartItem,
  cancelOrder,
  changeOrderStatus,
  clearCart,
  createClient,
  createCustomerReturn,
  createOrder,
  createSupplierOrder,
  describeOrderError,
  getCart,
  getOrder,
  getReceipt,
  isRequestIdConflict,
  isVersionConflict,
  issueOrder,
  listLots,
  listMovements,
  listOrders,
  listReceipts,
  listSupplierOrders,
  markSupplierOrderSent,
  normalizeCart,
  normalizeOrderDetail,
  receiveReceipt,
  removeCartItem,
  searchClients,
  sendSupplierOrder,
  updateCartItem,
} from './orders-api'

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

function clearCookies(): void {
  for (const chunk of document.cookie.split(';')) {
    const name = chunk.split('=')[0]?.trim()
    if (name) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`
    }
  }
}

const CART_FIXTURE = {
  items: [
    {
      id: 'ci-1',
      position: 1,
      supplierId: 'rossko',
      brand: 'BOSCH',
      article: '04465-33450',
      name: 'Колодки тормозные',
      qty: 2,
      retailPriceKopecks: 100000,
      lineRetailKopecks: 200000,
      deliveryDays: 2,
      isOriginal: false,
      quoteOfferId: null,
    },
  ],
  totals: { itemCount: 1, totalQty: 2, retailTotalKopecks: 200000 },
}

const ORDER_FIXTURE = {
  id: 'o-1',
  number: 17,
  clientId: 'c-1',
  client: { id: 'c-1', name: 'Иван Петров', phone: '+7 000 000-00-17', email: null, note: null, version: 1 },
  clientName: 'Иван Петров',
  clientPhone: '+7 000 000-00-17',
  clientEmail: null,
  status: 'confirmed',
  version: 3,
  currency: 'RUB',
  comment: null,
  cancelReason: null,
  totalRetailKopecks: 200000,
  createdAt: '2026-11-06T00:00:00.000Z',
  updatedAt: '2026-11-06T00:00:00.000Z',
  items: [
    {
      id: 'oi-1',
      position: 1,
      supplierId: 'rossko',
      brand: 'BOSCH',
      article: '04465-33450',
      name: 'Колодки тормозные',
      qty: 2,
      issuedQty: 0,
      returnedQty: 0,
      retailPriceKopecks: 100000,
      purchasePriceKopecks: 80000,
      marginKopecks: 20000,
      deliveryDays: 2,
      isOriginal: false,
      quoteOfferId: null,
    },
  ],
  supplierOrders: [
    {
      id: 'so-1',
      supplierId: 'rossko',
      status: 'blocked_external',
      externalOrderId: null,
      sendMethod: null,
      errorCode: 'not_configured',
      errorMessage: 'Ключи ROSSKO не заданы.',
      sentAt: null,
      createdAt: '2026-11-06T00:00:00.000Z',
      availableActions: ['send', 'mark_sent'],
    },
  ],
  receipt: {
    id: 'r-1',
    status: 'draft',
    version: 1,
    items: [{ id: 'ri-1', orderItemId: 'oi-1', qtyExpected: 2, qtyReceived: 0 }],
  },
  issues: [],
  returns: [],
  history: [
    {
      id: 'h-1',
      fromStatus: 'draft',
      toStatus: 'confirmed',
      reason: null,
      actor: { id: 'u-1', name: 'Владелец' },
      createdAt: '2026-11-06T00:10:00.000Z',
    },
  ],
  availableActions: ['create_supplier_order', 'cancel'],
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  clearCookies()
})

describe('корзина: запросы и нормализация', () => {
  it('GET /cart нормализует позиции и итоги; маскированная закупка не появляется', async () => {
    const fetchMock = mockFetch(() => jsonResponse(CART_FIXTURE))
    const cart = await getCart()

    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/cart`)
    expect(cart.items).toHaveLength(1)
    expect(cart.items[0]).toMatchObject({ brand: 'BOSCH', qty: 2, lineRetailKopecks: 200000, origin: 'manual' })
    expect(cart.items[0] && 'purchasePriceKopecks' in cart.items[0]).toBe(false)
    expect(cart.totals).toEqual({ itemCount: 1, totalQty: 2, retailTotalKopecks: 200000 })
  })

  it('origin: явное поле сервера важнее вывода по quoteOfferId', async () => {
    const payload = {
      items: [
        {
          ...CART_FIXTURE.items[0],
          id: 'ci-manual',
          quoteOfferId: 'offer-1',
          origin: 'manual',
        },
        {
          ...CART_FIXTURE.items[0],
          id: 'ci-supplier',
          quoteOfferId: 'offer-2',
          origin: 'supplier',
        },
      ],
      totals: { itemCount: 2, totalQty: 4, retailTotalKopecks: 400000 },
    }
    mockFetch(() => jsonResponse(payload))

    const cart = await getCart()
    expect(cart.items.map((item) => item.origin)).toEqual(['manual', 'supplier'])
  })

  it('POST /cart/items: добавление из оффера и ручной снимок, CSRF-заголовок', async () => {
    document.cookie = 'csrf_token=csrf-cart; path=/'
    const fetchMock = mockFetch(() => jsonResponse(CART_FIXTURE, 201))

    await addCartItem({ quoteOfferId: 'offer-1', qty: 2 })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/cart/items`)
    expect(init.method).toBe('POST')
    expect((init.headers as Headers).get('x-csrf-token')).toBe('csrf-cart')
    expect(init.body).toBe(JSON.stringify({ quoteOfferId: 'offer-1', qty: 2 }))

    await addCartItem({
      qty: 1,
      snapshot: { brand: 'BOSCH', article: '1', name: 'Деталь', retailPriceKopecks: 50000 },
    })
    expect((fetchMock.mock.calls[1] as [string, RequestInit])[1].body).toBe(
      JSON.stringify({
        qty: 1,
        snapshot: { brand: 'BOSCH', article: '1', name: 'Деталь', retailPriceKopecks: 50000 },
      }),
    )
  })

  it('PATCH/DELETE/clear используют правильные методы', async () => {
    const fetchMock = mockFetch((_url, init) => (init.method === 'DELETE' ? new Response(null, { status: 204 }) : init.method === 'PATCH' ? jsonResponse(CART_FIXTURE) : new Response(null, { status: 204 })))
    const cart = await updateCartItem('ci-1', { qty: 3 })
    expect(cart.items).toHaveLength(1)
    await removeCartItem('ci-1')
    await clearCart()

    const calls = fetchMock.mock.calls as [string, RequestInit][]
    expect(calls[0]?.[0]).toBe(`${API_BASE_URL}/cart/items/ci-1`)
    expect(calls[0]?.[1].body).toBe(JSON.stringify({ qty: 3 }))
    expect(calls[1]?.[0]).toBe(`${API_BASE_URL}/cart/items/ci-1`)
    expect(calls[1]?.[1].method).toBe('DELETE')
    expect(calls[2]?.[0]).toBe(`${API_BASE_URL}/cart/clear`)
    expect(calls[2]?.[1].method).toBe('POST')
  })

  it('некорректная корзина → INVALID_RESPONSE, а не пустой экран', () => {
    expect(() => normalizeCart({ something: 1 })).toThrow(ApiError)
    expect(() => normalizeCart({ items: 'nope' })).toThrow(ApiError)
  })
})

describe('клиенты', () => {
  it('поиск формирует search/limit и читает { items }', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ items: [{ id: 'c-1', name: 'Иван', phone: '+7', version: 1 }] }))
    const clients = await searchClients('  иван ', 100)
    expect(clients).toHaveLength(1)
    expect(clients[0]).toMatchObject({ name: 'Иван', phone: '+7', version: 1 })
    const url = (fetchMock.mock.calls[0] as [string, RequestInit])[0]
    expect(url).toContain('search=%D0%B8%D0%B2%D0%B0%D0%BD')
    expect(url).toContain('limit=50')
  })

  it('пустой поиск не отправляет search', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ items: [] }))
    await searchClients('   ', 20)
    const url = (fetchMock.mock.calls[0] as [string, RequestInit])[0]
    expect(url).toBe(`${API_BASE_URL}/clients?limit=20`)
  })

  it('создание клиента читает вложенный { client }', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({ client: { id: 'c-2', name: 'Пётр', phone: '+7 999', version: 1 } }, 201),
    )
    const client = await createClient({ name: 'Пётр', phone: '+7 999' })
    expect(client.id).toBe('c-2')
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBe('POST')
  })
})

describe('реестр и карточка заказа', () => {
  it('GET /orders собирает фильтры и limit', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ items: [ORDER_FIXTURE] }))
    const items = await listOrders({ status: 'confirmed', search: ' 17 ', limit: 100 })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: 'o-1', number: '17', status: 'confirmed', version: 3 })
    const url = (fetchMock.mock.calls[0] as [string, RequestInit])[0]
    expect(url).toContain('status=confirmed')
    expect(url).toContain('search=17')
    expect(url).toContain('limit=50')
  })

  it('карточка заказа нормализует историю/закупку/приёмку/actions', async () => {
    const fetchMock = mockFetch(() => jsonResponse(ORDER_FIXTURE))
    const order = await getOrder('o-1')

    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/orders/o-1`)
    expect(order.number).toBe('17')
    expect(order.items[0]).toMatchObject({ purchasePriceKopecks: 80000, marginKopecks: 20000 })
    expect(order.history[0]).toMatchObject({ fromStatus: 'draft', toStatus: 'confirmed', actorName: 'Владелец' })
    expect(order.supplierOrders[0]).toMatchObject({ status: 'blocked_external', errorCode: 'not_configured' })
    expect(order.receipt).toMatchObject({ status: 'draft', version: 1 })
    expect(order.availableActions).toEqual(['create_supplier_order', 'cancel'])
  })

  it('POST /orders отправляет requestId и возвращает detail', async () => {
    document.cookie = 'csrf_token=csrf-order; path=/'
    const fetchMock = mockFetch(() => jsonResponse(ORDER_FIXTURE, 201))
    const order = await createOrder({ clientId: 'c-1', requestId: '11111111-1111-4111-8111-111111111111', comment: 'Позвонить' })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/orders`)
    expect(init.body).toBe(
      JSON.stringify({
        clientId: 'c-1',
        requestId: '11111111-1111-4111-8111-111111111111',
        comment: 'Позвонить',
      }),
    )
    expect(order.id).toBe('o-1')
  })

  it('POST /orders с частичным выбором передаёт cartItemIds ровно выбранных позиций', async () => {
    document.cookie = 'csrf_token=csrf-order; path=/'
    const fetchMock = mockFetch(() => jsonResponse(ORDER_FIXTURE, 201))
    await createOrder({
      clientId: 'c-1',
      requestId: '22222222-2222-4222-8222-222222222222',
      cartItemIds: ['ci-3', 'ci-1'],
    })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/orders`)
    expect((init.headers as Headers).get('x-csrf-token')).toBe('csrf-order')
    expect(init.body).toBe(
      JSON.stringify({
        clientId: 'c-1',
        requestId: '22222222-2222-4222-8222-222222222222',
        cartItemIds: ['ci-3', 'ci-1'],
      }),
    )
  })

  it('пустой выбор не превращается в заказ всей корзины: cartItemIds: [] уходит явно, а не пропадает', async () => {
    const fetchMock = mockFetch(() => jsonResponse(ORDER_FIXTURE, 201))
    await createOrder({
      clientId: 'c-1',
      requestId: '33333333-3333-4333-8333-333333333333',
      cartItemIds: [],
    })
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toMatchObject({ cartItemIds: [] })
  })

  it('PATCH статуса передаёт expectedVersion и to', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ ...ORDER_FIXTURE, status: 'supplier_ordered' }))
    await changeOrderStatus('o-1', { to: 'supplier_ordered', expectedVersion: 3 })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/orders/o-1/status`)
    expect(init.method).toBe('PATCH')
    expect(init.body).toBe(JSON.stringify({ to: 'supplier_ordered', expectedVersion: 3 }))
  })

  it('отмена отправляет reason и expectedVersion в POST /orders/:id/cancel', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ ...ORDER_FIXTURE, status: 'cancelled' }))
    await cancelOrder('o-1', 'Клиент передумал', 3)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/orders/o-1/cancel`)
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ reason: 'Клиент передумал', expectedVersion: 3 }))
  })

  it('ошибки 409 различаются по кодам и дают подсказки', async () => {
    mockFetch(() => jsonResponse({ error: { code: 'VERSION_CONFLICT', message: 'conflict' } }, 409))
    let error: unknown
    try {
      await changeOrderStatus('o-1', { to: 'confirmed', expectedVersion: 1 })
    } catch (caught) {
      error = caught
    }
    expect(isVersionConflict(error)).toBe(true)
    expect(describeOrderError(error)).toContain('Обновите данные')

    mockFetch(() => jsonResponse({ error: { code: 'REQUEST_ID_CONFLICT', message: 'dup' } }, 409))
    let requestError: unknown
    try {
      await createOrder({ clientId: 'c-1', requestId: 'x' })
    } catch (caught) {
      requestError = caught
    }
    expect(isRequestIdConflict(requestError)).toBe(true)
  })

  it('NOT_SUPPORTED объясняет ручную отправку', () => {
    expect(describeOrderError(new ApiError({ code: 'NOT_SUPPORTED', message: 'no', status: 400 }))).toContain(
      'вручную',
    )
    expect(describeOrderError(new ApiError({ code: 'INVALID_TRANSITION', message: 'no', status: 409 }))).toContain(
      'переход',
    )
    expect(describeOrderError(new ApiError({ code: 'QTY_EXCEEDS_RESERVED', message: 'no', status: 409 }))).toContain(
      'зарезервированного',
    )
  })

  it('некорректный detail → INVALID_RESPONSE; сеть → ApiUnavailableError', async () => {
    mockFetch(() => jsonResponse({ nope: true }))
    await expect(getOrder('o-1')).rejects.toBeInstanceOf(ApiError)
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    await expect(getOrder('o-1')).rejects.toBeInstanceOf(ApiUnavailableError)
    expect(() => normalizeOrderDetail({ id: 'x' })).toThrow(ApiError)
  })
})

describe('закупки у поставщика', () => {
  it('создание закупки по поставщику', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({ id: 'so-1', supplierId: 'rossko', status: 'draft', availableActions: ['send'] }, 201),
    )
    const supplierOrder = await createSupplierOrder('o-1', { supplierId: 'rossko' })
    expect(supplierOrder.id).toBe('so-1')
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/orders/o-1/supplier-orders`)
    expect(init.body).toBe(JSON.stringify({ supplierId: 'rossko' }))
  })

  it('отправка без ключей возвращает blocked_external и reason (не 500)', async () => {
    mockFetch(() =>
      jsonResponse({
        id: 'so-1',
        supplierId: 'rossko',
        status: 'blocked_external',
        errorCode: 'not_configured',
        errorMessage: 'Ключи ROSSKO не заданы',
        missing: ['ROSSKO_KEY1'],
      }),
    )
    const result = await sendSupplierOrder('so-1')
    expect(result).toMatchObject({
      status: 'blocked_external',
      errorCode: 'not_configured',
      errorMessage: 'Ключи ROSSKO не заданы',
      missing: ['ROSSKO_KEY1'],
    })
  })

  it('ручная отметка отправки и очередь закупок', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({ id: 'so-1', supplierId: 'rossko', status: 'sent', sendMethod: 'manual' }),
    )
    const sent = await markSupplierOrderSent('so-1', 'Отправлено по почте')
    expect(sent.status).toBe('sent')
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.body).toBe(JSON.stringify({ method: 'manual', note: 'Отправлено по почте' }))

    const listFetch = mockFetch(() => jsonResponse({ items: [{ id: 'so-1', supplierId: 'rossko', status: 'sent' }] }))
    const list = await listSupplierOrders('sent')
    expect(list).toHaveLength(1)
    expect((listFetch.mock.calls[0] as [string, RequestInit])[0]).toContain('/supplier-orders?status=sent')
  })
})

describe('склад: приёмка, партии, движения, выдача', () => {
  it('очередь приёмки и детальная приёмка с позициями', async () => {
    const fetchMock = mockFetch((url) =>
      url.includes('/warehouse/receipts/r-1')
        ? jsonResponse({
            id: 'r-1',
            orderId: 'o-1',
            orderNumber: 17,
            clientName: 'Иван',
            status: 'draft',
            version: 1,
            items: [{ id: 'ri-1', orderItemId: 'oi-1', brand: 'BOSCH', article: '1', name: 'Колодки', qtyExpected: 2, qtyReceived: 0 }],
          })
        : jsonResponse({
            items: [
              {
                id: 'r-1',
                orderId: 'o-1',
                orderNumber: 17,
                clientName: 'Иван',
                status: 'draft',
                version: 1,
                itemCount: 1,
                qtyExpected: 2,
                qtyReceived: 0,
              },
            ],
          }),
    )

    const receipts = await listReceipts('draft')
    expect(receipts[0]).toMatchObject({ id: 'r-1', status: 'draft', qtyExpected: 2 })
    const detail = await getReceipt('r-1')
    expect(detail.items[0]).toMatchObject({ brand: 'BOSCH', qtyExpected: 2 })
  })

  it('приёмка отправляет items и expectedVersion', async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }))
    await receiveReceipt('r-1', { items: [{ receiptItemId: 'ri-1', qty: 1 }], expectedVersion: 1 })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/warehouse/receipts/r-1/receive`)
    expect(init.body).toBe(JSON.stringify({ items: [{ receiptItemId: 'ri-1', qty: 1 }], expectedVersion: 1 }))
  })

  it('партии и движения нормализуются', async () => {
    const fetchMock = mockFetch((url) =>
      url.includes('/lots')
        ? jsonResponse({
            items: [
              {
                id: 'l-1',
                orderId: 'o-1',
                orderNumber: 17,
                orderItemId: 'oi-1',
                brand: 'BOSCH',
                article: '1',
                name: 'Колодки',
                warehouseCode: 'transit',
                qtyReceived: 2,
                qtyRemaining: 2,
              },
            ],
          })
        : jsonResponse({
            items: [
              {
                id: 'm-1',
                kind: 'receipt_in',
                qty: 2,
                warehouseCode: 'transit',
                orderId: 'o-1',
                orderNumber: 17,
                actor: { id: 'u', name: 'Владелец' },
              },
            ],
          }),
    )
    const lots = await listLots()
    expect(lots[0]).toMatchObject({ orderNumber: '17', qtyRemaining: 2 })
    const movements = await listMovements(500)
    expect(movements[0]).toMatchObject({ kind: 'receipt_in', qty: 2, orderNumber: '17', actorName: 'Владелец' })
    expect((fetchMock.mock.calls[1] as [string, RequestInit])[0]).toContain('limit=200')
  })

  it('выдача и возврат возвращают обновлённый заказ', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ ...ORDER_FIXTURE, status: 'issued' }))
    const issued = await issueOrder('o-1')
    expect(issued?.status).toBe('issued')
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].body).toBe(JSON.stringify({}))

    const returned = await createCustomerReturn('o-1', {
      items: [{ orderItemId: 'oi-1', qty: 1 }],
      reason: 'Брак',
    })
    expect(returned?.id).toBe('o-1')
    expect((fetchMock.mock.calls[1] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/orders/o-1/returns`)
  })

  it('маскировка в order detail: без purchase-полей суммы не придумываются', () => {
    const record = JSON.parse(JSON.stringify(ORDER_FIXTURE)) as Record<string, unknown>
    const items = record['items'] as Record<string, unknown>[]
    delete items[0]!['purchasePriceKopecks']
    delete items[0]!['marginKopecks']
    delete record['totalPurchaseKopecks']
    const order = normalizeOrderDetail(record)
    expect(order.items[0]?.purchasePriceKopecks).toBeUndefined()
    expect(order.totalPurchaseKopecks).toBeUndefined()
  })
})
