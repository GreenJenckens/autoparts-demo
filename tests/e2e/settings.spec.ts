/**
 * Срез 5 — настройки, сотрудники, аудит, справка, отчёты (task S7).
 *
 * Контракт: docs/contracts/settings-audit-contract.md (§3–§6).
 * План: docs/superpowers/plans/2026-11-06-phase-1-settings.md (S7).
 *
 * Сценарии (проекты 390/1440):
 *   1. Компания: expectedVersion, 409/403/400, UI-конфликт и успешное сохранение.
 *   2. Профиль: имя, email только с паролем, занятый email, отзыв чужих сессий.
 *   3. Сессии: список, отзыв чужой, текущая → 400, чужой id → 404.
 *   4. Приглашение/сброс: UI-приглашение, принятие, 2 вкладки менеджера, 403 аудита,
 *      сброс пароля, одноразовость токенов, деактивация.
 *   5. Аудит: события, фильтры, курсор без дублей, чтение не пишет, менеджер 403.
 *   6. Обзор: реальные счётчики и их изменение после заказа, 10 blockedExternal.
 *   7. Отчёты: продажа по дате выдачи, возврат отдельной строкой, CSV BOM/;/имя,
 *      формула в тексте, отрицательное число без префикса, прибыль только владельцу.
 *   8. API-ключи: однократный показ, публичный DTO без банка, отзыв → 401, повтор → 404.
 *   9. UI 390/1440: вкладки по правам, справка, отсутствие overflow и console/page errors.
 *
 * Строгий режим (по аналогии с срезами 4a/4b; playwright.config его не читает):
 *   $env:E2E_OWNER_EMAIL='owner@autoparts-demo.invalid'; $env:E2E_OWNER_PASSWORD='LocalDev!2026'
 *   $env:SEED_PASSWORD='LocalDev!2026'; $env:E2E_SLICE5_STRICT='1'
 *   pnpm exec playwright test tests/e2e/settings.spec.ts --workers=1
 *
 * ВАЖНО: сценарии пишут в общую dev-БД. Запускать с --workers=1, чтобы проекты
 * 390/1440 не конкурировали за версию компании, курсор аудита и отчётные даты.
 * API-тесты среза 5 выполняются один раз (проект 1440); UI-сценарии — на обеих ширинах.
 */
import {
  expect,
  request as apiRequest,
  test,
  type APIRequestContext,
  type APIResponse,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { queryDb } from './support/db'
import { API_URL } from './support/test-data'
import { ensureCompanyExists } from './support/setup'
import { csrfTokenOf, errorCodeOf, loginApi, type Credentials } from './support/api'

const STRICT = process.env.E2E_SLICE5_STRICT === '1'
const SEED_PASSWORD = process.env.SEED_PASSWORD ?? 'LocalDev!2026'
const EVIDENCE_DIR = resolve(process.cwd(), 'docs', 'evidence', 'acceptance')
const SUPPLIER_ID = 'rossko'

const OWNER: Credentials = {
  email: process.env.E2E_OWNER_EMAIL ?? 'owner@autoparts-demo.invalid',
  password: process.env.E2E_OWNER_PASSWORD ?? SEED_PASSWORD,
}
const MANAGER: Credentials = {
  email: process.env.E2E_MANAGER_EMAIL ?? 'manager@autoparts-demo.invalid',
  password: process.env.E2E_MANAGER_PASSWORD ?? SEED_PASSWORD,
}
const ACCOUNTANT: Credentials = {
  email: process.env.E2E_ACCOUNTANT_EMAIL ?? 'accountant@autoparts-demo.invalid',
  password: process.env.E2E_ACCOUNTANT_PASSWORD ?? SEED_PASSWORD,
}

// Сценарии с приглашениями/сбросом и rate limit входа могут ждать окно 60 c.
test.describe.configure({ timeout: 180_000 })

/** Ожидаемые сетевые 401/403/409 не считаются ошибкой консоли (контракт §6 п.11). */
const EXPECTED_CONSOLE_ERROR = /Failed to load resource.*(?:401|403|409)|status of (?:401|403|409)/i

type StoredState = Awaited<ReturnType<APIRequestContext['storageState']>>

interface ApiClient {
  context: APIRequestContext
  csrf: string
  get: (path: string) => Promise<APIResponse>
  post: (path: string, data?: unknown) => Promise<APIResponse>
  patch: (path: string, data?: unknown) => Promise<APIResponse>
  delete: (path: string) => Promise<APIResponse>
}

interface CompanyDto {
  id: string
  name: string
  legalForm: 'ooo' | 'ip'
  fullName: string | null
  inn: string | null
  kpp: string | null
  ogrn: string | null
  ogrnip: string | null
  legalAddress: string | null
  actualAddress: string | null
  phone: string | null
  email: string | null
  website: string | null
  bankName: string | null
  bankBik: string | null
  bankAccount: string | null
  bankCorrAccount: string | null
  signatoryName: string | null
  signatoryTitle: string | null
  timezone: string
  version: number
  updatedAt: string
}

interface OverviewDto {
  generatedAt: string
  timezone: string
  orders: { total: number; byStatus: Record<string, number>; active: number }
  clients: { total: number }
  warehouse: { lotsWithStock: number; remainingQty: number }
  receipts: { awaiting: number }
  documents: { last7Days: number }
  finance: {
    todayIncomeKopecks: number
    todayExpenseKopecks: number
    todayRefundKopecks: number
    ordersWithDebt: number
  } | null
  suppliers: { ready: number; blockedExternal: number; error: number }
}

interface SalesRowDto {
  key: string
  label: string
  salesQty: number
  salesKopecks: number
  returnsQty: number
  returnsKopecks: number
  netKopecks: number
}

interface SalesReportDto {
  from: string
  to: string
  groupBy: 'day' | 'brand' | 'client'
  rows: SalesRowDto[]
  totals: {
    salesQty: number
    salesKopecks: number
    returnsQty: number
    returnsKopecks: number
    netKopecks: number
  }
  ordersCount: number
  truncated: boolean
}

interface ProfitReportDto {
  from: string
  to: string
  salesKopecks: number
  returnsKopecks: number
  returnedFromPreviousPeriodsKopecks: number
  returnsQty: number
  revenueKopecks: number
  costKopecks: number
  grossMarginKopecks: number
  unknownCostQty: number
  partial: boolean
  cashFlow: { incomeKopecks: number; expenseKopecks: number; refundKopecks: number; netKopecks: number }
  byDay: Array<{
    date: string
    salesKopecks: number
    returnsKopecks: number
    revenueKopecks: number
    costKopecks: number
    grossMarginKopecks: number
    netCashKopecks: number
  }>
  notes: string[]
}

interface AuditItem {
  id: string
  createdAt: string
  action: string
  entity: string
  entityId: string | null
  actor: { id: string; name: string; email: string } | null
  metadata: Record<string, unknown>
}

interface AuditPage {
  items: AuditItem[]
  nextCursor: string | null
}

interface PageWatch {
  pageErrors: string[]
  consoleErrors: string[]
  assertClean: (label?: string) => void
}

let ownerState: StoredState
let managerState: StoredState | null = null
let ownerUserId = ''

test.beforeAll(async () => {
  test.setTimeout(180_000)
  await ensureCompanyExists()

  const ownerLogin = await loginWithRetry(OWNER)
  expect(ownerLogin.status, `вход владельца ${OWNER.email}: ${JSON.stringify(ownerLogin.body)}`).toBe(200)
  ownerState = await ownerLogin.context.storageState()
  const ownerMe = await ownerLogin.context.get(`${API_URL}/auth/me`)
  expect(ownerMe.status(), 'GET /auth/me владельца').toBe(200)
  const ownerMeBody = (await ownerMe.json()) as { user?: { id?: string } }
  ownerUserId = ownerMeBody.user?.id ?? ''
  expect(ownerUserId, 'id владельца').not.toBe('')
  await ownerLogin.context.dispose()

  const managerLogin = await loginWithRetry(MANAGER)
  if (managerLogin.status === 200) {
    managerState = await managerLogin.context.storageState()
    await managerLogin.context.dispose()
  } else {
    await managerLogin.context.dispose()
    if (STRICT) {
      throw new Error(`seed-менеджер ${MANAGER.email} недоступен: ${JSON.stringify(managerLogin.body)}; выполните pnpm db:seed`)
    }
  }
})

function apiOnly(): void {
  test.skip(test.info().project.name !== '1440', 'API/сквозной сценарий среза 5 выполняется один раз (проект 1440)')
}

function requireManager(): StoredState {
  expect(managerState, 'seed-менеджер недоступен: выполните pnpm db:seed (dev-only)').not.toBeNull()
  return managerState as StoredState
}

let lastLoginAt = 0

/**
 * Вход с паузами: /auth/login ограничен 10 запросами/мин на IP.
 * 6.5 c между запросами держат темп ниже лимита; при 429 ждём полное окно.
 */
async function loginWithRetry(credentials: Credentials, attempts = 3): Promise<Awaited<ReturnType<typeof loginApi>>> {
  let last: Awaited<ReturnType<typeof loginApi>> | undefined

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const sinceLast = Date.now() - lastLoginAt
    if (sinceLast < 6_500) {
      await delay(6_500 - sinceLast)
    }
    lastLoginAt = Date.now()

    last = await loginApi(credentials)

    if (last.status !== 429) {
      return last
    }

    await last.context.dispose()

    if (attempt < attempts - 1) {
      // Окно rate limit — 1 минута; не выдаём 429 за успех и не ломаем сценарий.
      await delay(65_000)
    }
  }

  return last as Awaited<ReturnType<typeof loginApi>>
}

async function authedApi(state: StoredState): Promise<ApiClient> {
  const context = await apiRequest.newContext({ storageState: state })
  const csrf = (await csrfTokenOf(context)) ?? ''
  const headers = { 'x-csrf-token': csrf }

  return {
    context,
    csrf,
    get: (path) => context.get(`${API_URL}${path}`),
    post: (path, data) => context.post(`${API_URL}${path}`, { data, headers }),
    patch: (path, data) => context.patch(`${API_URL}${path}`, { data, headers }),
    delete: (path) => context.delete(`${API_URL}${path}`, { headers }),
  }
}

async function expectJson<T = Record<string, unknown>>(
  response: APIResponse,
  expectedStatus: number,
  label: string,
): Promise<T> {
  const text = await response.text()
  expect(response.status(), `${label}: ${text}`).toBe(expectedStatus)

  return (text.length === 0 ? {} : JSON.parse(text)) as T
}

async function expectStatus(response: APIResponse, expectedStatus: number, label: string): Promise<string> {
  const text = await response.text()
  expect(response.status(), `${label}: ${text}`).toBe(expectedStatus)

  return text
}

function watchPage(page: Page): PageWatch {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text())
    }
  })

  return {
    pageErrors,
    consoleErrors,
    assertClean(label = '') {
      expect(pageErrors, `${label} page errors: ${pageErrors.join(' | ')}`).toEqual([])
      const relevant = consoleErrors.filter(
        (text) => !EXPECTED_CONSOLE_ERROR.test(text) && !/favicon/i.test(text),
      )
      expect(relevant, `${label} console errors: ${relevant.join(' | ')}`).toEqual([])
    },
  }
}

async function attachState(page: Page, state: StoredState): Promise<void> {
  await page.context().addCookies(state.cookies)
}

async function gotoApp(page: Page, path: string): Promise<void> {
  const response = await page.goto(path, { waitUntil: 'domcontentloaded' })
  expect(response?.status() ?? 0, `GET ${path}`).toBeLessThan(400)
  await expect(page.locator('main:visible').first(), `${path}: main`).toBeVisible({ timeout: 20_000 })
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow, `горизонтальное переполнение ${page.url()}`).toBeLessThanOrEqual(1)
}

function psql(sql: string): string {
  // honors DATABASE_URL (isolated autopartsdemo_e2e); no docker exec.
  return queryDb(sql)
}

function demoCityDate(offsetDays = 0): string {
  const date = new Date(Date.now() + offsetDays * 86_400_000)
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Etc/GMT-6',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const part = (type: string): string => parts.find((entry) => entry.type === type)?.value ?? ''

  return `${part('year')}-${part('month')}-${part('day')}`
}

function reportDateLabel(date: string): string {
  const [year, month, day] = date.split('-')

  return `${day}.${month}.${year}`
}

function uniqueEmail(prefix: string): string {
  return `qa.settings.${prefix}.${test.info().project.name}.${randomUUID().slice(0, 8)}@autoparts-demo.invalid`
}

async function inviteUser(
  owner: ApiClient,
  email: string,
  role: 'manager' | 'accountant' | 'owner' = 'manager',
): Promise<{ userId: string; inviteToken: string }> {
  const body = await expectJson<{ user: { id: string }; inviteToken: string }>(
    await owner.post('/staff/invites', { email, role }),
    201,
    `POST /staff/invites (${email})`,
  )

  return { userId: body.user.id, inviteToken: body.inviteToken }
}

async function acceptInvite(
  inviteToken: string,
  name: string,
  password: string,
): Promise<{ context: APIRequestContext; state: StoredState; csrf: string; userId: string }> {
  const context = await apiRequest.newContext()
  const response = await context.post(`${API_URL}/auth/invite/accept`, {
    data: { token: inviteToken, name, password },
  })
  const body = await expectJson<{ user: { id: string; email: string } }>(
    response,
    200,
    'POST /auth/invite/accept',
  )
  const state = await context.storageState()
  const csrf = (await csrfTokenOf(context)) ?? ''

  return { context, state, csrf, userId: body.user.id }
}

interface ReadyOrder {
  orderId: string
  orderNumber: number
  orderItemId: string
  clientId: string
  totalKopecks: number
}

/** Заказ до статуса ready: client → cart → order → confirm → supplier order → receive. */
async function createReadyOrder(
  api: ApiClient,
  options: { clientName: string; totalKopecks: number; purchaseKopecks: number },
): Promise<ReadyOrder> {
  const clientBody = await expectJson<{ client: { id: string } }>(
    await api.post('/clients', { name: options.clientName, phone: '+7 000 000-00-26' }),
    201,
    'POST /clients',
  )
  await expectStatus(await api.post('/cart/clear'), 204, 'POST /cart/clear')

  const cartBody = await expectJson<{ id: string }>(
    await api.post('/cart/items', {
      qty: 1,
      snapshot: {
        supplierId: SUPPLIER_ID,
        brand: 'BOSCH',
        article: `QA-S5-${randomUUID().slice(0, 8)}`,
        name: 'Позиция приёмки среза 5 (QA)',
        retailPriceKopecks: options.totalKopecks,
        purchasePriceKopecks: options.purchaseKopecks,
        deliveryDays: 1,
        isOriginal: true,
      },
    }),
    201,
    'POST /cart/items',
  )
  void cartBody

  const order = await expectJson<{ id: string; number: number; status: string; version: number }>(
    await api.post('/orders', { clientId: clientBody.client.id, requestId: randomUUID() }),
    201,
    'POST /orders',
  )
  expect(order.status, 'новый заказ — draft').toBe('draft')

  const confirmed = await expectJson<{ version: number }>(
    await api.patch(`/orders/${order.id}/status`, { to: 'confirmed', expectedVersion: order.version }),
    200,
    'PATCH /orders/:id/status → confirmed',
  )

  const supplierOrder = await expectJson<{ supplierOrder: { id: string } }>(
    await api.post(`/orders/${order.id}/supplier-orders`, { supplierId: SUPPLIER_ID }),
    201,
    'POST /orders/:id/supplier-orders',
  )
  await expectStatus(await api.post(`/supplier-orders/${supplierOrder.supplierOrder.id}/send`), 200, 'supplier send')
  await expectStatus(
    await api.post(`/supplier-orders/${supplierOrder.supplierOrder.id}/mark-sent`, {
      method: 'manual',
      note: 'QA срез 5: приёмка',
    }),
    200,
    'supplier mark-sent',
  )

  const receipts = await expectJson<{ items: Array<{ id: string; orderId: string }> }>(
    await api.get('/warehouse/receipts?status=draft'),
    200,
    'GET /warehouse/receipts',
  )
  const receiptBrief = receipts.items.find((item) => item.orderId === order.id)
  expect(receiptBrief, 'приёмка заказа в очереди').toBeTruthy()

  const receipt = await expectJson<{ id: string; version: number; items: Array<{ id: string; qtyExpected: number }> }>(
    await api.get(`/warehouse/receipts/${receiptBrief?.id ?? ''}`),
    200,
    'GET /warehouse/receipts/:id',
  )
  const firstReceiptItem = receipt.items[0]
  expect(firstReceiptItem, 'позиция приёмки').toBeTruthy()

  await expectStatus(
    await api.post(`/warehouse/receipts/${receipt.id}/receive`, {
      items: [{ receiptItemId: firstReceiptItem?.id ?? '', qty: firstReceiptItem?.qtyExpected ?? 1 }],
      expectedVersion: receipt.version,
    }),
    200,
    'POST /warehouse/receipts/:id/receive',
  )

  const detail = await expectJson<{ status: string; items: Array<{ id: string; qty: number }> }>(
    await api.get(`/orders/${order.id}`),
    200,
    'GET /orders/:id после приёмки',
  )
  expect(detail.status, 'заказ должен быть ready').toBe('ready')
  const firstItem = detail.items[0]
  expect(firstItem, 'позиция заказа').toBeTruthy()
  void confirmed

  return {
    orderId: order.id,
    orderNumber: order.number,
    orderItemId: firstItem?.id ?? '',
    clientId: clientBody.client.id,
    totalKopecks: options.totalKopecks,
  }
}

async function createDraftOrder(
  api: ApiClient,
  options: { clientName: string; totalKopecks: number; purchaseKopecks: number },
): Promise<{ orderId: string; clientId: string }> {
  const clientBody = await expectJson<{ client: { id: string } }>(
    await api.post('/clients', { name: options.clientName, phone: '+7 000 000-00-27' }),
    201,
    'POST /clients (draft)',
  )
  await expectStatus(await api.post('/cart/clear'), 204, 'POST /cart/clear (draft)')
  await expectStatus(
    await api.post('/cart/items', {
      qty: 1,
      snapshot: {
        supplierId: SUPPLIER_ID,
        brand: 'BOSCH',
        article: `QA-S5-DRAFT-${randomUUID().slice(0, 8)}`,
        name: 'Авансовая позиция среза 5 (QA)',
        retailPriceKopecks: options.totalKopecks,
        purchasePriceKopecks: options.purchaseKopecks,
        deliveryDays: 1,
        isOriginal: true,
      },
    }),
    201,
    'POST /cart/items (draft)',
  )
  const order = await expectJson<{ id: string }>(
    await api.post('/orders', { clientId: clientBody.client.id, requestId: randomUUID() }),
    201,
    'POST /orders (draft)',
  )

  return { orderId: order.id, clientId: clientBody.client.id }
}

test.describe('Срез 5: приёмка', () => {
  test.describe.configure({ timeout: 180_000 })

  test('company: expectedVersion, 409/403/400 и конфликт версии в UI', async ({ page }) => {
    apiOnly()
    await mkdir(EVIDENCE_DIR, { recursive: true })

    const owner = await authedApi(ownerState)
    const manager = await authedApi(requireManager())
    let accountant: ApiClient | null = null

    try {
      const before = await expectJson<{ company: CompanyDto }>(
        await owner.get('/company'),
        200,
        'GET /company',
      )
      const company = before.company
      const version = company.version

      const noVersionBody = await expectJson<{ error?: { code?: string } }>(
        await owner.patch('/company', { phone: '+7 000 000-00-13' }),
        400,
        'PATCH /company без expectedVersion',
      )
      expect(errorCodeOf(noVersionBody), 'PATCH без expectedVersion → VALIDATION_ERROR').toBe('VALIDATION_ERROR')

      const managerBody = await expectJson<{ error?: { code?: string } }>(
        await manager.patch('/company', { expectedVersion: version, phone: '+7 000 000-00-14' }),
        403,
        'manager PATCH /company',
      )
      expect(errorCodeOf(managerBody), 'manager PATCH /company → FORBIDDEN').toBe('FORBIDDEN')

      const accountantLogin = await loginWithRetry(ACCOUNTANT)
      if (accountantLogin.status === 200) {
        accountant = await authedApi(await accountantLogin.context.storageState())
        await accountantLogin.context.dispose()
        const accountantBody = await expectJson<{ error?: { code?: string } }>(
          await accountant.patch('/company', { expectedVersion: version, phone: '+7 000 000-00-15' }),
          403,
          'accountant PATCH /company',
        )
        expect(errorCodeOf(accountantBody), 'accountant PATCH /company → FORBIDDEN').toBe('FORBIDDEN')
      } else {
        await accountantLogin.context.dispose()
        if (STRICT) {
          throw new Error(`seed-бухгалтер недоступен: ${JSON.stringify(accountantLogin.body)}; выполните pnpm db:seed`)
        }
        test.info().annotations.push({
          type: 'limitation',
          description: 'seed-бухгалтер недоступен: проверка 403 accountant пропущена',
        })
      }

      const mismatchBody = await expectJson<{ error?: { code?: string } }>(
        await owner.patch('/company', {
          expectedVersion: version,
          legalForm: 'ip',
          inn: '1234567890',
        }),
        400,
        'PATCH /company ИНН ИП из 10 цифр',
      )
      expect(errorCodeOf(mismatchBody), 'ИНН/форма несовместимы → VALIDATION_ERROR').toBe('VALIDATION_ERROR')

      // UI загружает версию V, затем конкурентный PATCH через API делает V+1.
      await attachState(page, ownerState)
      const watch = watchPage(page)
      await gotoApp(page, '/settings?tab=company')
      await expect(page.getByRole('heading', { name: 'Настройки' }).first()).toBeVisible()
      await expect(page.getByText(`версия ${version}`, { exact: true })).toBeVisible({ timeout: 20_000 })
      await page.locator('#company-phone').fill('+7 000 000-00-16')

      const concurrent = await expectJson<{ company: CompanyDto }>(
        await owner.patch('/company', {
          expectedVersion: version,
          phone: `+7 900 222-${String(Date.now() % 100000).padStart(5, '0')}`,
        }),
        200,
        'конкурентный PATCH /company',
      )
      expect(concurrent.company.version, 'конкурентный PATCH повышает версию').toBe(version + 1)

      await page.getByRole('button', { name: 'Сохранить изменения' }).click()
      await expect(page.getByText('Версия реквизитов устарела'), 'конфликт версии виден в UI').toBeVisible({
        timeout: 15_000,
      })
      await expect(page.getByRole('button', { name: 'Обновить данные' }).first()).toBeVisible()
      await page.screenshot({
        path: `${EVIDENCE_DIR}/settings-company-conflict-1440-light.png`,
        fullPage: true,
      })

      await page.getByRole('button', { name: 'Обновить данные' }).first().click()
      await expect(page.getByText(`версия ${version + 1}`, { exact: true })).toBeVisible({ timeout: 15_000 })

      const address = `QA адрес ${randomUUID().slice(0, 8)}`
      await page.locator('#company-legalAddress').fill(address)
      await page.getByRole('button', { name: 'Сохранить изменения' }).click()
      const notice = page.getByRole('status').filter({ hasText: 'Реквизиты сохранены' })
      await expect(notice).toBeVisible({ timeout: 15_000 })
      await expect(notice).toContainText(`Новая версия: ${version + 2}`)

      const after = await expectJson<{ company: CompanyDto }>(
        await owner.get('/company'),
        200,
        'GET /company после сохранения',
      )
      expect(after.company.version, 'UI сохранил и повысил версию').toBe(version + 2)
      expect(after.company.legalAddress, 'адрес сохранён').toBe(address)

      const staleBody = await expectJson<{ error?: { code?: string } }>(
        await owner.patch('/company', { expectedVersion: version, phone: '+7 000 000-00-22' }),
        409,
        'устаревший PATCH /company',
      )
      expect(errorCodeOf(staleBody), 'устаревшая версия → VERSION_CONFLICT').toBe('VERSION_CONFLICT')

      const audit = await expectJson<AuditPage>(
        await owner.get(`/audit?action=company.updated&entityId=${company.id}&limit=50`),
        200,
        'GET /audit company.updated',
      )
      const updatedEvent = audit.items.find((item) => {
        const changed = item.metadata['changed']

        return Array.isArray(changed) && changed.includes('legalAddress')
      })
      expect(updatedEvent, 'аудит company.updated с changed=[legalAddress]').toBeTruthy()

      await page.screenshot({
        path: `${EVIDENCE_DIR}/settings-company-saved-1440-light.png`,
        fullPage: true,
      })
      watch.assertClean('company')
    } finally {
      await owner.context.dispose()
      await manager.context.dispose()
      if (accountant) await accountant.context.dispose()
    }
  })

  test('profile: имя, email только с паролем, занятый email, отзыв чужих сессий', async ({ page }) => {
    const email = uniqueEmail('profile')
    const password = 'Qa-Profile-Pass-12345'
    const newEmail = email.replace('@autoparts-demo.invalid', '.new@autoparts-demo.invalid')
    const owner = await authedApi(ownerState)
    const user = await acceptInvite(
      (await inviteUser(owner, email, 'manager')).inviteToken,
      'QA Профиль',
      password,
    )
    const sessionB = await loginWithRetry({ email, password })
    expect(sessionB.status, `вторая сессия профиля: ${JSON.stringify(sessionB.body)}`).toBe(200)
    let sessionC: Awaited<ReturnType<typeof loginApi>> | null = null

    try {
      await attachState(page, user.state)
      const watch = watchPage(page)
      await gotoApp(page, '/settings?tab=profile')
      await expect(page.locator('#profile-name')).toHaveValue('QA Профиль')

      await page.locator('#profile-name').fill('QA Профиль Обновлён')
      await page.getByRole('button', { name: 'Сохранить профиль' }).click()
      await expect(page.getByRole('status').filter({ hasText: 'Имя сохранено' })).toBeVisible({
        timeout: 15_000,
      })
      expect(
        (await sessionB.context.get(`${API_URL}/auth/me`)).status(),
        'смена имени отзывает другую сессию',
      ).toBe(401)

      const noPasswordBody = await expectJson<{ error?: { code?: string } }>(
        await user.context.patch(
          `${API_URL}/auth/profile`,
          { data: { email: newEmail }, headers: { 'x-csrf-token': user.csrf } },
        ),
        400,
        'PATCH /auth/profile email без пароля',
      )
      expect(errorCodeOf(noPasswordBody), 'email без currentPassword → VALIDATION_ERROR').toBe('VALIDATION_ERROR')

      const wrongPassword = await user.context.patch(
        `${API_URL}/auth/profile`,
        { data: { email: newEmail, currentPassword: 'wrong-password-12345' }, headers: { 'x-csrf-token': user.csrf } },
      )
      expect(wrongPassword.status(), 'неверный текущий пароль → 401').toBe(401)

      const busyBody = await expectJson<{ error?: { code?: string } }>(
        await user.context.patch(
          `${API_URL}/auth/profile`,
          { data: { email: MANAGER.email, currentPassword: password }, headers: { 'x-csrf-token': user.csrf } },
        ),
        409,
        'PATCH /auth/profile занятый email',
      )
      expect(errorCodeOf(busyBody), 'занятый email → CONFLICT').toBe('CONFLICT')

      sessionC = await loginWithRetry({ email, password })
      expect(sessionC.status, 'третья сессия профиля').toBe(200)

      await page.locator('#profile-email').fill(newEmail)
      await page.locator('#profile-current-password').fill(password)
      await page.getByRole('button', { name: 'Сохранить профиль' }).click()
      const emailNotice = page.getByRole('status').filter({ hasText: 'Email изменён' })
      await expect(emailNotice).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('#profile-email')).toHaveValue(newEmail)

      expect(
        (await sessionC.context.get(`${API_URL}/auth/me`)).status(),
        'смена email отзывает третью сессию',
      ).toBe(401)
      expect(
        (await user.context.get(`${API_URL}/auth/me`)).status(),
        'текущая сессия после смены email работает',
      ).toBe(200)

      await page.screenshot({
        path: `${EVIDENCE_DIR}/settings-profile-${test.info().project.name}-light.png`,
        fullPage: true,
      })
      watch.assertClean('profile')
    } finally {
      await owner.context.dispose()
      await user.context.dispose()
      await sessionB.context.dispose()
      if (sessionC) await sessionC.context.dispose()
    }
  })

  test('sessions: список, отзыв чужой через UI, текущая 400, чужой id 404', async ({ page }) => {
    const email = uniqueEmail('sessions')
    const password = 'Qa-Sessions-Pass-12345'
    const owner = await authedApi(ownerState)
    const user = await acceptInvite(
      (await inviteUser(owner, email, 'manager')).inviteToken,
      'QA Сессии',
      password,
    )
    const sessionB = await loginWithRetry({ email, password })
    expect(sessionB.status, 'вторая сессия').toBe(200)

    try {
      const sessions = await expectJson<{ items: Array<{ id: string; current: boolean }> }>(
        await user.context.get(`${API_URL}/auth/sessions`),
        200,
        'GET /auth/sessions',
      )
      expect(sessions.items, 'две активные сессии').toHaveLength(2)
      const current = sessions.items.find((item) => item.current)
      const other = sessions.items.find((item) => !item.current)
      expect(current, 'текущая сессия помечена').toBeTruthy()
      expect(other, 'вторая сессия есть').toBeTruthy()

      await attachState(page, user.state)
      const watch = watchPage(page)
      await gotoApp(page, '/settings?tab=sessions')
      const list = page.getByRole('list', { name: 'Список активных сессий' })
      await expect(list).toBeVisible({ timeout: 20_000 })
      await expect.poll(async () => list.locator('li').count(), { timeout: 20_000 }).toBe(2)
      const currentRow = list.locator('li').filter({ hasText: 'текущая' })
      await expect(currentRow).toHaveCount(1)
      await expect(currentRow).toContainText('нельзя отозвать')
      const otherRow = list.locator('li').filter({ hasNotText: 'текущая' }).first()
      await otherRow.getByRole('button', { name: 'Завершить' }).click()
      await expect(page.getByRole('status').filter({ hasText: 'завершена' })).toBeVisible({ timeout: 15_000 })
      expect(
        (await sessionB.context.get(`${API_URL}/auth/me`)).status(),
        'отозванная сессия получает 401',
      ).toBe(401)

      const deleteCurrent = await user.context.delete(
        `${API_URL}/auth/sessions/${current?.id ?? ''}`,
        { headers: { 'x-csrf-token': user.csrf } },
      )
      const currentBody = await expectJson<{ error?: { code?: string } }>(
        deleteCurrent,
        400,
        'DELETE текущей сессии',
      )
      expect(errorCodeOf(currentBody), 'текущая сессия → VALIDATION_ERROR').toBe('VALIDATION_ERROR')

      const deleteForeign = await user.context.delete(
        `${API_URL}/auth/sessions/${randomUUID()}`,
        { headers: { 'x-csrf-token': user.csrf } },
      )
      const foreignBody = await expectJson<{ error?: { code?: string } }>(
        deleteForeign,
        404,
        'DELETE чужой сессии',
      )
      expect(errorCodeOf(foreignBody), 'чужой id → NOT_FOUND').toBe('NOT_FOUND')

      const after = await expectJson<{ items: unknown[] }>(
        await user.context.get(`${API_URL}/auth/sessions`),
        200,
        'GET /auth/sessions после отзыва',
      )
      expect(after.items, 'осталась одна сессия').toHaveLength(1)
      watch.assertClean('sessions')
    } finally {
      await owner.context.dispose()
      await user.context.dispose()
      await sessionB.context.dispose()
    }
  })

  test('staff: приглашение UI → вход менеджера → сброс пароля → деактивация', async ({ page, browser }) => {
    apiOnly()
    await mkdir(EVIDENCE_DIR, { recursive: true })

    const owner = await authedApi(ownerState)
    const email = uniqueEmail('staff')
    const oldPassword = 'Qa-Staff-Old-Pass-12345'
    const newPassword = 'Qa-Staff-New-Pass-12345'
    const managerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const managerPage = await managerContext.newPage()
    const managerWatch = watchPage(managerPage)
    let resetContext: BrowserContext | null = null

    try {
      await attachState(page, ownerState)
      const ownerWatch = watchPage(page)
      await gotoApp(page, '/staff')
      await expect(page.getByRole('heading', { name: 'Сотрудники' }).first()).toBeVisible()

      await page.getByRole('button', { name: 'Пригласить' }).click()
      const inviteDialog = page.getByRole('dialog')
      await expect(inviteDialog).toContainText('Пригласить сотрудника')
      await inviteDialog.locator('#invite-email').fill(email)
      await inviteDialog.locator('#invite-role').selectOption('manager')
      await inviteDialog.getByRole('button', { name: 'Создать приглашение' }).click()

      const linkDialog = page.getByRole('dialog')
      await expect(linkDialog).toContainText('Ссылка приглашения')
      const inviteUrl = (await linkDialog.locator('code').first().innerText()).trim()
      expect(inviteUrl, 'ссылка приглашения').toContain('/invite/')
      const inviteToken = decodeURIComponent(new URL(inviteUrl).pathname.split('/invite/')[1] ?? '')
      expect(inviteToken.length, 'токен приглашения не пуст').toBeGreaterThan(10)
      await page.screenshot({
        path: `${EVIDENCE_DIR}/settings-invite-link-1440-light.png`,
        fullPage: true,
      })
      await linkDialog.getByRole('button', { name: 'Готово' }).click()
      await expect(linkDialog).toBeHidden()
      await expect(page.getByText(inviteToken)).toHaveCount(0)

      // Приглашённый без пароля не может войти.
      const invitedLogin = await loginWithRetry({ email, password: oldPassword })
      expect(invitedLogin.status, 'приглашённый до принятия → 401').toBe(401)
      await invitedLogin.context.dispose()

      await managerPage.goto(inviteUrl, { waitUntil: 'domcontentloaded' })
      await expect(managerPage.locator('#invite-name')).toBeVisible({ timeout: 20_000 })
      await managerPage.locator('#invite-name').fill('QA Менеджер Среза 5')
      await managerPage.locator('#invite-password').fill(oldPassword)
      await managerPage.locator('#invite-password-confirm').fill(oldPassword)
      await managerPage.getByRole('button', { name: 'Активировать аккаунт' }).click()
      await expect(managerPage, 'после принятия приглашения не /invite').not.toHaveURL(/\/invite\//, {
        timeout: 20_000,
      })
      await expect(managerPage.getByRole('heading', { name: 'Смена' }).first()).toBeVisible({ timeout: 20_000 })

      // После принятия приглашения вход по заданному паролю действительно возможен.
      const managerPasswordLogin = await loginWithRetry({ email, password: oldPassword })
      expect(
        managerPasswordLogin.status,
        `вход менеджера после принятия приглашения: ${JSON.stringify(managerPasswordLogin.body)}`,
      ).toBe(200)
      await managerPasswordLogin.context.dispose()

      await managerPage.goto('/settings', { waitUntil: 'domcontentloaded' })
      await expect(managerPage.getByRole('heading', { name: 'Настройки' }).first()).toBeVisible()
      const managerTabs = managerPage.getByRole('tab')
      await expect(managerTabs).toHaveCount(3)
      await expect(managerTabs).toHaveText(['Профиль', 'Сессии', 'Безопасность'])

      const managerAudit = await managerContext.request.get(`${API_URL}/audit`)
      expect(managerAudit.status(), 'manager GET /audit → 403').toBe(403)

      await managerPage.goto('/reports', { waitUntil: 'domcontentloaded' })
      await expect(managerPage.getByRole('heading', { name: 'Отчёты' }).first()).toBeVisible()
      await expect(
        managerPage.getByRole('tablist', { name: 'Отчёты' }).getByRole('tab'),
        'менеджер видит только «Продажи»',
      ).toHaveText(['Продажи'])

      await managerPage.goto('/audit', { waitUntil: 'domcontentloaded' })
      await expect(managerPage.getByText('Нет доступа к разделу')).toBeVisible()
      await managerPage.screenshot({
        path: `${EVIDENCE_DIR}/settings-manager-tabs-1440-light.png`,
        fullPage: true,
      })

      // Владелец обновляет список и выдаёт ссылку сброса уже активному сотруднику.
      await page.reload({ waitUntil: 'domcontentloaded' })
      const staffList = page.getByRole('list', { name: 'Список сотрудников' })
      const staffRow = staffList.locator('li').filter({ hasText: email })
      await expect(staffRow).toContainText('активен', { timeout: 20_000 })
      await staffRow.getByRole('button', { name: 'Ссылка сброса' }).click()

      const resetDialog = page.getByRole('dialog')
      await expect(resetDialog).toContainText('Ссылка сброса пароля')
      const resetUrl = (await resetDialog.locator('code').first().innerText()).trim()
      expect(resetUrl, 'ссылка сброса').toContain('/reset/')
      const resetToken = decodeURIComponent(new URL(resetUrl).pathname.split('/reset/')[1] ?? '')
      await resetDialog.getByRole('button', { name: 'Готово' }).click()

      const managerStateBeforeReset = await managerContext.storageState()
      await managerContext.close()

      resetContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const resetPage = await resetContext.newPage()
      await resetPage.goto(resetUrl, { waitUntil: 'domcontentloaded' })
      await expect(resetPage.locator('#reset-password')).toBeVisible({ timeout: 20_000 })
      await resetPage.locator('#reset-password').fill(newPassword)
      await resetPage.locator('#reset-password-confirm').fill(newPassword)
      await resetPage.getByRole('button', { name: 'Сохранить пароль' }).click()
      await expect(resetPage, 'после сброса — экран входа').toHaveURL(/\/login$/, { timeout: 20_000 })

      const oldLogin = await loginWithRetry({ email, password: oldPassword })
      expect(oldLogin.status, 'старый пароль после сброса → 401').toBe(401)
      await oldLogin.context.dispose()

      const newLogin = await loginWithRetry({ email, password: newPassword })
      expect(newLogin.status, `новый пароль после сброса: ${JSON.stringify(newLogin.body)}`).toBe(200)
      await newLogin.context.dispose()

      const oldSessionApi = await apiRequest.newContext({ storageState: managerStateBeforeReset })
      expect(
        (await oldSessionApi.get(`${API_URL}/auth/me`)).status(),
        'старая сессия после сброса → 401',
      ).toBe(401)
      await oldSessionApi.dispose()

      const reuseReset = await apiRequest.newContext()
      const reuseResetBody = await expectJson<{ error?: { code?: string } }>(
        await reuseReset.post(`${API_URL}/auth/password-reset`, {
          data: { token: resetToken, newPassword: 'Qa-Reuse-Pass-12345' },
        }),
        400,
        'повторный POST /auth/password-reset',
      )
      expect(errorCodeOf(reuseResetBody), 'повторный reset-токен → RESET_INVALID').toBe('RESET_INVALID')
      await reuseReset.dispose()

      const foreignReset = await apiRequest.newContext()
      const foreignResetBody = await expectJson<{ error?: { code?: string } }>(
        await foreignReset.post(`${API_URL}/auth/password-reset`, {
          data: { token: randomUUID(), newPassword: 'Qa-Foreign-Pass-12345' },
        }),
        400,
        'неизвестный reset-токен',
      )
      expect(errorCodeOf(foreignResetBody), 'чужой reset-токен → RESET_INVALID').toBe('RESET_INVALID')
      await foreignReset.dispose()

      const reuseInvite = await apiRequest.newContext()
      const reuseInviteBody = await expectJson<{ error?: { code?: string } }>(
        await reuseInvite.post(`${API_URL}/auth/invite/accept`, {
          data: { token: inviteToken, name: 'Повтор', password: 'Qa-Reuse-Pass-12345' },
        }),
        400,
        'повторный POST /auth/invite/accept',
      )
      expect(errorCodeOf(reuseInviteBody), 'повторный invite-токен → INVITE_INVALID').toBe('INVITE_INVALID')
      await reuseInvite.dispose()

      // Деактивация через UI: после неё вход новым паролем тоже 401.
      await page.reload({ waitUntil: 'domcontentloaded' })
      const activeRow = page.getByRole('list', { name: 'Список сотрудников' }).locator('li').filter({ hasText: email })
      await expect(activeRow).toContainText('активен', { timeout: 20_000 })
      await activeRow.getByRole('button', { name: 'Деактивировать' }).click()
      const deactivateDialog = page.getByRole('dialog')
      await expect(deactivateDialog).toContainText('Деактивировать сотрудника')
      await deactivateDialog.getByRole('button', { name: 'Деактивировать' }).click()
      await expect(page.getByRole('status').filter({ hasText: 'деактивирован' })).toBeVisible({ timeout: 15_000 })

      const deactivatedLogin = await loginWithRetry({ email, password: newPassword })
      expect(deactivatedLogin.status, 'деактивированный → 401').toBe(401)
      await deactivatedLogin.context.dispose()

      const staffAudit = await expectJson<AuditPage>(
        await owner.get('/audit?action=staff.deactivated&limit=50'),
        200,
        'GET /audit staff.deactivated',
      )
      expect(
        staffAudit.items.some((item) => item.metadata['email'] === email),
        'аудит staff.deactivated содержит email',
      ).toBe(true)

      ownerWatch.assertClean('staff owner')
      managerWatch.assertClean('staff manager')
    } finally {
      await owner.context.dispose()
      await managerContext.close().catch(() => undefined)
      if (resetContext) await resetContext.close().catch(() => undefined)
    }
  })

  test('audit: события, фильтры, курсор без дублей, чтение не пишет, manager 403', async ({ page }) => {
    apiOnly()

    const owner = await authedApi(ownerState)
    const manager = await authedApi(requireManager())

    try {
      const company = await expectJson<{ company: CompanyDto }>(await owner.get('/company'), 200, 'GET /company')
      const companyPatch = await owner.patch('/company', {
        expectedVersion: company.company.version,
        phone: `+7 900 ${String(randomInt(100, 999))}-${String(randomInt(10, 99))}-${String(randomInt(10, 99))}`,
      })
      await expectStatus(companyPatch, 200, 'PATCH /company для аудита')

      const invited = await inviteUser(owner, uniqueEmail('audit'), 'accountant')
      const createdKey = await expectJson<{ apiKey: { id: string; name: string } }>(
        await owner.post('/settings/api-keys', { name: `QA audit key ${randomUUID().slice(0, 8)}` }),
        201,
        'POST /settings/api-keys для аудита',
      )

      const managerForbidden = await expectJson<{ error?: { code?: string } }>(
        await manager.get('/audit'),
        403,
        'manager GET /audit',
      )
      expect(errorCodeOf(managerForbidden), 'manager /audit → FORBIDDEN').toBe('FORBIDDEN')

      const accountantLogin = await loginWithRetry(ACCOUNTANT)
      expect(
        accountantLogin.status,
        `вход бухгалтера для проверки /audit: ${JSON.stringify(accountantLogin.body)}`,
      ).toBe(200)
      const accountant = await authedApi(await accountantLogin.context.storageState())
      await accountantLogin.context.dispose()
      try {
        const accountantForbidden = await expectJson<{ error?: { code?: string } }>(
          await accountant.get('/audit'),
          403,
          'accountant GET /audit',
        )
        expect(errorCodeOf(accountantForbidden), 'accountant /audit → FORBIDDEN').toBe('FORBIDDEN')
      } finally {
        await accountant.context.dispose()
      }

      const byAction = await expectJson<AuditPage>(
        await owner.get(`/audit?action=api_key.created&entityId=${createdKey.apiKey.id}&limit=50`),
        200,
        'GET /audit action=api_key.created',
      )
      expect(byAction.items, 'одно событие api_key.created').toHaveLength(1)
      expect(byAction.items[0]?.action).toBe('api_key.created')
      expect(byAction.items[0]?.actor?.id).toBe(ownerUserId)

      const byEntity = await expectJson<AuditPage>(
        await owner.get(`/audit?entity=user&entityId=${invited.userId}&limit=50`),
        200,
        'GET /audit entity=user',
      )
      expect(
        byEntity.items.some((item) => item.action === 'staff.invited'),
        'событие staff.invited по сотруднику',
      ).toBe(true)

      const byActor = await expectJson<AuditPage>(
        await owner.get(`/audit?actorUserId=${ownerUserId}&limit=5`),
        200,
        'GET /audit actorUserId',
      )
      expect(byActor.items.length).toBeGreaterThan(0)
      expect(byActor.items.every((item) => item.actor?.id === ownerUserId), 'все события — владельца').toBe(true)

      const today = demoCityDate(0)
      const todayPage = await expectJson<AuditPage>(
        await owner.get(`/audit?from=${today}&to=${today}&limit=5`),
        200,
        'GET /audit from/to сегодня',
      )
      expect(todayPage.items.length, 'события за сегодня есть').toBeGreaterThan(0)

      const unknownActor = await expectJson<AuditPage>(
        await owner.get(`/audit?actorUserId=${randomUUID()}`),
        200,
        'GET /audit несуществующий actor',
      )
      expect(unknownActor.items, 'несуществующий actor → пустой список').toHaveLength(0)
      expect(unknownActor.nextCursor, 'nextCursor пуст').toBeNull()

      const keyBefore = await expectJson<AuditPage>(
        await owner.get(`/audit?entityId=${createdKey.apiKey.id}&limit=50`),
        200,
        'GET /audit entityId до пагинации',
      )

      const ids: string[] = []
      let cursor: string | null = null
      let pages = 0

      do {
        const query = `/audit?limit=7${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`
        const pageBody = await expectJson<AuditPage>(await owner.get(query), 200, `GET /audit cursor page ${pages + 1}`)
        ids.push(...pageBody.items.map((item) => item.id))
        cursor = pageBody.nextCursor
        pages += 1
        expect(pages, 'курсор не зациклился').toBeLessThan(1_000)
      } while (cursor !== null)

      expect(ids.length, 'курсор вернул достаточно записей').toBeGreaterThanOrEqual(6)
      expect(new Set(ids).size, 'курсор не дублирует записи').toBe(ids.length)

      const keyAfter = await expectJson<AuditPage>(
        await owner.get(`/audit?entityId=${createdKey.apiKey.id}&limit=50`),
        200,
        'GET /audit entityId после пагинации',
      )
      expect(
        keyAfter.items.map((item) => item.id),
        'чтение аудита не создаёт записей',
      ).toEqual(keyBefore.items.map((item) => item.id))

      await attachState(page, ownerState)
      const watch = watchPage(page)
      await gotoApp(page, '/audit')
      await expect(page.getByRole('heading', { name: 'Журнал', level: 1 }).first()).toBeVisible()
      const events = page.getByRole('list', { name: 'События аудита' }).locator('li.aud2-event')
      await expect(events.first()).toBeVisible({ timeout: 20_000 })

      await page.locator('#audit-action').selectOption('company.updated')
      await expect(page).toHaveURL(/action=company\.updated/, { timeout: 15_000 })
      const event = events.filter({ has: page.getByText('company.updated', { exact: true }) }).first()
      const details = event.getByRole('button', { name: 'Показать данные события', exact: true })
      await expect(details).toHaveAttribute('aria-expanded', 'false')
      await details.click()
      await expect(event.getByRole('button', { name: 'Скрыть данные события', exact: true }))
        .toHaveAttribute('aria-expanded', 'true')
      await expect(event.getByText('Изменённые поля', { exact: true })).toBeVisible()

      await page.screenshot({
        path: `${EVIDENCE_DIR}/settings-audit-1440-light.png`,
        fullPage: true,
      })
      watch.assertClean('audit')
    } finally {
      await owner.context.dispose()
      await manager.context.dispose()
    }
  })

  test('overview: реальные счётчики меняются после заказа, поставщики 10 blockedExternal', async ({ page }) => {
    apiOnly()

    const owner = await authedApi(ownerState)
    const manager = await authedApi(requireManager())

    try {
      const before = await expectJson<OverviewDto>(await owner.get('/overview'), 200, 'GET /overview до заказа')
      const client = await expectJson<{ client: { id: string } }>(
        await owner.post('/clients', { name: `QA Обзор ${randomUUID().slice(0, 8)}`, phone: '+7 000 000-00-28' }),
        201,
        'POST /clients для обзора',
      )
      await expectStatus(await owner.post('/cart/clear'), 204, 'POST /cart/clear для обзора')
      await expectStatus(
        await owner.post('/cart/items', {
          qty: 1,
          snapshot: {
            supplierId: SUPPLIER_ID,
            brand: 'BOSCH',
            article: `QA-S5-OVERVIEW-${randomUUID().slice(0, 8)}`,
            name: 'Позиция обзора (QA)',
            retailPriceKopecks: 120_000,
            purchasePriceKopecks: 70_000,
            deliveryDays: 1,
            isOriginal: true,
          },
        }),
        201,
        'POST /cart/items для обзора',
      )
      const order = await expectJson<{ id: string }>(
        await owner.post('/orders', { clientId: client.client.id, requestId: randomUUID() }),
        201,
        'POST /orders для обзора',
      )
      expect(order.id).toBeTruthy()

      const incomeBefore = before.finance?.todayIncomeKopecks ?? 0
      await expectStatus(
        await owner.post(`/orders/${order.id}/payments`, {
          method: 'cash',
          amountKopecks: 120_000,
          requestId: randomUUID(),
        }),
        201,
        'POST payment для обзора',
      )

      const after = await expectJson<OverviewDto>(await owner.get('/overview'), 200, 'GET /overview после заказа')
      expect(after.finance?.todayIncomeKopecks, 'оплата увеличивает ДДС за сегодня').toBe(incomeBefore + 120_000)
      expect(after.orders.total, 'заказов стало на 1 больше').toBe(before.orders.total + 1)
      expect(after.orders.active, 'активных заказов на 1 больше').toBe(before.orders.active + 1)
      expect(after.clients.total, 'клиентов на 1 больше').toBe(before.clients.total + 1)
      expect(after.orders.byStatus['draft'] ?? 0, 'draft +1').toBe((before.orders.byStatus['draft'] ?? 0) + 1)
      expect(after.suppliers, 'без ключей — 10 blockedExternal').toEqual({
        ready: 0,
        blockedExternal: 10,
        error: 0,
      })
      expect(after.finance, 'owner видит finance').not.toBeNull()

      const managerOverview = await expectJson<OverviewDto>(await manager.get('/overview'), 200, 'manager GET /overview')
      expect(managerOverview.suppliers.blockedExternal, 'manager тоже видит 10 blockedExternal').toBe(10)
      // Срез 7: у менеджера нет finance:read — сводка компании не отдаётся.
      expect(managerOverview.finance, 'manager без finance:read: finance = null').toBeNull()

      await attachState(page, ownerState)
      const watch = watchPage(page)
      await gotoApp(page, '/')
      await expect(page.getByRole('heading', { name: 'Смена' }).first()).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Счётчики компании' })).toBeVisible({ timeout: 20_000 })

      const stats = page.getByRole('region', { name: 'Счётчики компании', exact: true })
      const cards = stats.locator('.shift-v2-stat')
      const ordersCard = cards.filter({ has: page.getByText('Заказы', { exact: true }) })
      await expect(ordersCard.locator('.shift-v2-stat__number')).toHaveText(String(after.orders.total))
      await expect(ordersCard.getByText(`в работе: ${after.orders.active}`, { exact: true })).toBeVisible()

      const clientsCard = cards.filter({ has: page.getByText('Клиенты', { exact: true }) })
      await expect(clientsCard.locator('.shift-v2-stat__number')).toHaveText(String(after.clients.total))
      const suppliers = page.getByRole('region', { name: 'Поставщики', exact: true })
      await expect(suppliers.getByText('готовы 0 из 10', { exact: true })).toBeVisible()

      await page.screenshot({
        path: `${EVIDENCE_DIR}/settings-overview-1440-light.png`,
        fullPage: true,
      })
      watch.assertClean('overview')
    } finally {
      await owner.context.dispose()
      await manager.context.dispose()
    }
  })

  test('reports: даты событий, CSV BOM/;/имя/формула, отрицательные числа, прибыль owner-only', async ({ page }) => {
    apiOnly()
    await mkdir(EVIDENCE_DIR, { recursive: true })

    const owner = await authedApi(ownerState)
    const manager = await authedApi(requireManager())
    const suffix = randomUUID().slice(0, 8)
    const clientName = `=QA;CSV ${suffix}`
    // Фиксированные прошлые даты: продажа — на дату выдачи, возврат — на следующую.
    // Повторные прогоны добавляют строки, но не переносят продажу и не делают итог положительным.
    const baseDate = '2025-12-15'
    const returnDate = '2025-12-16'
    const periodLabel = reportDateLabel(returnDate)
    let orderId = ''

    try {
      const ready = await createReadyOrder(owner, {
        clientName,
        totalKopecks: 500_000,
        purchaseKopecks: 300_000,
      })
      orderId = ready.orderId

      await expectStatus(
        await owner.post(`/orders/${ready.orderId}/payments`, {
          method: 'cash',
          amountKopecks: ready.totalKopecks,
          requestId: randomUUID(),
        }),
        201,
        'POST payment для отчёта',
      )
      const issued = await expectJson<{ status: string }>(
        await owner.post(`/orders/${ready.orderId}/issue`, {}),
        200,
        'POST issue для отчёта',
      )
      expect(issued.status, 'заказ выдан').toBe('issued')

      await expectStatus(
        await owner.post(`/orders/${ready.orderId}/returns`, {
          items: [{ orderItemId: ready.orderItemId, qty: 1 }],
          reason: 'QA срез 5: возврат для CSV',
        }),
        200,
        'POST customer return',
      )

      // Переносим события в изолированные прошлые даты: продажа — на дату выдачи,
      // возврат — на дату возврата. Так отчёт не зависит от данных других прогонов.
      const issueUpdate = psql(
        `update issues set created_at = '${baseDate} 12:00:00+06' where order_id = '${orderId}';`,
      )
      expect(issueUpdate, 'issue перенесён на дату выдачи').toBe('UPDATE 1')
      const returnUpdate = psql(
        `update returns set created_at = '${returnDate} 12:00:00+06' where order_id = '${orderId}';`,
      )
      expect(returnUpdate, 'return перенесён на дату возврата').toBe('UPDATE 1')

      const report = await expectJson<SalesReportDto>(
        await owner.get(`/reports/sales?from=${baseDate}&to=${returnDate}&groupBy=day`),
        200,
        'GET /reports/sales',
      )
      const saleRow = report.rows.find((row) => row.key === baseDate)
      const returnRow = report.rows.find((row) => row.key === returnDate)
      expect(saleRow, 'строка продажи на дату выдачи').toBeTruthy()
      expect(saleRow?.salesQty ?? 0, 'продано 1 шт').toBeGreaterThanOrEqual(1)
      expect(saleRow?.salesKopecks ?? 0, 'продажи ≥ 5000 ₽').toBeGreaterThanOrEqual(500_000)
      expect(returnRow, 'строка возврата на дату возврата').toBeTruthy()
      expect(returnRow?.returnsQty ?? 0, 'возвращено 1 шт').toBeGreaterThanOrEqual(1)
      expect(returnRow?.returnsKopecks ?? 0, 'возвраты ≥ 5000 ₽').toBeGreaterThanOrEqual(500_000)
      expect(returnRow?.netKopecks ?? 0, 'возврат — отрицательная строка').toBeLessThanOrEqual(-500_000)
      expect(report.totals.netKopecks, 'итог = продажи − возвраты').toBe(
        report.totals.salesKopecks - report.totals.returnsKopecks,
      )
      expect(report.ordersCount, 'в периоде один выданный заказ').toBeGreaterThanOrEqual(1)
      expect(report.truncated, 'две строки не усечены').toBe(false)

      const exportClient = await owner.get(
        `/reports/sales/export?from=${baseDate}&to=${returnDate}&groupBy=client`,
      )
      expect(exportClient.status(), 'CSV export status').toBe(200)
      const exportHeaders = exportClient.headers()
      expect(exportHeaders['content-type']).toContain('text/csv; charset=utf-8')
      expect(exportHeaders['content-disposition']).toContain(
        `filename="sales-${baseDate}-${returnDate}.csv"`,
      )
      const exportBuffer = await exportClient.body()
      expect([...exportBuffer.subarray(0, 3)], 'UTF-8 BOM').toEqual([0xef, 0xbb, 0xbf])
      const exportText = exportBuffer.toString('utf8')
      const exportLines = exportText.split(/\r?\n/)
      expect(exportLines[0], 'русский заголовок CSV').toBe(
        '\uFEFFПериод;Группа;Продано, шт;Продажи, ₽;Возвраты, шт;Возвраты, ₽;Итог, ₽',
      )
      expect(exportText, 'разделитель ;').toContain(';')
      expect(exportText, 'формула в текстовом поле экранирована').toContain(`"'${clientName}"`)

      const exportReturnOnly = await owner.get(
        `/reports/sales/export?from=${returnDate}&to=${returnDate}&groupBy=day`,
      )
      expect(exportReturnOnly.status(), 'CSV export только возврат').toBe(200)
      const returnOnlyText = (await exportReturnOnly.body()).toString('utf8')
      const returnLine = returnOnlyText.split(/\r?\n/).find((line) => line.includes(periodLabel))
      expect(returnLine, 'строка возврата в CSV').toBeTruthy()
      const numericFields = (returnLine ?? '').split(';')
      const netField = numericFields[numericFields.length - 1] ?? ''
      expect(netField, 'числовой отрицательный итог без префикса').toMatch(/^-\d+,\d{2}$/)
      expect(netField.startsWith("'"), 'к числу не добавлен апостроф').toBe(false)

      const exportAudit = await expectJson<AuditPage>(
        await owner.get('/audit?action=report.exported&limit=50'),
        200,
        'GET /audit report.exported',
      )
      expect(
        exportAudit.items.some(
          (item) =>
            item.metadata['report'] === 'sales' &&
            item.metadata['from'] === baseDate &&
            item.metadata['to'] === returnDate,
        ),
        'аудит report.exported с периодом',
      ).toBe(true)

      const profit = await expectJson<ProfitReportDto>(
        await owner.get(`/reports/profit?from=${baseDate}&to=${returnDate}`),
        200,
        'GET /reports/profit',
      )
      // Срез 7 (A04): продажи и возвраты показываются отдельно, итог — после возвратов.
      // Выдача и возврат в одном периоде, поэтому revenue/cost — чистые за период,
      // а валовая картина проверяется по дням событий.
      expect(profit.salesKopecks, 'продажи по выдаче ≥ 5000 ₽').toBeGreaterThanOrEqual(500_000)
      expect(profit.returnsKopecks, 'возврат покупателя ≥ 5000 ₽').toBeGreaterThanOrEqual(500_000)
      expect(profit.revenueKopecks, 'итог после возвратов = продажи − возвраты').toBe(
        profit.salesKopecks - profit.returnsKopecks,
      )
      expect(profit.grossMarginKopecks, 'маржа = итог − себестоимость').toBe(
        profit.revenueKopecks - profit.costKopecks,
      )
      expect(profit.returnedFromPreviousPeriodsKopecks, 'возврат в том же периоде — не прошлый').toBe(0)

      const profitSaleDay = profit.byDay.find((day) => day.date === baseDate)
      expect(profitSaleDay, 'день продажи в byDay').toBeTruthy()
      expect(profitSaleDay?.salesKopecks ?? 0, 'продажи дня ≥ 5000 ₽').toBeGreaterThanOrEqual(500_000)
      expect(profitSaleDay?.costKopecks ?? 0, 'себестоимость дня ≥ 3000 ₽').toBeGreaterThanOrEqual(300_000)

      const profitReturnDay = profit.byDay.find((day) => day.date === returnDate)
      expect(profitReturnDay, 'день возврата в byDay').toBeTruthy()
      expect(profitReturnDay?.returnsKopecks ?? 0, 'возвраты дня ≥ 5000 ₽').toBeGreaterThanOrEqual(500_000)
      expect(profitReturnDay?.revenueKopecks ?? 0, 'итог дня возврата отрицательный').toBeLessThanOrEqual(-500_000)

      expect(profit.cashFlow.netKopecks, 'ДДС не вычитает себестоимость повторно').toBe(
        profit.cashFlow.incomeKopecks - profit.cashFlow.expenseKopecks - profit.cashFlow.refundKopecks,
      )

      const managerProfit = await expectJson<{ error?: { code?: string } }>(
        await manager.get(`/reports/profit?from=${baseDate}&to=${returnDate}`),
        403,
        'manager GET /reports/profit',
      )
      expect(errorCodeOf(managerProfit), 'прибыль только владельцу → FORBIDDEN').toBe('FORBIDDEN')

      // Аванс по черновику: ДДС меняется, выручка — нет.
      const today = demoCityDate(0)
      const profitTodayBefore = await expectJson<ProfitReportDto>(
        await owner.get(`/reports/profit?from=${today}&to=${today}`),
        200,
        'GET /reports/profit сегодня до аванса',
      )
      const advance = await createDraftOrder(owner, {
        clientName: `QA Аванс ${suffix}`,
        totalKopecks: 100_000,
        purchaseKopecks: 60_000,
      })
      await expectStatus(
        await owner.post(`/orders/${advance.orderId}/payments`, {
          method: 'cash',
          amountKopecks: 100_000,
          requestId: randomUUID(),
        }),
        201,
        'POST авансовый платёж',
      )
      const profitTodayAfter = await expectJson<ProfitReportDto>(
        await owner.get(`/reports/profit?from=${today}&to=${today}`),
        200,
        'GET /reports/profit сегодня после аванса',
      )
      expect(profitTodayAfter.revenueKopecks, 'аванс не создаёт выручку').toBe(profitTodayBefore.revenueKopecks)
      expect(
        profitTodayAfter.cashFlow.incomeKopecks,
        'аванс увеличивает ДДС на 1000 ₽',
      ).toBe(profitTodayBefore.cashFlow.incomeKopecks + 100_000)

      // UI: отчёт продаж, группировка по клиенту, скачивание CSV, вкладка прибыли.
      await attachState(page, ownerState)
      const watch = watchPage(page)
      await gotoApp(
        page,
        `/reports?tab=sales&preset=custom&from=${baseDate}&to=${returnDate}&groupBy=client`,
      )
      await expect(page.getByRole('heading', { name: 'Отчёты' }).first()).toBeVisible()
      await expect(page.getByText(clientName)).toBeVisible({ timeout: 20_000 })
      await expect(page.getByRole('table')).toContainText('Итого')

      const downloadPromise = page.waitForEvent('download')
      await page.getByRole('button', { name: 'Скачать CSV' }).click()
      const download = await downloadPromise
      expect(download.suggestedFilename(), 'имя CSV-файла').toBe(
        `sales-${baseDate}-${returnDate}.csv`,
      )
      const downloadPath = await download.path()
      expect(downloadPath, 'CSV скачан').toBeTruthy()
      const downloaded = await readFile(downloadPath as string)
      expect([...downloaded.subarray(0, 3)], 'BOM в скачанном CSV').toEqual([0xef, 0xbb, 0xbf])
      expect(downloaded.toString('utf8'), 'экранированная формула в скачанном CSV').toContain(
        `"'${clientName}"`,
      )
      await expect(page.getByRole('status').filter({ hasText: 'CSV сформирован сервером' })).toBeVisible({
        timeout: 15_000,
      })
      await page.screenshot({
        path: `${EVIDENCE_DIR}/settings-reports-sales-1440-light.png`,
        fullPage: true,
      })

      await gotoApp(
        page,
        `/reports?tab=profit&preset=custom&from=${baseDate}&to=${returnDate}`,
      )
      // Срез 7 (A04): «Итог после возвратов» вместо валовой выручки, ДДС — отдельным блоком.
      await expect(page.getByText('Прибыль после возвратов')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByText('Возвраты', { exact: true })).toBeVisible()
      await expect(page.getByText('Итог после возвратов', { exact: true })).toBeVisible()
      await expect(page.getByText('Себестоимость', { exact: true })).toBeVisible()
      await expect(page.getByText('Маржа', { exact: true })).toBeVisible()
      await expect(page.getByText('Движение денег', { exact: true })).toBeVisible()
      await expect(page.getByText('Чистый ДДС', { exact: true })).toBeVisible()
      await page.screenshot({
        path: `${EVIDENCE_DIR}/settings-reports-profit-1440-light.png`,
        fullPage: true,
      })
      watch.assertClean('reports')
    } finally {
      await owner.context.dispose()
      await manager.context.dispose()
    }
  })

  test('api keys: однократный показ, публичный DTO без банка, отзыв 401, повтор 404', async ({ page }) => {
    apiOnly()
    await mkdir(EVIDENCE_DIR, { recursive: true })

    const owner = await authedApi(ownerState)
    const manager = await authedApi(requireManager())
    const publicContext = await apiRequest.newContext()
    const keyName = `QA ключ ${randomUUID().slice(0, 8)}`

    try {
      await attachState(page, ownerState)
      const watch = watchPage(page)
      await gotoApp(page, '/settings?tab=api-keys')
      await expect(page.getByText('Публичный API компании')).toBeVisible({ timeout: 20_000 })

      await page.locator('#api-key-name').fill(keyName)
      await page.getByRole('button', { name: 'Создать ключ' }).click()
      const createdBlock = page
        .getByText(`Ключ «${keyName}» создан`, { exact: true })
        .locator('..')
      await expect(createdBlock).toBeVisible({ timeout: 15_000 })
      const rawKey = (await createdBlock.locator('code').first().innerText()).trim()
      expect(rawKey, 'формат сырого ключа').toMatch(/^pa_[0-9a-f]{8}_[0-9a-f]{32}$/)
      await page.screenshot({
        path: `${EVIDENCE_DIR}/settings-api-key-created-1440-light.png`,
        fullPage: true,
      })

      await createdBlock.getByRole('button', { name: 'Скрыть' }).click()
      await expect(page.getByText(rawKey)).toHaveCount(0)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await expect(page.getByText('Публичный API компании')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByText(rawKey)).toHaveCount(0)

      const list = await expectJson<{
        items: Array<{
          id: string
          name: string
          prefix: string
          scopes: string[]
          lastUsedAt: string | null
          revokedAt: string | null
        }>
      }>(await owner.get('/settings/api-keys'), 200, 'GET /settings/api-keys')
      const metadata = list.items.find((item) => item.name === keyName)
      expect(metadata, 'ключ в списке').toBeTruthy()
      expect(metadata?.prefix, 'префикс = первые 8 hex').toBe(rawKey.split('_')[1])
      expect(metadata?.scopes, 'scope company:read').toEqual(['company:read'])
      expect(metadata, 'сырой ключ не отдаётся в списке').not.toHaveProperty('key')
      expect(metadata, 'хэш не отдаётся в списке').not.toHaveProperty('keyHash')

      const expectedHash = createHash('sha256').update(rawKey).digest('hex')
      expect(
        psql(`select key_hash from api_keys where id = '${metadata?.id ?? ''}';`),
        'в БД хранится SHA-256 ключа',
      ).toBe(expectedHash)
      expect(
        psql(`select count(*) from api_keys where key_hash = '${rawKey}';`),
        'сырой ключ в БД не хранится',
      ).toBe('0')

      const publicResponse = await publicContext.get(`${API_URL}/public/company`, {
        headers: { 'x-api-key': rawKey },
      })
      const publicBody = await expectJson<Record<string, unknown>>(
        publicResponse,
        200,
        'GET /public/company с ключом',
      )
      const allowedFields = [
        'actualAddress',
        'email',
        'fullName',
        'inn',
        'kpp',
        'legalForm',
        'name',
        'phone',
        'timezone',
        'website',
      ].sort()
      expect(Object.keys(publicBody).sort(), 'публичный DTO — только разрешённые поля').toEqual(allowedFields)
      for (const forbidden of [
        'id',
        'bankName',
        'bankBik',
        'bankAccount',
        'bankCorrAccount',
        'signatoryName',
        'signatoryTitle',
        'version',
        'status',
      ]) {
        expect(publicBody, `публичный DTO не содержит ${forbidden}`).not.toHaveProperty(forbidden)
      }

      expect(
        (await publicContext.get(`${API_URL}/public/company`)).status(),
        'без ключа → 401',
      ).toBe(401)
      expect(
        (
          await publicContext.get(`${API_URL}/public/company`, {
            headers: { 'x-api-key': 'pa_deadbeef_00000000000000000000000000000000' },
          })
        ).status(),
        'неизвестный ключ → 401',
      ).toBe(401)

      const listAfterUse = await expectJson<{ items: Array<{ id: string; lastUsedAt: string | null }> }>(
        await owner.get('/settings/api-keys'),
        200,
        'GET /settings/api-keys после использования',
      )
      expect(
        listAfterUse.items.find((item) => item.id === metadata?.id)?.lastUsedAt,
        'last_used_at обновлён',
      ).toBeTruthy()

      const managerGet = await expectJson<{ error?: { code?: string } }>(
        await manager.get('/settings/api-keys'),
        403,
        'manager GET /settings/api-keys',
      )
      expect(errorCodeOf(managerGet)).toBe('FORBIDDEN')
      const managerPost = await expectJson<{ error?: { code?: string } }>(
        await manager.post('/settings/api-keys', { name: 'manager key' }),
        403,
        'manager POST /settings/api-keys',
      )
      expect(errorCodeOf(managerPost)).toBe('FORBIDDEN')
      const managerDelete = await expectJson<{ error?: { code?: string } }>(
        await manager.delete(`/settings/api-keys/${metadata?.id ?? randomUUID()}`),
        403,
        'manager DELETE /settings/api-keys',
      )
      expect(errorCodeOf(managerDelete)).toBe('FORBIDDEN')

      await page.reload({ waitUntil: 'domcontentloaded' })
      const keyRow = page
        .getByRole('list', { name: 'Список API-ключей' })
        .locator('li')
        .filter({ hasText: keyName })
      await expect(keyRow).toBeVisible({ timeout: 20_000 })
      await keyRow.getByRole('button', { name: 'Отозвать' }).click()
      await keyRow.getByRole('button', { name: 'Подтвердить отзыв' }).click()
      await expect(keyRow.getByText('отозван', { exact: true })).toBeVisible({ timeout: 15_000 })

      expect(
        (
          await publicContext.get(`${API_URL}/public/company`, {
            headers: { 'x-api-key': rawKey },
          })
        ).status(),
        'отозванный ключ → 401',
      ).toBe(401)

      const secondDelete = await expectJson<{ error?: { code?: string } }>(
        await owner.delete(`/settings/api-keys/${metadata?.id ?? ''}`),
        404,
        'повторный DELETE /settings/api-keys/:id',
      )
      expect(errorCodeOf(secondDelete), 'повторный отзыв → NOT_FOUND').toBe('NOT_FOUND')
      watch.assertClean('api keys')
    } finally {
      await owner.context.dispose()
      await manager.context.dispose()
      await publicContext.dispose()
    }
  })

  test('manager UI: только профиль/сессии, без аудита и прибыли', async ({ page }) => {
    test.skip(managerState === null, 'seed-менеджер недоступен: выполните pnpm db:seed (dev-only)')
    await attachState(page, requireManager())
    const watch = watchPage(page)

    await gotoApp(page, '/settings')
    await expect(page.getByRole('heading', { name: 'Настройки' }).first()).toBeVisible()
    await expect(page.getByRole('tab')).toHaveCount(3)
    await expect(page.getByRole('tab')).toHaveText(['Профиль', 'Сессии', 'Безопасность'])

    await gotoApp(page, '/reports')
    await expect(page.getByRole('heading', { name: 'Отчёты' }).first()).toBeVisible()
    await expect(page.getByRole('tablist', { name: 'Отчёты' }).getByRole('tab')).toHaveText(['Продажи'])

    await gotoApp(page, '/audit')
    await expect(page.getByText('Нет доступа к разделу')).toBeVisible()

    const manager = await authedApi(requireManager())
    try {
      const audit = await expectJson<{ error?: { code?: string } }>(
        await manager.get('/audit'),
        403,
        'manager GET /audit (UI-тест)',
      )
      expect(errorCodeOf(audit)).toBe('FORBIDDEN')
      const profit = await expectJson<{ error?: { code?: string } }>(
        await manager.get(`/reports/profit?from=${demoCityDate(0)}&to=${demoCityDate(0)}`),
        403,
        'manager GET /reports/profit (UI-тест)',
      )
      expect(errorCodeOf(profit)).toBe('FORBIDDEN')
    } finally {
      await manager.context.dispose()
    }

    watch.assertClean('manager UI')
  })

  test('UI 390/1440: вкладки по правам, справка, нет overflow и ошибок', async ({ page }) => {
    await attachState(page, ownerState)
    const watch = watchPage(page)
    const width = test.info().project.name === '390' ? 390 : 1440

    const routes: Array<{
      path: string
      heading: RegExp
      ready: () => Locator
      check?: () => Promise<void>
    }> = [
      {
        path: '/settings?tab=company',
        heading: /Настройки/,
        ready: () => page.locator('#company-name'),
        check: async () => {
          await expect(page.getByRole('tab')).toHaveCount(9)
        },
      },
      {
        path: '/settings?tab=profile',
        heading: /Настройки/,
        ready: () => page.locator('#profile-name'),
      },
      {
        path: '/settings?tab=sessions',
        heading: /Настройки/,
        ready: () => page.getByRole('heading', { name: 'Активные сессии' }),
      },
      {
        path: '/settings?tab=api-keys',
        heading: /Настройки/,
        ready: () => page.getByText('Публичный API компании'),
      },
      {
        path: '/settings?tab=integrations',
        heading: /Настройки/,
        ready: () => page.getByText('Поставщики (10)'),
      },
      {
        path: '/staff',
        heading: /Сотрудники/,
        ready: () => page.getByRole('list', { name: 'Список сотрудников' }),
      },
      {
        path: '/audit',
        heading: /^Журнал$/,
        ready: () => page.locator('#audit-action'),
        check: async () => {
          const audit = await expectJson<AuditPage>(
            await page.request.get(`${API_URL}/audit?limit=1`), 200, 'GET /audit для UI smoke',
          )
          if (audit.items.length > 0) {
            await expect(page.getByRole('list', { name: 'События аудита' })).toBeVisible()
          } else {
            await expect(page.getByText('Событий не найдено', { exact: true })).toBeVisible()
          }
        },
      },
      {
        path: '/reports',
        heading: /Отчёты/,
        ready: () => page.getByRole('tablist', { name: 'Отчёты' }),
        check: async () => {
          await expect(page.getByRole('tablist', { name: 'Отчёты' }).getByRole('tab')).toHaveCount(2)
        },
      },
      {
        path: '/help',
        heading: /^Помощь$/,
        ready: () => page.getByRole('heading', { name: 'Начало работы', level: 2, exact: true }),
        check: async () => {
          await expect(page.locator('body')).toContainText('SMTP')
          await expect(page.locator('body')).toContainText('49')
        },
      },
      {
        path: '/',
        heading: /Смена/,
        ready: () => page.getByRole('heading', { name: 'Счётчики компании' }),
      },
    ]

    for (const route of routes) {
      await gotoApp(page, route.path)
      await expect(page.getByRole('heading', { name: route.heading }).first()).toBeVisible({
        timeout: 20_000,
      })
      await expect(route.ready()).toBeVisible({ timeout: 20_000 })
      await expectNoHorizontalOverflow(page)
      if (route.check) await route.check()
    }

    await page.screenshot({
      path: `${EVIDENCE_DIR}/settings-acceptance-${width}-light.png`,
      fullPage: true,
    })

    await page.evaluate(() => window.localStorage.setItem('autoparts-demo.invalid', 'dark'))
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Смена' }).first()).toBeVisible({ timeout: 20_000 })
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: `${EVIDENCE_DIR}/settings-acceptance-${width}-dark.png`,
      fullPage: true,
    })

    watch.assertClean('ui smoke')
  })
})
