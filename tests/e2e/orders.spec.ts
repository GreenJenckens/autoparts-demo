/**
 * Срез 3 — заказы/закупки/приёмка/выдача/возврат: сквозная приёмка (task-21).
 *
 * Контракт: docs/contracts/orders-warehouse-contract.md; план: O8.
 * Живых ключей поставщиков нет → отправка закупки честно `blocked_external`, затем
 * ручная отметка `mark-sent`. Ready-офферы проценки без ключей недоступны, поэтому позиция
 * корзины создаётся ручным snapshot (контракт POST /cart/items это разрешает); путь
 * `quoteOfferId` покрыт unit/API-тестами backend.
 *
 * Полный цикл (owner, API): client → cart → order(requestId, идемпотентность) →
 * confirm → supplier order → send (blocked_external) → mark-sent → partial receive →
 * full receive (lots/reservations/movements) → issue → customer return; плюс UI-проверки
 * /orders, /orders/:id, /warehouse, /cart на 390 и 1440 и скриншоты в docs/evidence/acceptance/.
 *
 * Строгий режим (без skip до готовности UI): E2E_SLICE3_STRICT=1
 *   $env:E2E_OWNER_EMAIL='owner@autoparts-demo.invalid'; $env:E2E_OWNER_PASSWORD='LocalDev!2026'
 *   $env:SEED_PASSWORD='LocalDev!2026'; $env:E2E_SLICE3_STRICT='1'
 *   pnpm exec playwright test tests/e2e/orders.spec.ts
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

import { queryDb } from './support/db'
import { API_URL } from './support/test-data'
import { ensureCompanyExists, resolveOwnerCredentials } from './support/setup'
import { csrfTokenOf, errorCodeOf, loginApi, type Credentials } from './support/api'

const STRICT = process.env.E2E_SLICE3_STRICT === '1'
const SEED_PASSWORD = process.env.SEED_PASSWORD ?? 'LocalDev!2026'
const EVIDENCE_DIR = resolve(process.cwd(), 'docs', 'evidence', 'acceptance')
const SUPPLIER_ID = 'rossko'

let ownerCredentials: Credentials

test.beforeAll(async () => {
  await ensureCompanyExists()
  ownerCredentials = await resolveOwnerCredentials()
})

/** API-сценарии (security/edge) — один раз, проект 1440. */
function apiOnly(): void {
  test.skip(test.info().project.name !== '1440', 'API-сценарии среза 3 выполняются один раз (проект 1440)')
}

function skipIfNotReady(reason: string): void {
  if (!STRICT) test.skip(true, `${reason} (каркас ждёт task-19; строгий режим: E2E_SLICE3_STRICT=1)`)
}

function psql(sql: string): string {
  // honors DATABASE_URL (isolated autopartsdemo_e2e); no docker exec.
  return queryDb(sql)
}

interface Api {
  get: (path: string) => Promise<import('@playwright/test').APIResponse>
  post: (path: string, data?: unknown) => Promise<import('@playwright/test').APIResponse>
  patch: (path: string, data?: unknown) => Promise<import('@playwright/test').APIResponse>
}

function authed(context: APIRequestContext, csrf: string): Api {
  const headers = { 'x-csrf-token': csrf }
  return {
    get: (path) => context.get(`${API_URL}${path}`),
    post: (path, data) => context.post(`${API_URL}${path}`, { data, headers }),
    patch: (path, data) => context.patch(`${API_URL}${path}`, { data, headers }),
  }
}

async function json<T = Record<string, unknown>>(response: import('@playwright/test').APIResponse): Promise<T> {
  return (await response.json().catch(() => ({}))) as T
}

async function loginBrowser(page: Page, credentials: Credentials): Promise<void> {
  const session = await loginApi(credentials)
  expect(session.status, `вход ${credentials.email}: ${JSON.stringify(session.body)}`).toBe(200)
  const state = await session.context.storageState()
  await session.context.dispose()
  await page.context().addCookies(state.cookies)
}

async function setTheme(page: Page, mode: 'light' | 'dark'): Promise<void> {
  const button = page.getByRole('button', { name: mode === 'light' ? 'Светлая тема' : 'Тёмная тема' })
  if (await button.isVisible().catch(() => false)) {
    await button.click()
    await page.waitForTimeout(250)
  }
}

test.describe('Полный цикл заказа: корзина → заказ → приёмка → выдача → возврат', () => {
  test('API-цикл и UI-проверки заказа/склада', async ({ page }) => {
    await mkdir(EVIDENCE_DIR, { recursive: true })
    const width = test.info().project.name === '390' ? 390 : 1440

    // ---------- API: полный цикл ----------
    const owner = await loginApi(ownerCredentials)
    expect(owner.status).toBe(200)
    const context = owner.context
    const api = authed(context, owner.csrfToken ?? (await csrfTokenOf(context)) ?? '')
    const unique = randomUUID().slice(0, 8)
    const clientName = `QA Клиент ${unique}`
    const requestId = randomUUID()

    try {
      // Клиент
      const clientRes = await api.post('/clients', {
        name: clientName,
        phone: '+7 000 000-00-02',
      })
      expect(clientRes.status(), await clientRes.text()).toBe(201)
      const client = (await json<{ client: { id: string } }>(clientRes)).client
      expect(client.id).toBeTruthy()

      // Корзина: ручной snapshot (live quote-offer без ключей недоступен)
      expect((await api.post('/cart/clear')).status()).toBe(204)
      const cartRes = await api.post('/cart/items', {
        qty: 3,
        snapshot: {
          supplierId: SUPPLIER_ID,
          brand: 'BOSCH',
          article: `QA-${unique}`,
          name: 'Тормозные колодки (QA e2e)',
          retailPriceKopecks: 500_000,
          purchasePriceKopecks: 300_000,
          deliveryDays: 2,
          isOriginal: true,
        },
      })
      expect(cartRes.status(), await cartRes.text()).toBe(201)
      const cart = await json<{ items: Array<{ qty: number }>; totals: { retailTotalKopecks: number; purchaseTotalKopecks?: number } }>(cartRes)
      expect(cart.items, 'в корзине одна позиция').toHaveLength(1)
      expect(cart.totals.retailTotalKopecks, 'розница корзины = 3 × 5000 ₽').toBe(1_500_000)
      expect(cart.totals.purchaseTotalKopecks, 'закупка корзины видна owner').toBe(900_000)

      // Заказ из корзины
      const orderRes = await api.post('/orders', { clientId: client.id, requestId, comment: `QA e2e ${unique}` })
      const orderText = await orderRes.text()
      expect(orderRes.status(), orderText).toBe(201)
      const order = JSON.parse(orderText) as {
        id: string
        number: number
        status: string
        version: number
        totalRetailKopecks: number
        totalPurchaseKopecks?: number
        items: Array<{ id: string; qty: number; retailPriceKopecks: number; purchasePriceKopecks?: number }>
        receipt: { id: string; status: string; version: number; items: Array<{ id: string; qtyExpected: number; qtyReceived: number }> } | null
        history: Array<{ toStatus: string }>
        availableActions: string[]
      }
      expect(order.status, 'новый заказ — draft').toBe('draft')
      expect(order.items[0]?.qty).toBe(3)
      expect(order.totalRetailKopecks, 'итог заказа = 3 × 5000 ₽').toBe(1_500_000)
      expect(order.totalPurchaseKopecks, 'закупка заказа видна owner').toBe(900_000)
      expect(order.receipt?.status, 'при создании заказа создаётся draft-приёмка').toBe('draft')
      expect(order.receipt?.items[0]?.qtyExpected).toBe(3)
      expect(order.history.map((entry) => entry.toStatus)).toContain('draft')
      expect(order.availableActions).toContain('confirm')

      // Корзина очищена
      const emptyCart = await json<{ items: unknown[] }>(await api.get('/cart'))
      expect(emptyCart.items, 'после оформления корзина пуста').toHaveLength(0)

      // Идемпотентность requestId: тот же заказ, не дубль
      const repeatRes = await api.post('/orders', { clientId: client.id, requestId })
      const repeat = await json<{ id: string }>(repeatRes)
      expect(repeatRes.status(), 'повтор requestId не ошибка').toBe(201)
      expect(repeat.id, 'повтор requestId возвращает тот же заказ').toBe(order.id)

      // Stale expectedVersion → 409 VERSION_CONFLICT
      const stale = await api.patch(`/orders/${order.id}/status`, {
        to: 'confirmed',
        expectedVersion: order.version + 99,
      })
      expect(stale.status(), 'устаревшая версия → 409').toBe(409)
      expect(errorCodeOf(await json(stale))).toBe('VERSION_CONFLICT')

      // Подтверждение
      const confirmRes = await api.patch(`/orders/${order.id}/status`, {
        to: 'confirmed',
        expectedVersion: order.version,
      })
      const confirmed = await json<{ status: string; version: number; availableActions: string[] }>(confirmRes)
      expect(confirmRes.status(), await confirmRes.text()).toBe(200)
      expect(confirmed.status).toBe('confirmed')
      expect(confirmed.availableActions).toContain('create_supplier_order')

      // Заказ поставщику
      const soRes = await api.post(`/orders/${order.id}/supplier-orders`, { supplierId: SUPPLIER_ID })
      expect(soRes.status(), await soRes.text()).toBe(201)
      const supplierOrder = (await json<{ supplierOrder: { id: string; status: string } }>(soRes)).supplierOrder
      expect(supplierOrder.status).toBe('draft')
      let detail = await json<{ status: string; version: number; supplierOrders: Array<{ id: string; status: string }> }>(
        await api.get(`/orders/${order.id}`),
      )
      expect(detail.status, 'после создания закупки заказ — supplier_ordered').toBe('supplier_ordered')

      // Отправка без ключей: честный blocked_external, не фиктивный успех
      const sendRes = await api.post(`/supplier-orders/${supplierOrder.id}/send`)
      const send = await json<{ status: string; errorCode?: string; errorMessage?: string; missing?: string[] }>(sendRes)
      expect(sendRes.status(), await sendRes.text()).toBe(200)
      expect(send.status, 'без ключей отправка = blocked_external').toBe('blocked_external')
      expect(Boolean(send.errorMessage), 'причина blocked_external указана').toBe(true)
      detail = await json(await api.get(`/orders/${order.id}`))
      expect(detail.supplierOrders[0]?.status).toBe('blocked_external')

      // Ручная отметка отправки
      const markRes = await api.post(`/supplier-orders/${supplierOrder.id}/mark-sent`, {
        method: 'manual',
        note: 'QA e2e: ручная отправка без API',
      })
      expect(markRes.status(), await markRes.text()).toBe(200)
      detail = await json(await api.get(`/orders/${order.id}`))
      expect(detail.supplierOrders[0]?.status, 'mark-sent переводит закупку в sent').toBe('sent')

      // Приёмка: очередь и позиции
      const receiptsQueue = await json<{ items: Array<{ id: string; orderId: string; status: string; version: number }> }>(
        await api.get('/warehouse/receipts?status=draft'),
      )
      const receiptBrief = receiptsQueue.items.find((item) => item.orderId === order.id)
      expect(receiptBrief, 'приёмка заказа есть в очереди').toBeTruthy()
      const receiptRes = await api.get(`/warehouse/receipts/${receiptBrief!.id}`)
      const receipt = await json<{
        id: string
        status: string
        version: number
        items: Array<{ id: string; orderItemId: string; qtyExpected: number; qtyReceived: number }>
      }>(receiptRes)
      expect(receipt.status).toBe('draft')
      expect(receipt.items[0]?.qtyExpected).toBe(3)

      // Приёмка больше ожидаемого → 409
      const overReceive = await api.post(`/warehouse/receipts/${receipt.id}/receive`, {
        items: [{ receiptItemId: receipt.items[0]!.id, qty: 4 }],
        expectedVersion: receipt.version,
      })
      expect(overReceive.status(), 'принять больше ожидаемого → 409').toBe(409)
      expect(errorCodeOf(await json(overReceive))).toBe('QTY_EXCEEDS_EXPECTED')

      // Частичная приёмка 1 из 3
      const partialReceiveRes = await api.post(`/warehouse/receipts/${receipt.id}/receive`, {
        items: [{ receiptItemId: receipt.items[0]!.id, qty: 1 }],
        expectedVersion: receipt.version,
      })
      const partial = await json<{
        receipt: { status: string; version: number }
        order: { id: string; status: string; version: number }
      }>(partialReceiveRes)
      expect(partialReceiveRes.status(), await partialReceiveRes.text()).toBe(200)
      expect(partial.receipt.status).toBe('partially_received')
      expect(partial.order.status, 'первая приёмка переводит заказ в received').toBe('received')

      const lotsAfterPartial = await json<{ items: Array<{ orderId: string; orderItemId: string; qtyReceived: number; qtyRemaining: number }> }>(
        await api.get('/warehouse/lots'),
      )
      const partialLots = lotsAfterPartial.items.filter((lot) => lot.orderId === order.id)
      expect(partialLots.reduce((sum, lot) => sum + lot.qtyReceived, 0), 'партия на 1 шт.').toBe(1)
      const movementsAfterPartial = await json<{ items: Array<{ kind: string; qty: number; orderId: string | null }> }>(
        await api.get('/warehouse/movements?limit=100'),
      )
      expect(
        movementsAfterPartial.items.some((m) => m.orderId === order.id && m.kind === 'receipt_in' && m.qty === 1),
        'движение receipt_in на 1 шт.',
      ).toBe(true)
      const activeReservationsPartial = psql(
        `select coalesce(sum(r.qty),0) from reservations r join order_items oi on oi.id = r.order_item_id where oi.order_id='${order.id}' and r.status='active';`,
      )
      expect(activeReservationsPartial, 'активный резерв = принятому (1)').toBe('1')

      // Доприёмка остатка 2 → ready
      const fullReceiveRes = await api.post(`/warehouse/receipts/${receipt.id}/receive`, {
        items: [{ receiptItemId: receipt.items[0]!.id, qty: 2 }],
        expectedVersion: partial.receipt.version,
      })
      const full = await json<{ receipt: { status: string }; order: { status: string } }>(fullReceiveRes)
      expect(fullReceiveRes.status(), await fullReceiveRes.text()).toBe(200)
      expect(full.receipt.status).toBe('received')
      expect(full.order.status, 'все позиции приняты → ready').toBe('ready')

      // Срез 4a: выдача разрешена только при балансе ≤ 0 — оплачиваем заказ (cash).
      const payRes = await api.post(`/orders/${order.id}/payments`, {
        method: 'cash',
        amountKopecks: order.totalRetailKopecks,
        requestId: randomUUID(),
      })
      expect(payRes.status(), await payRes.text()).toBe(201)

      // Выдача больше резерва → 409
      const overIssue = await api.post(`/orders/${order.id}/issue`, {
        items: [{ orderItemId: order.items[0]!.id, qty: 4 }],
      })
      expect(overIssue.status(), 'выдать больше резерва → 409').toBe(409)
      expect(errorCodeOf(await json(overIssue))).toBe('QTY_EXCEEDS_RESERVED')

      // Полная выдача
      const issueRes = await api.post(`/orders/${order.id}/issue`, {})
      const issued = await json<{
        status: string
        items: Array<{ id: string; issuedQty: number }>
        issues: Array<{ id: string; status: string; items: Array<{ orderItemId: string; qty: number }> }>
        availableActions: string[]
      }>(issueRes)
      expect(issueRes.status(), await issueRes.text()).toBe(200)
      expect(issued.status, 'полная выдача → issued').toBe('issued')
      expect(issued.items[0]?.issuedQty).toBe(3)
      expect(issued.issues, 'документ выдачи создан').toHaveLength(1)
      // Выдача может быть разбита по партиям: суммарно выдано 3 шт.
      const issueQty = (issued.issues[0]?.items ?? []).reduce((sum, item) => sum + item.qty, 0)
      expect(issueQty, 'в документе выдачи суммарно 3 шт.').toBe(3)
      expect(issued.availableActions).toContain('return_customer')

      const lotsAfterIssue = await json<{ items: Array<{ orderId: string; qtyRemaining: number }> }>(
        await api.get('/warehouse/lots'),
      )
      expect(
        lotsAfterIssue.items.filter((lot) => lot.orderId === order.id).reduce((sum, lot) => sum + lot.qtyRemaining, 0),
        'после выдачи остаток партий 0',
      ).toBe(0)
      const movementsAfterIssue = await json<{ items: Array<{ kind: string; qty: number; orderId: string | null }> }>(
        await api.get('/warehouse/movements?limit=100'),
      )
      const issueOutQty = movementsAfterIssue.items
        .filter((m) => m.orderId === order.id && m.kind === 'issue_out')
        .reduce((sum, m) => sum + m.qty, 0)
      expect(issueOutQty, 'движения issue_out суммарно −3 (партии по 1 и 2)').toBe(-3)
      expect(
        psql(
          `select coalesce(sum(r.qty),0) from reservations r join order_items oi on oi.id = r.order_item_id where oi.order_id='${order.id}' and r.status='active';`,
        ),
        'активных резервов после выдачи 0',
      ).toBe('0')

      // Возврат больше выданного → 409
      const overReturn = await api.post(`/orders/${order.id}/returns`, {
        items: [{ orderItemId: order.items[0]!.id, qty: 4 }],
        reason: 'QA e2e: слишком много',
      })
      expect(overReturn.status(), 'возврат больше выданного → 409').toBe(409)
      expect(errorCodeOf(await json(overReturn))).toBe('QTY_EXCEEDS_ISSUED')

      // Возврат покупателя 1 шт.
      const returnRes = await api.post(`/orders/${order.id}/returns`, {
        items: [{ orderItemId: order.items[0]!.id, qty: 1 }],
        reason: 'QA e2e: клиент вернул 1 шт.',
      })
      const returned = await json<{
        returns: Array<{ id: string; kind: string; status: string; amountKopecks: number | null }>
        items: Array<{ id: string; returnedQty: number }>
      }>(returnRes)
      expect(returnRes.status(), await returnRes.text()).toBe(200)
      expect(returned.returns, 'возврат покупателя создан').toHaveLength(1)
      expect(returned.returns[0]?.kind).toBe('customer')
      expect(returned.returns[0]?.status).toBe('completed')
      expect(returned.returns[0]?.amountKopecks, 'сумма возврата = 1 × 5000 ₽').toBe(500_000)
      expect(returned.items[0]?.returnedQty).toBe(1)

      const movementsAfterReturn = await json<{ items: Array<{ kind: string; qty: number; orderId: string | null }> }>(
        await api.get('/warehouse/movements?limit=100'),
      )
      expect(
        movementsAfterReturn.items.some((m) => m.orderId === order.id && m.kind === 'return_in' && m.qty === 1),
        'движение return_in на +1',
      ).toBe(true)

      // История статусов
      const history = await json<{ history: Array<{ toStatus: string }> }>(await api.get(`/orders/${order.id}`))
      const statuses = history.history.map((entry) => entry.toStatus)
      for (const expectedStatus of ['draft', 'confirmed', 'supplier_ordered', 'received', 'ready', 'issued']) {
        expect(statuses, `история содержит переход в ${expectedStatus}`).toContain(expectedStatus)
      }

      // ---------- UI: заказы, карточка, склад, корзина ----------
      await loginBrowser(page, ownerCredentials)
      const pageErrors: string[] = []
      const consoleErrors: string[] = []
      page.on('pageerror', (error) => pageErrors.push(String(error)))
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text())
      })

      await page.goto('/orders', { waitUntil: 'domcontentloaded' })
      // На странице может быть несколько заголовков «Заказы» (шапка страницы + карточка реестра).
      await expect(page.getByRole('heading', { name: /Заказы/i }).first()).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('body'), 'реестр показывает созданный заказ').toContainText(clientName)

      await page.goto(`/orders/${order.id}`, { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('list', { name: 'Этапы заказа' }), 'статусный stepper').toBeVisible({ timeout: 20_000 })
      await expect(page.locator('body'), 'статус «Выдан»').toContainText('Выдан')
      await expect(page.getByRole('list', { name: 'Позиции заказа' })).toBeVisible()
      await expect(page.getByRole('list', { name: 'История заказа' })).toBeVisible()
      await setTheme(page, 'light')
      await page.screenshot({ path: `${EVIDENCE_DIR}/orders-card-${width}-light.png`, fullPage: true })
      await setTheme(page, 'dark')
      await page.screenshot({ path: `${EVIDENCE_DIR}/orders-card-${width}-dark.png`, fullPage: true })

      await page.goto('/warehouse', { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('tablist', { name: 'Разделы склада' })).toBeVisible({ timeout: 20_000 })
      await page.getByRole('tab', { name: 'Остатки' }).click()
      // После полной выдачи остатков в партиях нет: допустим и список, и честное пустое состояние.
      const lotsList = page.getByRole('list', { name: 'Партии' })
      if ((await lotsList.count()) > 0) {
        await expect(lotsList).toBeVisible()
      } else {
        await expect(page.locator('body'), 'пустое состояние остатков').toContainText(/Партий нет|Остатки появятся/i)
      }
      await page.getByRole('tab', { name: 'Движения' }).click()
      await expect(page.getByRole('list', { name: 'Движения склада' })).toBeVisible()
      await setTheme(page, 'light')
      await page.screenshot({ path: `${EVIDENCE_DIR}/orders-warehouse-${width}.png`, fullPage: true })

      await page.goto('/cart', { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('heading', { name: /Корзина/i }).first()).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('body'), 'корзина пуста после оформления').toContainText(/Корзина пуста/i)

      expect(pageErrors, `page errors: ${pageErrors.join(' | ')}`).toEqual([])
      const relevantConsoleErrors = consoleErrors.filter(
        (text) => !/favicon|Failed to load resource.*(401|404)|401 \(Unauthorized\)/i.test(text),
      )
      expect(relevantConsoleErrors, `console errors: ${relevantConsoleErrors.join(' | ')}`).toEqual([])
    } finally {
      await context.dispose()
    }
  })
})

test.describe('Срез 3: security live', () => {
  test('RBAC, CSRF, маскировка закупки', async () => {
    apiOnly()
    // Готовим заказ через owner, затем проверяем роли на нём.
    const owner = await loginApi(ownerCredentials)
    expect(owner.status).toBe(200)
    const ownerApi = authed(owner.context, owner.csrfToken ?? (await csrfTokenOf(owner.context)) ?? '')
    let orderId: string | null = null
    try {
      const unique = randomUUID().slice(0, 8)
      const client = (await json<{ client: { id: string } }>(
        await ownerApi.post('/clients', { name: `QA RBAC ${unique}`, phone: '+7 000 000-00-16' }),
      )).client
      await ownerApi.post('/cart/clear')
      await ownerApi.post('/cart/items', {
        qty: 1,
        snapshot: {
          supplierId: SUPPLIER_ID,
          brand: 'BOSCH',
          article: `QA-RBAC-${unique}`,
          name: 'Позиция RBAC (QA e2e)',
          retailPriceKopecks: 100_000,
          purchasePriceKopecks: 60_000,
        },
      })
      const order = await json<{ id: string; items: Array<{ id: string }> }>(
        await ownerApi.post('/orders', { clientId: client.id, requestId: randomUUID() }),
      )
      orderId = order.id

      // CSRF: небезопасный метод без токена → 403
      const noCsrf = await owner.context.post(`${API_URL}/cart/clear`)
      expect(noCsrf.status(), 'POST без CSRF → 403').toBe(403)
      expect(errorCodeOf(await json(noCsrf))).toBe('FORBIDDEN')

      // accountant: заказы читает, склад — нет
      const accountant = await loginApi({ email: 'accountant@autoparts-demo.invalid', password: SEED_PASSWORD })
      expect(accountant.status).toBe(200)
      try {
        const accOrders = await accountant.context.get(`${API_URL}/orders?limit=5`)
        expect(accOrders.status(), 'accountant GET /orders → 200 (orders:read)').toBe(200)
        const accDetailRes = await accountant.context.get(`${API_URL}/orders/${order.id}`)
        expect(accDetailRes.status()).toBe(200)
        const accDetail = await json<{
          totalPurchaseKopecks?: number
          items: Array<{ purchasePriceKopecks?: number; marginKopecks?: number }>
        }>(accDetailRes)
        expect(accDetail.items[0]?.purchasePriceKopecks, 'accountant не видит закупку').toBeUndefined()
        expect(accDetail.items[0]?.marginKopecks, 'accountant не видит маржу').toBeUndefined()
        expect(accDetail.totalPurchaseKopecks, 'accountant не видит итог закупки').toBeUndefined()

        expect((await accountant.context.get(`${API_URL}/warehouse/lots`)).status(), 'accountant GET /warehouse/lots → 403').toBe(403)
        expect((await accountant.context.get(`${API_URL}/warehouse/receipts`)).status(), 'accountant GET /warehouse/receipts → 403').toBe(403)

        const accCsrf = accountant.csrfToken ?? (await csrfTokenOf(accountant.context)) ?? ''
        const accIssue = await accountant.context.post(`${API_URL}/orders/${order.id}/issue`, {
          data: {},
          headers: { 'x-csrf-token': accCsrf },
        })
        expect(accIssue.status(), 'accountant POST issue → 403 (нет warehouse:write)').toBe(403)
        const accCreate = await accountant.context.post(`${API_URL}/orders`, {
          data: { clientId: client.id, requestId: randomUUID() },
          headers: { 'x-csrf-token': accCsrf },
        })
        expect(accCreate.status(), 'accountant POST /orders → 403 (нет orders:write)').toBe(403)
      } finally {
        await accountant.context.dispose()
      }

      // manager: склад доступен, закупка видна
      const manager = await loginApi({ email: 'manager@autoparts-demo.invalid', password: SEED_PASSWORD })
      expect(manager.status).toBe(200)
      try {
        expect((await manager.context.get(`${API_URL}/warehouse/lots`)).status(), 'manager GET /warehouse/lots → 200').toBe(200)
        expect((await manager.context.get(`${API_URL}/warehouse/receipts`)).status(), 'manager GET /warehouse/receipts → 200').toBe(200)
        const mgrDetail = await json<{ items: Array<{ purchasePriceKopecks?: number }> }>(
          await manager.context.get(`${API_URL}/orders/${order.id}`),
        )
        expect(mgrDetail.items[0]?.purchasePriceKopecks, 'manager видит закупку (catalog:price_purchase)').toBe(60_000)
      } finally {
        await manager.context.dispose()
      }
    } finally {
      await owner.context.dispose()
    }
  })
})
