/**
 * Срез 4a — деньги заказа: оплата/возврат, баланс, контроль долга перед выдачей,
 * финансовый журнал и честные blocked_external для терминала/чека (task-27).
 *
 * Контракт: docs/contracts/finance-contract.md; план: docs/superpowers/plans/2026-11-06-phase-1-finance.md (P8).
 * Живых ключей Альфа-Банка/КОМТЕТ нет → терминал/чек только `blocked_external`, платёж остаётся
 * `pending`, баланс не меняется; ручные методы (`cash`, `bank_transfer`) → сразу `succeeded`.
 *
 * Строгий режим: E2E_SLICE4A_STRICT=1
 *   $env:E2E_OWNER_EMAIL='owner@autoparts-demo.invalid'; $env:E2E_OWNER_PASSWORD='LocalDev!2026'
 *   $env:SEED_PASSWORD='LocalDev!2026'; $env:E2E_SLICE4A_STRICT='1'
 *   pnpm exec playwright test tests/e2e/finance.spec.ts --workers=1
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

import { queryDb } from './support/db'
import { API_URL } from './support/test-data'
import { ensureCompanyExists, resolveOwnerCredentials } from './support/setup'
import { csrfTokenOf, errorCodeOf, loginApi, type Credentials } from './support/api'

const STRICT = process.env.E2E_SLICE4A_STRICT === '1'
const SEED_PASSWORD = process.env.SEED_PASSWORD ?? 'LocalDev!2026'
const EVIDENCE_DIR = resolve(process.cwd(), 'docs', 'evidence', 'acceptance')
const SUPPLIER_ID = 'rossko'

let ownerCredentials: Credentials

test.beforeAll(async () => {
  await ensureCompanyExists()
  ownerCredentials = await resolveOwnerCredentials()
})

function apiOnly(): void {
  test.skip(test.info().project.name !== '1440', 'API-сценарии среза 4a выполняются один раз (проект 1440)')
}

function skipIfNotReady(reason: string): void {
  if (!STRICT) test.skip(true, `${reason} (каркас ждёт task-23/24; строгий режим: E2E_SLICE4A_STRICT=1)`)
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

/** Нормализует ответ GET /orders/:id/payments (баланс может быть вложенным или плоским). */
function paymentsView(
  body: unknown,
  totalKopecks?: number,
): {
  payments: Array<{ id: string; status?: string; amountKopecks?: number }>
  refunds: Array<{ id: string; status?: string; amountKopecks?: number }>
  paid: number
  refunded: number
  balance: number
  paymentStatus: string
} {
  const root = (body ?? {}) as Record<string, unknown>
  const balance = (typeof root.balance === 'object' && root.balance !== null ? root.balance : root) as Record<string, unknown>
  const num = (...values: unknown[]): number | null => {
    for (const value of values) {
      if (typeof value === 'number' && Number.isFinite(value)) return value
      if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
    }
    return null
  }
  const payments = (root.payments as Array<{ id: string; status?: string; amountKopecks?: number }>) ?? []
  const refunds = (root.refunds as Array<{ id: string; status?: string; amountKopecks?: number }>) ?? []
  const succeededPaid = payments
    .filter((payment) => payment.status === 'succeeded')
    .reduce((sum, payment) => sum + (payment.amountKopecks ?? 0), 0)
  const succeededRefunded = refunds
    .filter((refund) => refund.status === 'succeeded')
    .reduce((sum, refund) => sum + (refund.amountKopecks ?? 0), 0)
  const paid = succeededPaid
  const refunded = succeededRefunded
  const serverBalance = num(balance.balanceKopecks, balance.balance, root.balanceKopecks)
  const serverStatus = String(root.paymentStatus ?? balance.paymentStatus ?? '')
  const derivedBalance = totalKopecks === undefined ? 0 : totalKopecks - paid + refunded
  let derivedStatus = 'unpaid'
  if (totalKopecks !== undefined) {
    const net = paid - refunded
    if (net === 0) derivedStatus = 'unpaid'
    else if (net === totalKopecks) derivedStatus = 'paid'
    else if (net > totalKopecks) derivedStatus = 'overpaid'
    else derivedStatus = 'partial'
  }
  return {
    payments,
    refunds,
    paid,
    refunded,
    balance: serverBalance ?? derivedBalance,
    paymentStatus: serverStatus.length > 0 ? serverStatus : derivedStatus,
  }
}

function paymentOf(body: unknown): { id: string; status?: string; amountKopecks?: number } {
  const root = (body ?? {}) as Record<string, unknown>
  return ((root.payment ?? root) as { id: string }) ?? { id: '' }
}

function refundOf(body: unknown): { id: string; status?: string; amountKopecks?: number } {
  const root = (body ?? {}) as Record<string, unknown>
  return ((root.refund ?? root) as { id: string }) ?? { id: '' }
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

/** Финансовый API ещё не реализован → skip с причиной (в строгом режиме — падение ниже). */
async function requireFinanceReady(context: APIRequestContext): Promise<void> {
  const probe = await context.get(`${API_URL}/finance/categories`)
  if (probe.status() === 404) {
    skipIfNotReady('Finance API ещё не реализован (task-23)')
  }
}

interface ReadyOrder {
  orderId: string
  orderNumber: number
  orderItemId: string
  totalKopecks: number
}

/** Готовит заказ до статуса ready: client → cart → order → confirm → supplier order → send → mark-sent → receive. */
async function createReadyOrder(api: Api, suffix: string, totalKopecks = 500_000): Promise<ReadyOrder> {
  const unique = `${suffix}-${randomUUID().slice(0, 8)}`
  const clientRes = await api.post('/clients', { name: `QA Финансы ${unique}`, phone: '+7 000 000-00-19' })
  expect(clientRes.status(), await clientRes.text()).toBe(201)
  const client = (await json<{ client: { id: string } }>(clientRes)).client

  expect((await api.post('/cart/clear')).status()).toBe(204)
  const cartRes = await api.post('/cart/items', {
    qty: 1,
    snapshot: {
      supplierId: SUPPLIER_ID,
      brand: 'BOSCH',
      article: `QA-FIN-${unique}`,
      name: 'Финансовая позиция (QA)',
      retailPriceKopecks: totalKopecks,
      purchasePriceKopecks: Math.round(totalKopecks * 0.6),
      deliveryDays: 1,
      isOriginal: true,
    },
  })
  expect(cartRes.status(), await cartRes.text()).toBe(201)

  const orderRes = await api.post('/orders', { clientId: client.id, requestId: randomUUID() })
  expect(orderRes.status(), await orderRes.text()).toBe(201)
  const order = await json<{ id: string; number: number; status: string; version: number }>(orderRes)
  expect(order.status).toBe('draft')

  const confirmRes = await api.patch(`/orders/${order.id}/status`, { to: 'confirmed', expectedVersion: order.version })
  expect(confirmRes.status(), await confirmRes.text()).toBe(200)

  const soRes = await api.post(`/orders/${order.id}/supplier-orders`, { supplierId: SUPPLIER_ID })
  expect(soRes.status(), await soRes.text()).toBe(201)
  const supplierOrder = (await json<{ supplierOrder: { id: string } }>(soRes)).supplierOrder
  expect((await api.post(`/supplier-orders/${supplierOrder.id}/send`)).status()).toBe(200)
  expect(
    (await api.post(`/supplier-orders/${supplierOrder.id}/mark-sent`, { method: 'manual', note: 'QA finance setup' })).status(),
  ).toBe(200)

  const receipts = await json<{ items: Array<{ id: string; orderId: string }> }>(
    await api.get('/warehouse/receipts?status=draft'),
  )
  const receiptBrief = receipts.items.find((item) => item.orderId === order.id)
  expect(receiptBrief, 'приёмка заказа в очереди').toBeTruthy()
  const receipt = await json<{ id: string; version: number; items: Array<{ id: string; qtyExpected: number }> }>(
    await api.get(`/warehouse/receipts/${receiptBrief!.id}`),
  )
  const receiveRes = await api.post(`/warehouse/receipts/${receipt.id}/receive`, {
    items: [{ receiptItemId: receipt.items[0]!.id, qty: receipt.items[0]!.qtyExpected }],
    expectedVersion: receipt.version,
  })
  expect(receiveRes.status(), await receiveRes.text()).toBe(200)

  const detail = await json<{ status: string; items: Array<{ id: string; qty: number }> }>(
    await api.get(`/orders/${order.id}`),
  )
  expect(detail.status, 'заказ должен быть ready').toBe('ready')
  return { orderId: order.id, orderNumber: order.number, orderItemId: detail.items[0]!.id, totalKopecks }
}

test.describe('Срез 4a: оплата, долг, выдача, возврат, журнал', () => {
  test('order → issue при долге 409 → cash → issue → refund → баланс; terminal blocked; /finance', async ({ page }) => {
    await mkdir(EVIDENCE_DIR, { recursive: true })
    const width = test.info().project.name === '390' ? 390 : 1440

    const owner = await loginApi(ownerCredentials)
    expect(owner.status).toBe(200)
    const context = owner.context
    const api = authed(context, owner.csrfToken ?? (await csrfTokenOf(context)) ?? '')

    try {
      await requireFinanceReady(context)

      // ---------- Заказ готов к выдаче, но не оплачен ----------
      const ready = await createReadyOrder(api, 'cash')

      const issueUnpaid = await api.post(`/orders/${ready.orderId}/issue`, {})
      const issueUnpaidBody = await json(issueUnpaid)
      expect(issueUnpaid.status(), 'выдача при долге → 409').toBe(409)
      expect(errorCodeOf(issueUnpaidBody), 'код ORDER_NOT_PAID').toBe('ORDER_NOT_PAID')

      let payments = paymentsView(
        await json(await api.get(`/orders/${ready.orderId}/payments`)),
        ready.totalKopecks,
      )
      expect(payments.paid, 'до оплаты paid=0').toBe(0)
      expect(payments.balance, 'баланс = сумме заказа').toBe(ready.totalKopecks)
      expect(payments.paymentStatus, 'статус unpaid').toBe('unpaid')

      // ---------- Терминальная оплата без ключей: pending + blocked_external, баланс не меняется ----------
      const terminalRes = await api.post(`/orders/${ready.orderId}/payments`, {
        method: 'terminal_card',
        amountKopecks: ready.totalKopecks,
        requestId: randomUUID(),
      })
      const terminalText = await terminalRes.text()
      expect(terminalRes.status(), terminalText).toBe(201)
      const terminalPayment = paymentOf(JSON.parse(terminalText) as unknown)
      expect(terminalPayment.status, 'терминальный платёж без ключей остаётся pending').toBe('pending')

      const terminalStatus = await json<{ status?: string; provider?: string; missing?: string[] }>(
        await api.get('/terminal/status'),
      )
      expect(terminalStatus.status, 'GET /terminal/status → blocked_external').toBe('blocked_external')
      expect(Array.isArray(terminalStatus.missing), 'missing-параметры терминала').toBe(true)

      payments = paymentsView(
        await json(await api.get(`/orders/${ready.orderId}/payments`)),
        ready.totalKopecks,
      )
      expect(payments.balance, 'blocked терминал не меняет баланс').toBe(ready.totalKopecks)
      expect(payments.paymentStatus, 'статус остаётся unpaid').toBe('unpaid')

      // ---------- Cash-оплата: succeeded + financial income entry ----------
      const cashRes = await api.post(`/orders/${ready.orderId}/payments`, {
        method: 'cash',
        amountKopecks: ready.totalKopecks,
        requestId: randomUUID(),
      })
      const cashText = await cashRes.text()
      expect(cashRes.status(), cashText).toBe(201)
      const cashPayment = paymentOf(JSON.parse(cashText) as unknown)
      expect(cashPayment.status, 'ручной cash-платёж сразу succeeded').toBe('succeeded')

      payments = paymentsView(
        await json(await api.get(`/orders/${ready.orderId}/payments`)),
        ready.totalKopecks,
      )
      expect(payments.paid, 'после cash paid = сумме').toBe(ready.totalKopecks)
      expect(payments.balance, 'баланс 0').toBe(0)
      expect(payments.paymentStatus, 'статус paid').toBe('paid')

      // ---------- Выдача после оплаты ----------
      const issueRes = await api.post(`/orders/${ready.orderId}/issue`, {})
      const issued = await json<{ status?: string }>(issueRes)
      expect(issueRes.status(), await issueRes.text()).toBe(200)
      expect(issued.status, 'после оплаты выдача успешна').toBe('issued')

      // ---------- Частичный возврат денег ----------
      const refundRequestId = randomUUID()
      const refundRes = await api.post(`/payments/${cashPayment.id}/refunds`, {
        amountKopecks: 200_000,
        requestId: refundRequestId,
        reason: 'QA частичный возврат',
      })
      const refundText = await refundRes.text()
      expect(refundRes.status(), refundText).toBe(201)
      const refund = refundOf(JSON.parse(refundText) as unknown)
      expect(refund.status, 'возврат succeeded').toBe('succeeded')

      payments = paymentsView(
        await json(await api.get(`/orders/${ready.orderId}/payments`)),
        ready.totalKopecks,
      )
      expect(payments.refunded, 'refunded = 2000 ₽').toBe(200_000)
      expect(payments.balance, 'баланс = сумма возврата').toBe(200_000)
      expect(payments.paymentStatus, 'частичный возврат → partial').toBe('partial')

      // Возврат больше оставшейся оплаты → 409
      const overRefund = await api.post(`/payments/${cashPayment.id}/refunds`, {
        amountKopecks: 400_000,
        requestId: randomUUID(),
        reason: 'QA слишком много',
      })
      expect(overRefund.status(), 'возврат больше оплаты → 409').toBe(409)

      // Идемпотентность возврата: тот же requestId → та же запись и одна строка в БД
      const repeatRefund = await api.post(`/payments/${cashPayment.id}/refunds`, {
        amountKopecks: 200_000,
        requestId: refundRequestId,
        reason: 'QA частичный возврат',
      })
      expect(repeatRefund.status(), await repeatRefund.text()).toBe(201)
      expect(refundOf(await json(repeatRefund)).id, 'повтор refund requestId → тот же возврат').toBe(refund.id)
      expect(
        psql(`select count(*) from refunds where request_id='${refundRequestId}';`),
        'в БД один возврат на requestId',
      ).toBe('1')

      // ---------- Финансовый журнал: автоматические записи + итоги + сторно ----------
      const entries = await json<{ items: Array<{ id: string; kind: string; amountKopecks: number; orderId?: string | null; reversalOfId?: string | null }> }>(
        await api.get('/finance/entries?limit=100'),
      )
      const orderEntries = entries.items.filter((entry) => entry.orderId === ready.orderId)
      expect(orderEntries.some((entry) => entry.kind === 'income' && entry.amountKopecks === ready.totalKopecks), 'income-запись по платежу').toBe(true)
      expect(orderEntries.some((entry) => entry.kind === 'refund' && entry.amountKopecks === 200_000), 'refund-запись по возврату').toBe(true)

      const summary = await json<{ income?: number; expense?: number; refunds?: number; net?: number }>(
        await api.get('/finance/summary'),
      )
      expect(summary.income ?? 0, 'итог income включает cash-платёж').toBeGreaterThanOrEqual(ready.totalKopecks)
      expect(summary.refunds ?? 0, 'итог refunds включает возврат').toBeGreaterThanOrEqual(200_000)

      // Ручная запись + однократное сторно
      const today = new Date().toISOString().slice(0, 10)
      const manualRes = await api.post('/finance/entries', {
        kind: 'expense',
        account: 'cash',
        amountKopecks: 10_000,
        occurredAt: today,
        comment: 'QA ручная запись',
      })
      const manualText = await manualRes.text()
      expect(manualRes.status(), manualText).toBe(201)
      const manualBody = JSON.parse(manualText) as { entry?: { id: string }; id?: string }
      const manualId = manualBody.entry?.id ?? manualBody.id
      expect(manualId, 'id ручной записи').toBeTruthy()

      const reverseRes = await api.post(`/finance/entries/${manualId}/reverse`, { reason: 'QA сторно' })
      expect(reverseRes.status(), await reverseRes.text()).toBe(201)
      const reverseAgain = await api.post(`/finance/entries/${manualId}/reverse`, { reason: 'QA повторное сторно' })
      expect(reverseAgain.status(), 'повторное сторно → 409').toBe(409)

      // ---------- Второй заказ: терминал блокирует, выдача по-прежнему 409 ----------
      const terminalOrder = await createReadyOrder(api, 'terminal', 300_000)
      const terminalPay2 = await api.post(`/orders/${terminalOrder.orderId}/payments`, {
        method: 'terminal_card',
        amountKopecks: terminalOrder.totalKopecks,
        requestId: randomUUID(),
      })
      expect(terminalPay2.status(), await terminalPay2.text()).toBe(201)
      const terminalPayments = paymentsView(
        await json(await api.get(`/orders/${terminalOrder.orderId}/payments`)),
        terminalOrder.totalKopecks,
      )
      expect(terminalPayments.balance, 'терминал blocked: баланс не изменился').toBe(terminalOrder.totalKopecks)
      expect(terminalPayments.paymentStatus).toBe('unpaid')
      const terminalIssue = await api.post(`/orders/${terminalOrder.orderId}/issue`, {})
      expect(terminalIssue.status(), 'выдача при неоплаченном терминале → 409').toBe(409)
      expect(errorCodeOf(await json(terminalIssue))).toBe('ORDER_NOT_PAID')

      // Фискальный контур без ключей — честный blocked_external
      const fiscalStatus = await json<{ status?: string }>(await api.get('/fiscal/status'))
      expect(fiscalStatus.status, 'GET /fiscal/status → blocked_external').toBe('blocked_external')

      // ---------- UI: карточка заказа (оплата) и /finance ----------
      await loginBrowser(page, ownerCredentials)
      const pageErrors: string[] = []
      const consoleErrors: string[] = []
      page.on('pageerror', (error) => pageErrors.push(String(error)))
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text())
      })

      await page.goto(`/orders/${ready.orderId}`, { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('body'), 'карточка заказа показывает блок оплаты').toContainText(/Оплата|Оплачено|Баланс/i)
      await setTheme(page, 'light')
      await page.screenshot({ path: `${EVIDENCE_DIR}/finance-order-payment-${width}-light.png`, fullPage: true })
      await setTheme(page, 'dark')
      await page.screenshot({ path: `${EVIDENCE_DIR}/finance-order-payment-${width}-dark.png`, fullPage: true })

      await page.goto('/finance', { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('heading', { name: /Финансы/i }).first()).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('body'), 'журнал/итоги финансов видны').toContainText(/Журнал|Итоги|Доход|Расход/i)
      await setTheme(page, 'light')
      await page.screenshot({ path: `${EVIDENCE_DIR}/finance-journal-${width}-light.png`, fullPage: true })
      await setTheme(page, 'dark')
      await page.screenshot({ path: `${EVIDENCE_DIR}/finance-journal-${width}-dark.png`, fullPage: true })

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

test.describe('Срез 4a: security live', () => {
  test('RBAC, CSRF, идемпотентность, allowDebt, повторное сторно', async () => {
    apiOnly()

    const owner = await loginApi(ownerCredentials)
    expect(owner.status).toBe(200)
    const ownerApi = authed(owner.context, owner.csrfToken ?? (await csrfTokenOf(owner.context)) ?? '')
    try {
      await requireFinanceReady(owner.context)
      const ready = await createReadyOrder(ownerApi, 'security', 400_000)

      // CSRF: платёж без x-csrf-token → 403
      const noCsrf = await owner.context.post(`${API_URL}/orders/${ready.orderId}/payments`, {
        data: { method: 'cash', amountKopecks: 400_000, requestId: randomUUID() },
      })
      expect(noCsrf.status(), 'POST payment без CSRF → 403').toBe(403)
      expect(errorCodeOf(await json(noCsrf))).toBe('FORBIDDEN')

      // Идемпотентность платежа: один requestId → одна запись
      const paymentRequestId = randomUUID()
      const pay1 = await ownerApi.post(`/orders/${ready.orderId}/payments`, {
        method: 'cash',
        amountKopecks: 400_000,
        requestId: paymentRequestId,
      })
      const pay1Text = await pay1.text()
      expect(pay1.status(), pay1Text).toBe(201)
      const paymentId = paymentOf(JSON.parse(pay1Text) as unknown).id
      const pay2 = await ownerApi.post(`/orders/${ready.orderId}/payments`, {
        method: 'cash',
        amountKopecks: 400_000,
        requestId: paymentRequestId,
      })
      expect(pay2.status(), await pay2.text()).toBe(201)
      expect(paymentOf(await json(pay2)).id, 'повтор payment requestId → тот же платёж').toBe(paymentId)
      expect(
        psql(`select count(*) from payments where request_id='${paymentRequestId}';`),
        'в БД один платёж на requestId',
      ).toBe('1')

      // accountant: orders:payment нет, finance journal write есть
      const accountant = await loginApi({ email: 'accountant@autoparts-demo.invalid', password: SEED_PASSWORD })
      expect(accountant.status).toBe(200)
      try {
        const accPayments = await accountant.context.get(`${API_URL}/orders/${ready.orderId}/payments`)
        expect(accPayments.status(), 'accountant читает платежи заказа (orders:read)').toBe(200)
        const accCsrf = accountant.csrfToken ?? (await csrfTokenOf(accountant.context)) ?? ''
        const accPay = await accountant.context.post(`${API_URL}/orders/${ready.orderId}/payments`, {
          data: { method: 'cash', amountKopecks: 100_000, requestId: randomUUID() },
          headers: { 'x-csrf-token': accCsrf },
        })
        expect(accPay.status(), 'accountant POST payment → 403 (нет orders:payment)').toBe(403)
        const accEntry = await accountant.context.post(`${API_URL}/finance/entries`, {
          data: { kind: 'income', account: 'cash', amountKopecks: 5_000, occurredAt: new Date().toISOString().slice(0, 10), comment: 'QA accountant entry' },
          headers: { 'x-csrf-token': accCsrf },
        })
        expect(accEntry.status(), 'accountant POST /finance/entries → 201 (finance:write)').toBe(201)
        const accSummary = await accountant.context.get(`${API_URL}/finance/summary`)
        expect(accSummary.status(), 'accountant GET /finance/summary → 200 (finance:read)').toBe(200)
      } finally {
        await accountant.context.dispose()
      }

      // manager: orders:payment есть, но override долга — нет
      const manager = await loginApi({ email: 'manager@autoparts-demo.invalid', password: SEED_PASSWORD })
      expect(manager.status).toBe(200)
      const secondOrder = await createReadyOrder(ownerApi, 'manager', 200_000)
      try {
        const mgrCsrf = manager.csrfToken ?? (await csrfTokenOf(manager.context)) ?? ''
        const mgrPay = await manager.context.post(`${API_URL}/orders/${secondOrder.orderId}/payments`, {
          data: { method: 'cash', amountKopecks: 50_000, requestId: randomUUID() },
          headers: { 'x-csrf-token': mgrCsrf },
        })
        expect(mgrPay.status(), 'manager POST payment → 201 (orders:payment)').toBe(201)
        const mgrIssueDebt = await manager.context.post(`${API_URL}/orders/${secondOrder.orderId}/issue`, {
          data: { allowDebt: true, reason: 'QA manager override' },
          headers: { 'x-csrf-token': mgrCsrf },
        })
        expect(mgrIssueDebt.status(), 'manager не может выдать с долгом даже с allowDebt → 403').toBe(403)
        expect(errorCodeOf(await json(mgrIssueDebt))).toBe('FORBIDDEN')
      } finally {
        await manager.context.dispose()
      }

      // owner: явная выдача с задолженностью → успех + аудит
      const ownerIssueDebt = await ownerApi.post(`/orders/${secondOrder.orderId}/issue`, {
        allowDebt: true,
        reason: 'QA owner: клиент оплатит позже',
      })
      expect(ownerIssueDebt.status(), await ownerIssueDebt.text()).toBe(200)
      expect((await json<{ status?: string }>(ownerIssueDebt)).status).toBe('issued')
      expect(
        Number(psql("select count(*) from audit_log where action='order.issued_with_debt';")),
        'аудит order.issued_with_debt',
      ).toBeGreaterThanOrEqual(1)

      // Повторное сторно записи (ещё раз, отдельная запись) → 409
      const manual = await ownerApi.post('/finance/entries', {
        kind: 'income',
        account: 'cash',
        amountKopecks: 7_000,
        occurredAt: new Date().toISOString().slice(0, 10),
        comment: 'QA reversal security',
      })
      const manualText = await manual.text()
      expect(manual.status(), manualText).toBe(201)
      const manualBody = JSON.parse(manualText) as { entry?: { id: string }; id?: string }
      const manualId = manualBody.entry?.id ?? manualBody.id
      expect((await ownerApi.post(`/finance/entries/${manualId}/reverse`, { reason: 'QA 1' })).status()).toBe(201)
      expect((await ownerApi.post(`/finance/entries/${manualId}/reverse`, { reason: 'QA 2' })).status(), 'повторное сторно → 409').toBe(409)
      // Исходная запись не изменилась: она всё ещё kind=income, не reversal
      expect(Number(psql(`select count(*) from financial_entries where id='${manualId}' and kind='income';`))).toBe(1)
      void paymentId
    } finally {
      await owner.context.dispose()
    }
  })
})
