/**
 * Срез 4b — движок документов: 56-формный каталог, выпуск 02/05/06/07/15/21/55,
 * скачивание, повторная печать (тот же SHA-256), неизменяемый снимок, честные отказы
 * для нереализованных форм и security файлов (task-31).
 *
 * Контракт: docs/contracts/documents-contract.md; план: docs/superpowers/plans/2026-11-06-phase-1-documents.md (D6);
 * каталог форм: docs/reference/print-forms-catalog.md.
 *
 * Строгий режим: E2E_SLICE4B_STRICT=1
 *   $env:E2E_OWNER_EMAIL='owner@autoparts-demo.invalid'; $env:E2E_OWNER_PASSWORD='LocalDev!2026'
 *   $env:SEED_PASSWORD='LocalDev!2026'; $env:E2E_SLICE4B_STRICT='1'
 *   pnpm exec playwright test tests/e2e/documents.spec.ts --workers=1
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

import { queryDb } from './support/db'
import { API_URL } from './support/test-data'
import { ensureCompanyExists, resolveOwnerCredentials } from './support/setup'
import { csrfTokenOf, errorCodeOf, loginApi, type Credentials } from './support/api'

const STRICT = process.env.E2E_SLICE4B_STRICT === '1'
const SEED_PASSWORD = process.env.SEED_PASSWORD ?? 'LocalDev!2026'
const EVIDENCE_DIR = resolve(process.cwd(), 'docs', 'evidence', 'acceptance')
const SUPPLIER_ID = 'rossko'

const IMPLEMENTED_CODES = ['02', '05', '06', '07', '15', '21', '55'] as const
const FORMAT_CONTENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

let ownerCredentials: Credentials

test.beforeAll(async () => {
  await ensureCompanyExists()
  ownerCredentials = await resolveOwnerCredentials()
})

function apiOnly(): void {
  test.skip(test.info().project.name !== '1440', 'API-сценарии среза 4b выполняются один раз (проект 1440)')
}

function skipIfNotReady(reason: string): void {
  if (!STRICT) test.skip(true, `${reason} (каркас ждёт task-28/29; строгий режим: E2E_SLICE4B_STRICT=1)`)
}

function psql(sql: string): string {
  // honors DATABASE_URL (isolated autopartsdemo_e2e); no docker exec.
  return queryDb(sql)
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

interface Api {
  get: (path: string, params?: Record<string, string>) => Promise<import('@playwright/test').APIResponse>
  post: (path: string, data?: unknown) => Promise<import('@playwright/test').APIResponse>
  patch: (path: string, data?: unknown) => Promise<import('@playwright/test').APIResponse>
}

function authed(context: APIRequestContext, csrf: string): Api {
  const headers = { 'x-csrf-token': csrf }
  const withQuery = (path: string, params?: Record<string, string>): string => {
    if (params === undefined || Object.keys(params).length === 0) return `${API_URL}${path}`
    const search = new URLSearchParams(params).toString()
    return `${API_URL}${path}?${search}`
  }
  return {
    get: (path, params) => context.get(withQuery(path, params)),
    post: (path, data) => context.post(`${API_URL}${path}`, { data, headers }),
    patch: (path, data) => context.patch(`${API_URL}${path}`, { data, headers }),
  }
}

async function json<T = Record<string, unknown>>(response: import('@playwright/test').APIResponse): Promise<T> {
  return (await response.json().catch(() => ({}))) as T
}

function documentOf(body: unknown): Record<string, unknown> {
  const root = (body ?? {}) as Record<string, unknown>
  return (root.document ?? root) as Record<string, unknown>
}

function todayLocal(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Etc/GMT-6' }).format(new Date())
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

async function requireDocumentsReady(context: APIRequestContext): Promise<void> {
  const probe = await context.get(`${API_URL}/documents/templates`)
  if (probe.status() === 404) {
    skipIfNotReady('Documents API ещё не реализован (task-28)')
  }
}

/** Заказ, доведённый до нужной стадии. Возвращает id/номер и id позиции. */
interface OrderContext {
  orderId: string
  orderNumber: number
  orderItemId: string
  totalKopecks: number
  receiptId: string
  receiptItemId: string
  issueId: string
  paymentId: string
  refundId: string
}

async function buildOrderContext(api: Api, suffix: string): Promise<OrderContext> {
  const unique = `${suffix}-${randomUUID().slice(0, 8)}`
  const totalKopecks = 500_000
  const client = (await json<{ client: { id: string } }>(
    await api.post('/clients', { name: `QA Документы ${unique}`, phone: '+7 000 000-00-22' }),
  )).client
  expect((await api.post('/cart/clear')).status()).toBe(204)
  expect(
    (
      await api.post('/cart/items', {
        qty: 1,
        snapshot: {
          supplierId: SUPPLIER_ID,
          brand: 'BOSCH',
          article: `QA-DOC-${unique}`,
          name: 'Позиция документов (QA)',
          retailPriceKopecks: totalKopecks,
          purchasePriceKopecks: Math.round(totalKopecks * 0.6),
          deliveryDays: 1,
          isOriginal: true,
        },
      })
    ).status(),
  ).toBe(201)

  const orderRes = await api.post('/orders', { clientId: client.id, requestId: randomUUID() })
  expect(orderRes.status(), await orderRes.text()).toBe(201)
  const order = await json<{ id: string; number: number; status: string; version: number; items: Array<{ id: string }> }>(orderRes)

  const confirm = await api.patch(`/orders/${order.id}/status`, { to: 'confirmed', expectedVersion: order.version })
  expect(confirm.status(), await confirm.text()).toBe(200)
  const so = await json<{ supplierOrder: { id: string } }>(await api.post(`/orders/${order.id}/supplier-orders`, { supplierId: SUPPLIER_ID }))
  expect((await api.post(`/supplier-orders/${so.supplierOrder.id}/send`)).status()).toBe(200)
  expect(
    (await api.post(`/supplier-orders/${so.supplierOrder.id}/mark-sent`, { method: 'manual', note: 'QA docs setup' })).status(),
  ).toBe(200)

  const receipts = await json<{ items: Array<{ id: string; orderId: string }> }>(
    await api.get('/warehouse/receipts', { status: 'draft' }),
  )
  const receiptBrief = receipts.items.find((item) => item.orderId === order.id)
  expect(receiptBrief, 'приёмка заказа').toBeTruthy()
  const receipt = await json<{ id: string; version: number; items: Array<{ id: string; qtyExpected: number }> }>(
    await api.get(`/warehouse/receipts/${receiptBrief!.id}`),
  )
  const receive = await api.post(`/warehouse/receipts/${receipt.id}/receive`, {
    items: [{ receiptItemId: receipt.items[0]!.id, qty: receipt.items[0]!.qtyExpected }],
    expectedVersion: receipt.version,
  })
  expect(receive.status(), await receive.text()).toBe(200)

  // Оплата и выдача (правило среза 4a: выдача только при балансе ≤ 0)
  const payment = await json<{ payment: { id: string; status: string } }>(
    await api.post(`/orders/${order.id}/payments`, { method: 'cash', amountKopecks: totalKopecks, requestId: randomUUID() }),
  )
  expect(payment.payment.status).toBe('succeeded')
  const issueRes = await api.post(`/orders/${order.id}/issue`, {})
  expect(issueRes.status(), await issueRes.text()).toBe(200)
  const issued = await json<{ status: string; issues: Array<{ id: string }> }>(issueRes)
  expect(issued.status).toBe('issued')

  const refund = await json<{ refund: { id: string; status: string } }>(
    await api.post(`/payments/${payment.payment.id}/refunds`, {
      amountKopecks: 100_000,
      requestId: randomUUID(),
      reason: 'QA documents refund',
    }),
  )
  expect(refund.refund.status).toBe('succeeded')

  return {
    orderId: order.id,
    orderNumber: order.number,
    orderItemId: order.items[0]!.id,
    totalKopecks,
    receiptId: receipt.id,
    receiptItemId: receipt.items[0]!.id,
    issueId: issued.issues[0]?.id ?? '',
    paymentId: payment.payment.id,
    refundId: refund.refund.id,
  }
}

interface GeneratedDocument {
  id: string
  number: number
  templateCode: string
  format: string
  status: string
  fileSha256?: string | null
  fileSize?: number | null
}

async function generateDocument(
  api: Api,
  input: { templateCode: string; entityType: string; entityId?: string; format: string; params?: Record<string, string> },
): Promise<{ response: import('@playwright/test').APIResponse; document: GeneratedDocument }> {
  const response = await api.post('/documents', input)
  const body = await json<{ document?: GeneratedDocument }>(response)
  return { response, document: (body.document ?? (body as unknown as GeneratedDocument)) }
}

test.describe('Срез 4b: документы, каталог 56, скачивание, reprint', () => {
  test('02/05/21/06/07/15/55, файлы и хеши, каталог, честные 400/404, UI', async ({ page }) => {
    await mkdir(EVIDENCE_DIR, { recursive: true })
    const width = test.info().project.name === '390' ? 390 : 1440

    const owner = await loginApi(ownerCredentials)
    expect(owner.status).toBe(200)
    const context = owner.context
    const api = authed(context, owner.csrfToken ?? (await csrfTokenOf(context)) ?? '')

    try {
      await requireDocumentsReady(context)
      const ctx = await buildOrderContext(api, 'docs')

      // ---------- Каталог 56 ----------
      const templates = await json<{ items: Array<{ code: string; name: string; status: string; formats?: string[] }> }>(
        await api.get('/documents/templates'),
      )
      expect(templates.items, 'каталог 56 форм').toHaveLength(56)
      const codes = templates.items.map((template) => template.code).sort()
      expect(new Set(codes).size, 'коды уникальны').toBe(56)
      expect(codes[0]).toBe('00')
      expect(codes[codes.length - 1]).toBe('55')
      for (const code of IMPLEMENTED_CODES) {
        expect(templates.items.find((template) => template.code === code)?.status, `форма ${code} implemented`).toBe('implemented')
      }
      expect(templates.items.find((template) => template.code === '25')?.status, '25 — requires_legal_review').toBe('requires_legal_review')
      expect(templates.items.find((template) => template.code === '24')?.status, '24 — blocked_dataset').toBe('blocked_dataset')
      expect(templates.items.find((template) => template.code === '00')?.status, '00 — not_started').toBe('not_started')

      // ---------- Нереализованная форма: честный 400 ----------
      const notImplemented = await api.post('/documents', {
        templateCode: '25',
        entityType: 'order',
        entityId: ctx.orderId,
        format: 'pdf',
      })
      expect(notImplemented.status(), 'нереализованная форма → 400').toBe(400)
      expect(errorCodeOf(await json(notImplemented))).toBe('TEMPLATE_NOT_IMPLEMENTED')

      // ---------- Заказ: 02 в PDF/DOCX/XLSX, 05 PDF ----------
      const doc02Pdf = await generateDocument(api, { templateCode: '02', entityType: 'order', entityId: ctx.orderId, format: 'pdf' })
      expect(doc02Pdf.response.status(), await doc02Pdf.response.text()).toBe(201)
      expect(doc02Pdf.document.status, '02 pdf ready').toBe('ready')
      const doc02Docx = await generateDocument(api, { templateCode: '02', entityType: 'order', entityId: ctx.orderId, format: 'docx' })
      expect(doc02Docx.response.status(), await doc02Docx.response.text()).toBe(201)
      const doc02Xlsx = await generateDocument(api, { templateCode: '02', entityType: 'order', entityId: ctx.orderId, format: 'xlsx' })
      expect(doc02Xlsx.response.status(), await doc02Xlsx.response.text()).toBe(201)
      const doc05 = await generateDocument(api, { templateCode: '05', entityType: 'order', entityId: ctx.orderId, format: 'pdf' })
      expect(doc05.response.status(), await doc05.response.text()).toBe(201)

      // ---------- Скачивание: content-type, size>0, имя файла ----------
      for (const [doc, format] of [
        [doc02Pdf.document, 'pdf'],
        [doc02Docx.document, 'docx'],
        [doc02Xlsx.document, 'xlsx'],
      ] as const) {
        const fileRes = await context.get(`${API_URL}/documents/${doc.id}/file`)
        expect(fileRes.status(), `GET /documents/${doc.number}/file → 200`).toBe(200)
        const body = await fileRes.body()
        expect(body.length, `файл ${format}: size > 0`).toBeGreaterThan(0)
        expect(fileRes.headers()['content-type'], `content-type ${format}`).toContain(FORMAT_CONTENT_TYPES[format]!)
        const disposition = fileRes.headers()['content-disposition'] ?? ''
        expect(disposition, 'Content-Disposition attachment').toContain('attachment')
        expect(disposition, `имя PA-02-${doc.number}.${format}`).toContain(`PA-02-${doc.number}.${format}`)
        if (doc.fileSha256) expect(sha256(body), 'SHA-256 файла = метаданные').toBe(doc.fileSha256)
      }

      // ---------- Повторная печать: тот же файл и hash ----------
      const reprint = await api.post(`/documents/${doc02Pdf.document.id}/reprint`)
      expect(reprint.status(), await reprint.text()).toBe(200)
      const reprintDoc = documentOf(await json(reprint)) as unknown as GeneratedDocument
      expect(reprintDoc.fileSha256 ?? doc02Pdf.document.fileSha256, 'reprint hash совпадает').toBe(doc02Pdf.document.fileSha256)
      const reprintFile = await context.get(`${API_URL}/documents/${doc02Pdf.document.id}/file`)
      expect(sha256(await reprintFile.body())).toBe(doc02Pdf.document.fileSha256)

      // ---------- Неподдерживаемый формат и неизвестный код ----------
      const badFormat = await api.post('/documents', { templateCode: '15', entityType: 'refund', entityId: ctx.refundId, format: 'xlsx' })
      expect(badFormat.status(), 'неподдерживаемый формат → 400').toBe(400)
      expect(errorCodeOf(await json(badFormat))).toBe('FORMAT_NOT_SUPPORTED')
      const unknownTemplate = await api.post('/documents', { templateCode: '99', entityType: 'order', entityId: ctx.orderId, format: 'pdf' })
      expect(unknownTemplate.status(), 'неизвестный код → 404').toBe(404)
      const foreignEntity = await api.post('/documents', { templateCode: '02', entityType: 'order', entityId: randomUUID(), format: 'pdf' })
      expect(foreignEntity.status(), 'чужой/несуществующий entity → 404').toBe(404)

      // ---------- Снимок неизменяем и без закупки/поставщиков (покупательские формы) ----------
      const snapshot02 = psql(`select snapshot::text from print_documents where id='${doc02Pdf.document.id}';`)
      expect(snapshot02, 'снимок 02 без закупки').not.toMatch(/purchasePriceKopecks|marginKopecks|supplierId|supplierTitle/i)
      expect(snapshot02, 'снимок 02 содержит заказ').toMatch(/order|totalRetailKopecks/i)

      // ---------- Приёмка → 21 (внутренняя форма, закупка у owner есть) ----------
      const doc21 = await generateDocument(api, { templateCode: '21', entityType: 'receipt', entityId: ctx.receiptId, format: 'pdf' })
      expect(doc21.response.status(), await doc21.response.text()).toBe(201)
      const snapshot21 = psql(`select snapshot::text from print_documents where id='${doc21.document.id}';`)
      expect(snapshot21, '21 содержит закупку при праве').toMatch(/purchasePriceKopecks/i)

      // ---------- Выдача → 06 (PDF/DOCX/XLSX) и 07 ----------
      const doc06Pdf = await generateDocument(api, { templateCode: '06', entityType: 'issue', entityId: ctx.issueId, format: 'pdf' })
      expect(doc06Pdf.response.status(), await doc06Pdf.response.text()).toBe(201)
      const doc06Xlsx = await generateDocument(api, { templateCode: '06', entityType: 'issue', entityId: ctx.issueId, format: 'xlsx' })
      expect(doc06Xlsx.response.status(), await doc06Xlsx.response.text()).toBe(201)
      const doc07 = await generateDocument(api, { templateCode: '07', entityType: 'issue', entityId: ctx.issueId, format: 'pdf' })
      expect(doc07.response.status(), await doc07.response.text()).toBe(201)
      const snapshot06 = psql(`select snapshot::text from print_documents where id='${doc06Pdf.document.id}';`)
      expect(snapshot06, 'снимок 06 без закупки/поставщиков').not.toMatch(/purchasePriceKopecks|supplierId|supplierTitle|marginKopecks/i)

      // ---------- Возврат → 15 ----------
      const doc15 = await generateDocument(api, { templateCode: '15', entityType: 'refund', entityId: ctx.refundId, format: 'pdf' })
      expect(doc15.response.status(), await doc15.response.text()).toBe(201)
      const snapshot15 = psql(`select snapshot::text from print_documents where id='${doc15.document.id}';`)
      expect(snapshot15, 'снимок 15: сумма возврата, без закупки').toMatch(/amountKopecks/i)
      expect(snapshot15, 'снимок 15 без закупки/поставщиков').not.toMatch(/purchasePriceKopecks|supplierId|supplierTitle/i)

      // ---------- Отчёт 55 ----------
      const doc55 = await generateDocument(api, {
        templateCode: '55',
        entityType: 'report_sales',
        format: 'pdf',
        params: { from: '2020-01-01', to: todayLocal() },
      })
      expect(doc55.response.status(), await doc55.response.text()).toBe(201)

      // ---------- Список документов ----------
      const list = await json<{ items: Array<{ templateCode: string; entityId?: string }> }>(
        await api.get('/documents', { entityType: 'order', entityId: ctx.orderId, limit: '50' }),
      )
      expect(list.items.some((item) => item.templateCode === '02'), 'список содержит 02').toBe(true)

      // ---------- UI: карточка заказа (Документы) и каталог /documents ----------
      await loginBrowser(page, ownerCredentials)
      const pageErrors: string[] = []
      const consoleErrors: string[] = []
      page.on('pageerror', (error) => pageErrors.push(String(error)))
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text())
      })

      await page.goto(`/orders/${ctx.orderId}`, { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('body'), 'карточка заказа показывает блок «Документы»').toContainText(/Документы/i)
      await setTheme(page, 'light')
      await page.screenshot({ path: `${EVIDENCE_DIR}/documents-order-card-${width}-light.png`, fullPage: true })
      await setTheme(page, 'dark')
      await page.screenshot({ path: `${EVIDENCE_DIR}/documents-order-card-${width}-dark.png`, fullPage: true })

      await page.goto('/documents', { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('heading', { name: /Документы|Печатные формы/i }).first()).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('body'), 'каталог показывает 56 форм').toContainText(/56/)
      await expect(page.locator('body'), 'статусы форм в каталоге').toContainText(/реализован|not_started|юр|проверк/i)
      await setTheme(page, 'light')
      await page.screenshot({ path: `${EVIDENCE_DIR}/documents-catalog-${width}-light.png`, fullPage: true })
      await setTheme(page, 'dark')
      await page.screenshot({ path: `${EVIDENCE_DIR}/documents-catalog-${width}-dark.png`, fullPage: true })

      expect(pageErrors, `page errors: ${pageErrors.join(' | ')}`).toEqual([])
      const relevantConsoleErrors = consoleErrors.filter(
        (text) => !/favicon|Failed to load resource.*(401|404)|401 \(Unauthorized\)/i.test(text),
      )
      expect(relevantConsoleErrors, `console errors: ${relevantConsoleErrors.join(' | ')}`).toEqual([])

      // ---------- Аудит ----------
      expect(Number(psql("select count(*) from audit_log where action='document.created';")), 'аудит document.created').toBeGreaterThanOrEqual(1)
      expect(Number(psql("select count(*) from audit_log where action='document.reprinted';")), 'аудит document.reprinted').toBeGreaterThanOrEqual(1)
    } finally {
      await context.dispose()
    }
  })
})

test.describe('Срез 4b: security live', () => {
  test('401 без сессии, 404 чужих/неизвестных, path-инъекции, RBAC, снимок 21 без права', async () => {
    apiOnly()

    const owner = await loginApi(ownerCredentials)
    expect(owner.status).toBe(200)
    const ownerApi = authed(owner.context, owner.csrfToken ?? (await csrfTokenOf(owner.context)) ?? '')
    try {
      await requireDocumentsReady(owner.context)
      const ctx = await buildOrderContext(ownerApi, 'security')
      const doc = await generateDocument(ownerApi, { templateCode: '02', entityType: 'order', entityId: ctx.orderId, format: 'pdf' })
      expect(doc.response.status(), await doc.response.text()).toBe(201)

      // Файл без сессии → 401
      const anonymousContext = await (await import('@playwright/test')).request.newContext()
      try {
        const noSession = await anonymousContext.get(`${API_URL}/documents/${doc.document.id}/file`)
        expect(noSession.status(), 'файл без сессии → 401').toBe(401)
        expect(errorCodeOf(await json(noSession))).toBe('UNAUTHORIZED')
      } finally {
        await anonymousContext.dispose()
      }

      // Чужой/неизвестный документ → 404
      expect((await ownerApi.get(`/documents/${randomUUID()}`)).status(), 'неизвестный документ → 404').toBe(404)
      const foreignFile = await owner.context.get(`${API_URL}/documents/${randomUUID()}/file`)
      expect(foreignFile.status(), 'файл неизвестного документа → 404').toBe(404)

      // Path-инъекции: коды/форматы/идентификаторы из клиента не открывают файлы
      const traversalTemplate = await ownerApi.post('/documents', {
        templateCode: '../etc/passwd',
        entityType: 'order',
        entityId: ctx.orderId,
        format: 'pdf',
      })
      expect(traversalTemplate.status(), 'templateCode с ../ отклонён').not.toBe(201)
      expect([400, 404]).toContain(traversalTemplate.status())
      const traversalDoc = await owner.context.get(`${API_URL}/documents/..%2F..%2Fetc%2Fpasswd/file`)
      expect(traversalDoc.status(), 'path traversal в id документа отклонён').not.toBe(200)

      // RBAC: manager — documents:read, но документы не выпускает
      const manager = await loginApi({ email: 'manager@autoparts-demo.invalid', password: SEED_PASSWORD })
      expect(manager.status).toBe(200)
      try {
        expect((await manager.context.get(`${API_URL}/documents?limit=5`)).status(), 'manager GET /documents → 200').toBe(200)
        expect((await manager.context.get(`${API_URL}/documents/templates`)).status(), 'manager каталог → 200').toBe(200)
        const managerCsrf = manager.csrfToken ?? (await csrfTokenOf(manager.context)) ?? ''
        const managerCreate = await manager.context.post(`${API_URL}/documents`, {
          data: { templateCode: '02', entityType: 'order', entityId: ctx.orderId, format: 'pdf' },
          headers: { 'x-csrf-token': managerCsrf },
        })
        expect(managerCreate.status(), 'manager POST /documents → 403 (нет documents:write)').toBe(403)
      } finally {
        await manager.context.dispose()
      }

      // accountant: documents:write есть, закупки (catalog:price_purchase) нет → снимок 21 без закупки
      const accountant = await loginApi({ email: 'accountant@autoparts-demo.invalid', password: SEED_PASSWORD })
      expect(accountant.status).toBe(200)
      try {
        const accCsrf = accountant.csrfToken ?? (await csrfTokenOf(accountant.context)) ?? ''
        const accDoc = await accountant.context.post(`${API_URL}/documents`, {
          data: { templateCode: '21', entityType: 'receipt', entityId: ctx.receiptId, format: 'pdf' },
          headers: { 'x-csrf-token': accCsrf },
        })
        expect(accDoc.status(), 'accountant POST /documents → 201 (documents:write)').toBe(201)
        const accBody = await json<{ id?: string; document?: { id: string } }>(accDoc)
        const accDocId = accBody.id ?? accBody.document?.id
        expect(accDocId, 'id документа accountant').toBeTruthy()
        const accSnapshot = psql(`select snapshot::text from print_documents where id='${accDocId}';`)
        expect(accSnapshot, 'accountant: снимок 21 без закупки (нет catalog:price_purchase)').not.toMatch(/purchasePriceKopecks/i)
        const accFile = await accountant.context.get(`${API_URL}/documents/${accDocId}/file`)
        // Продуктовое правило (documents/routes.ts): форма 21 содержит закупку, скачивание — только catalog:price_purchase.
        expect(accFile.status(), 'accountant форма 21 → 403 по product RBAC').toBe(403)
      } finally {
        await accountant.context.dispose()
      }
    } finally {
      await owner.context.dispose()
    }
  })
})
