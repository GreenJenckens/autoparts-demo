/**
 * Срез 2 — «Проценка»: сквозная приёмка blocked-состояния без ключей поставщиков.
 *
 * Контракт: docs/contracts/catalog-contract.md (раздел API `/api/v1/catalog`, UI `/procenka`),
 * план: docs/superpowers/plans/2026-11-06-phase-1-catalog.md (C7).
 *
 * Принципы:
 * - без ключей все 10 источников обязаны быть `blocked_external`, офферов 0, статус поиска `failed`;
 *   никакого фиктивного «ready»/цены в UI не проверяем и не требуем.
 * - ready-путь (реальные офферы, закупка/маржа, фильтры по офферам) покрывается unit/fake-тестами
 *   backend (task-11/13) — live-ключей в срезе нет, это честное ограничение.
 * - поиск сохраняется в истории; фильтры/сортировка не роняют экран; нет page/console errors.
 *
 * Пока срез 2 не реализован, тесты помечаются skipped с явной причиной. Строгий режим приёмки:
 *   $env:E2E_SLICE2_STRICT='1'; pnpm exec playwright test tests/e2e/procenka.spec.ts
 */
import { expect, test, type Page } from '@playwright/test'

import { API_URL } from './support/test-data'
import { ensureCompanyExists, resolveOwnerCredentials } from './support/setup'
import { csrfTokenOf, errorCodeOf, loginApi, type Credentials } from './support/api'

const STRICT = process.env.E2E_SLICE2_STRICT === '1'
const SEED_PASSWORD = process.env.SEED_PASSWORD ?? 'LocalDev!2026'
const SUPPLIER_IDS = ['rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt'] as const
const ARTICLE = '12345'
const BRAND = 'BOSCH'

/** API-сценарии достаточно прогнать один раз: проект 1440. */
function apiOnly(): void {
  test.skip(test.info().project.name !== '1440', 'API-сценарии среза 2 выполняются один раз (проект 1440)')
}

/** Пока срез 2 не готов — skip с причиной; в строгом режиме приёмки — падение. */
function skipIfNotReady(reason: string): void {
  if (!STRICT) test.skip(true, `${reason} (скелет e2e ждёт task-11/12; строгий режим: E2E_SLICE2_STRICT=1)`)
}

let ownerCredentials: Credentials

test.beforeAll(async () => {
  await ensureCompanyExists()
  ownerCredentials = await resolveOwnerCredentials()
})

function articleInput(page: Page) {
  return page
    .locator('input[name="article"], input[placeholder*="артикул" i], input[aria-label*="артикул" i]')
    .first()
}

function submitButton(page: Page) {
  return page
    .getByRole('search', { name: 'Поиск предложений поставщиков' })
    .getByRole('button', { name: /найти|ищем/i })
    .first()
}

function anySubmitButton(page: Page) {
  return page.getByRole('button', { name: /найти|искать|проценить|поиск/i }).first()
}

/** Вход через API и подкладка cookie в браузерный контекст (без лишних UI-логинов). */
async function loginBrowser(page: Page): Promise<void> {
  const session = await loginApi(ownerCredentials)
  expect(session.status, `вход владельца: ${JSON.stringify(session.body)}`).toBe(200)
  const state = await session.context.storageState()
  await session.context.dispose()
  await page.context().addCookies(state.cookies)
}

/** Открывает /procenka; если экран ещё не реализован — skip (или fail в строгом режиме). */
async function gotoProcenka(page: Page): Promise<void> {
  const response = await page.goto('/procenka', { waitUntil: 'domcontentloaded' })
  expect(response?.status() ?? 0, 'GET /procenka должен отвечать < 400').toBeLessThan(400)

  const input = articleInput(page)
  const visible = await input.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false)
  if (!visible) {
    skipIfNotReady('Экран /procenka ещё не реализован (task-12)')
  }
  await expect(input, 'на /procenka должно быть поле артикула').toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('heading', { name: 'Подбор', exact: true }), 'заголовок экрана «Подбор»').toBeVisible({
    timeout: 15_000,
  })
}

interface SearchResult {
  status: number
  dto: {
    id?: string
    article?: string
    status?: string
    totalOffers?: number
    offers?: unknown[]
    sources?: Array<{ supplierId?: string; status?: string; offerCount?: number }>
    [key: string]: unknown
  }
}

/** Заполняет артикул и запускает поиск (кнопка или Enter по контракту), ждёт ответ API. */
async function runSearch(page: Page, article: string): Promise<SearchResult> {
  const input = articleInput(page)
  await input.fill(article)
  await page.getByRole('search', { name: 'Поиск предложений поставщиков' })
    .getByRole('combobox', { name: /бренд/i }).fill(BRAND)

  const waitResponse = page.waitForResponse(
    (response) => response.url().includes('/catalog/quotes') && response.request().method() === 'POST',
    { timeout: 15_000 },
  )
  const submit = submitButton(page)
  const visibleSubmit = (await submit.isVisible().catch(() => false)) ? submit : anySubmitButton(page)
  if (await visibleSubmit.isVisible().catch(() => false)) {
    await visibleSubmit.click()
  } else {
    await input.press('Enter')
  }

  const response = await waitResponse
  expect(response.request().postDataJSON()).toMatchObject({ article, brand: BRAND })
  const dto = (await response.json().catch(() => ({}))) as SearchResult['dto']

  return { status: response.status(), dto }
}

test.describe('Проценка: blocked_external без ключей', () => {
  test('поиск сохраняется, 10 источников blocked_external, 0 офферов, фильтры не падают', async ({ page }) => {
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })

    await loginBrowser(page)
    // Скелет: пока catalog API нет — skip с причиной (в строгом режиме падаем ниже по проверкам).
    const catalogProbe = await page.request.get(`${API_URL}/catalog/suppliers`)
    if (catalogProbe.status() === 404) {
      skipIfNotReady('Catalog API ещё не реализован (task-11)')
    }
    await gotoProcenka(page)

    const result = await runSearch(page, ARTICLE)
    const dto = result.dto

    // --- API-контракт: без ключей ни один источник не «готов» ---
    expect(result.status, `POST /catalog/quotes: ${JSON.stringify(dto)}`).toBe(201)
    expect(Array.isArray(dto.sources), 'SearchDto.sources — массив').toBe(true)
    expect(dto.sources, 'ровно 10 источников').toHaveLength(10)
    const supplierIds = (dto.sources ?? []).map((source) => source.supplierId).sort()
    expect(supplierIds, 'источники — 10 поставщиков контракта').toEqual([...SUPPLIER_IDS].sort())
    for (const source of dto.sources ?? []) {
      expect(source.status, `источник ${source.supplierId} без ключей обязан быть blocked_external`).toBe('blocked_external')
      expect(source.offerCount, `источник ${source.supplierId}: офферов без ключей нет`).toBe(0)
    }
    expect(dto.status, 'все источники blocked → статус поиска failed').toBe('failed')
    expect(dto.totalOffers, 'всего офферов 0').toBe(0)
    expect(dto.offers ?? [], 'офферов в ответе нет').toHaveLength(0)

    // --- UI: честные статусы источников и пустое состояние, без фиктивных цен ---
    const bodyText = (await page.locator('body').innerText()).toLowerCase()
    // SourceStatuses рендерит <ul aria-label="Статусы источников"> с <li> на каждый источник.
    const sourceList = page.getByRole('list', { name: 'Статусы источников' })
    if ((await sourceList.count()) > 0) {
      const sourceItems = sourceList.getByRole('listitem')
      await expect(sourceItems, 'по чипу на каждый из 10 источников').toHaveCount(10)
      for (let index = 0; index < 10; index += 1) {
        await expect(
          sourceItems.nth(index),
          `чип источника #${index + 1} честно показывает отсутствие доступа`,
        ).toContainText(/нет доступа|blocked|ошибк/i)
      }
      await expect(page.locator('body'), 'сводка «без доступа 10»').toContainText(/без доступа\s*10/i)
    } else {
      expect(bodyText, 'UI должен честно показать недоступность источников').toMatch(
        /blocked_external|недоступ|нет ключ|источник недоступен|нет доступа|не настроен|отключ/i,
      )
    }
    // OfferList: «Предложений нет» + пояснение, что пустой список — честный результат.
    await expect(page.getByText('Предложений нет', { exact: false }), 'пустое состояние предложений').toBeVisible({
      timeout: 15_000,
    })
    expect(bodyText, 'UI не должен показывать выдуманные предложения').not.toMatch(/в наличии:\s*\d+\s*шт/i)

    // --- История: запрос сохранён (API + панель «История поисков») ---
    const historyResponse = await page.request.get(`${API_URL}/catalog/quotes?limit=5`)
    expect(historyResponse.status(), await historyResponse.text()).toBe(200)
    const history = (await historyResponse.json()) as { items?: Array<{ article?: string }> }
    expect(history.items?.some((item) => item.article === ARTICLE), 'история содержит поиск 12345').toBe(true)
    const historyList = page.getByRole('list', { name: 'История поисков' })
    await expect(historyList, 'панель истории поисков должна быть видна').toBeVisible({ timeout: 15_000 })
    // История накапливается между прогонами: у артикула может быть несколько записей.
    await expect(
      historyList.getByRole('button', { name: new RegExp(`Повторить поиск: ${ARTICLE}`) }).first(),
      'в истории есть кнопка повтора для артикула 12345',
    ).toBeVisible()

    // --- Статус поиска и фильтры/сортировка не роняют экран ---
    // UI показывает человекочитаемый статус (failed → «нет источников»), API — контрактный код.
    await expect(page.locator('body'), 'UI показывает честный статус поиска без источников').toContainText(
      /Статус поиска:\s*(failed|нет источников)/i,
    )
    const quoteId = dto.id
    expect(quoteId, 'SearchDto.id должен быть').toBeTruthy()

    const sortSelect = page.locator('select').last()
    if ((await sortSelect.count()) > 0 && (await sortSelect.locator('option').count()) > 1) {
      const filterResponse = page
        .waitForResponse(
          (response) =>
            response.request().method() === 'GET' && /\/catalog\/quotes\/[^/?]+(\?|$)/.test(response.url()),
          { timeout: 20_000 },
        )
        .catch(() => null)
      await sortSelect.selectOption({ index: 1 })
      const filteredResponse = await filterResponse
      if (filteredResponse !== null) {
        expect(filteredResponse.status(), 'GET /catalog/quotes/:id с фильтром → 200').toBe(200)
      }
      await expect(page, 'сортировка сохраняется в URL').toHaveURL(/sort=/, { timeout: 10_000 })
    }

    const filtered = await page.request.get(`${API_URL}/catalog/quotes/${quoteId}?sort=price_asc&inStock=true`)
    expect(filtered.status(), await filtered.text()).toBe(200)

    // --- Ошибок JS/консоли быть не должно (кроме известного шума dev-сервера) ---
    expect(pageErrors, `page errors: ${pageErrors.join(' | ')}`).toEqual([])
    const relevantConsoleErrors = consoleErrors.filter(
      (text) => !/favicon|Failed to load resource.*(401|404)|401 \(Unauthorized\)/i.test(text),
    )
    expect(relevantConsoleErrors, `console errors: ${relevantConsoleErrors.join(' | ')}`).toEqual([])
  })
})

test.describe('Проценка: API RBAC, CSRF и валидация', () => {
  test('owner читает каталог; accountant 403; CSRF и валидация работают', async () => {
    apiOnly()

    const owner = await loginApi(ownerCredentials)
    expect(owner.status).toBe(200)
    try {
      const probe = await owner.context.get(`${API_URL}/catalog/suppliers`)
      if (probe.status() === 404) {
        skipIfNotReady('Catalog API ещё не реализован (task-11)')
      }
      const suppliers = await owner.context.get(`${API_URL}/catalog/suppliers`)
      const suppliersText = await suppliers.text()
      expect(suppliers.status(), suppliersText).toBe(200)
      const suppliersBody = JSON.parse(suppliersText) as { items?: Array<{ id?: string; status?: string }> }
      expect(suppliersBody.items, 'GET /catalog/suppliers — 10 источников').toHaveLength(10)
      expect(suppliersBody.items?.map((item) => item.id).sort()).toEqual([...SUPPLIER_IDS].sort())
      expect(suppliersText, 'ответ не должен содержать значений секретов').not.toMatch(/"(?:apiKey|password|token)"\s*:/i)

      const profiles = await owner.context.get(`${API_URL}/catalog/price-profiles`)
      expect(profiles.status(), await profiles.text()).toBe(200)

      // CSRF: небезопасный метод без заголовка отклоняется до бизнес-логики.
      const noCsrf = await owner.context.post(`${API_URL}/catalog/quotes`, { data: { article: ARTICLE } })
      const noCsrfBody: unknown = await noCsrf.json().catch(() => null)
      expect(noCsrf.status(), 'POST /catalog/quotes без CSRF → 403').toBe(403)
      expect(errorCodeOf(noCsrfBody)).toBe('FORBIDDEN')
      expect(JSON.stringify(noCsrfBody), 'это CSRF-отказ, а не отказ прав').toContain('CSRF')

      const csrfToken = owner.csrfToken ?? (await csrfTokenOf(owner.context))
      expect(csrfToken).toBeTruthy()

      // Валидация входа: пустой/пробельный артикул → 400.
      const emptyArticle = await owner.context.post(`${API_URL}/catalog/quotes`, {
        headers: { 'x-csrf-token': csrfToken as string },
        data: { article: '   ' },
      })
      const emptyArticleBody: unknown = await emptyArticle.json().catch(() => null)
      expect(emptyArticle.status(), 'пустой артикул → 400').toBe(400)
      expect(errorCodeOf(emptyArticleBody)).toBe('VALIDATION_ERROR')

      // Валидный поиск (без ключей → failed) и валидация фильтров.
      const quote = await owner.context.post(`${API_URL}/catalog/quotes`, {
        headers: { 'x-csrf-token': csrfToken as string },
        data: { article: ARTICLE },
      })
      const quoteText = await quote.text()
      expect(quote.status(), quoteText).toBe(201)
      const quoteBody = JSON.parse(quoteText) as { id?: string; status?: string }
      expect(quoteBody.status, 'без ключей поиск failed').toBe('failed')

      const unknownFilter = await owner.context.get(`${API_URL}/catalog/quotes/${quoteBody.id}?unknownFilter=1`)
      expect(unknownFilter.status(), 'неизвестный фильтр → 400').toBe(400)

      const badLimit = await owner.context.get(`${API_URL}/catalog/quotes?limit=999`)
      expect(badLimit.status(), 'limit вне 1..50 → 400').toBe(400)
    } finally {
      await owner.context.dispose()
    }

    // accountant без catalog:read → 403 на все catalog-маршруты.
    const accountant = await loginApi({ email: 'accountant@autoparts-demo.invalid', password: SEED_PASSWORD })
    expect(accountant.status, `вход accountant: ${JSON.stringify(accountant.body)}`).toBe(200)
    try {
      const suppliers403 = await accountant.context.get(`${API_URL}/catalog/suppliers`)
      expect(suppliers403.status(), 'accountant GET /catalog/suppliers → 403').toBe(403)
      expect(errorCodeOf(await suppliers403.json().catch(() => null))).toBe('FORBIDDEN')

      const profiles403 = await accountant.context.get(`${API_URL}/catalog/price-profiles`)
      expect(profiles403.status(), 'accountant GET /catalog/price-profiles → 403').toBe(403)

      const accountantCsrf = accountant.csrfToken ?? (await csrfTokenOf(accountant.context))
      const quotes403 = await accountant.context.post(`${API_URL}/catalog/quotes`, {
        headers: { 'x-csrf-token': accountantCsrf as string },
        data: { article: ARTICLE },
      })
      expect(quotes403.status(), 'accountant POST /catalog/quotes → 403').toBe(403)
    } finally {
      await accountant.context.dispose()
    }

    // manager имеет catalog:read, но не settings:manage.
    const manager = await loginApi({ email: 'manager@autoparts-demo.invalid', password: SEED_PASSWORD })
    expect(manager.status, `вход manager: ${JSON.stringify(manager.body)}`).toBe(200)
    try {
      const suppliersManager = await manager.context.get(`${API_URL}/catalog/suppliers`)
      expect(suppliersManager.status(), 'manager GET /catalog/suppliers → 200').toBe(200)

      const managerCsrf = manager.csrfToken ?? (await csrfTokenOf(manager.context))
      const profileCreate = await manager.context.post(`${API_URL}/catalog/price-profiles`, {
        headers: { 'x-csrf-token': managerCsrf as string },
        data: { name: 'QA temporary', markupBp: 1000, fixedKopecks: 0, rounding: 'none' },
      })
      expect(profileCreate.status(), 'manager POST /catalog/price-profiles → 403').toBe(403)
    } finally {
      await manager.context.dispose()
    }
  })
})
