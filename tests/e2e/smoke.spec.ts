/**
 * Smoke-проверки среза 1: API здоров, экраны входа и первичной настройки
 * действительно рендерятся на ширинах 390 и 1440 px (проекты Playwright).
 *
 * Тесты не подменяют бэкенд и не «договариваются» с ним: health обязан честно
 * вернуть `db: "ok"`, иначе проверка падает.
 */
import { expect, test, type Page } from '@playwright/test'
import { API_URL } from './support/test-data'
import { ensureCompanyExists } from './support/setup'

/** Ждёт, пока SPA отрендерит хоть какой-то видимый интерфейс, а не пустой div. */
async function expectAppMounted(page: Page): Promise<void> {
  // :visible обязателен: на 390 px маркетинговый блок AuthLayout и drawer-навигация
  // скрыты CSS, и первый элемент в DOM может быть невидимым.
  const visibleUi = page.locator('h1:visible, h2:visible, form:visible, input:visible, button:visible, nav:visible, main:visible').first()
  await expect(visibleUi, 'SPA должна отрендерить интерфейс (заголовок/форма/навигация)').toBeVisible()
  const bodyText = await page.locator('body').innerText()
  expect(bodyText, 'в теле страницы не должно быть ошибок сборки Vite').not.toContain('Failed to resolve import')
  expect(bodyText, 'в теле страницы не должно быть ошибки 500').not.toContain('Internal Server Error')
}

test.describe('API smoke', () => {
  test('GET /health → 200 и db: ok', async ({ request }) => {
    const response = await request.get(`${API_URL}/health`)
    const bodyText = await response.text()
    expect(response.status(), `GET /health тело: ${bodyText}`).toBe(200)

    const body = JSON.parse(bodyText) as { status?: unknown; db?: unknown; version?: unknown }
    expect(body.status).toBe('ok')
    expect(body.db, 'БД из контракта должна быть доступна (db: "ok")').toBe('ok')
    expect(typeof body.version).toBe('string')
    expect((body.version as string).length).toBeGreaterThan(0)
  })

  test('GET /setup/status → 200 и boolean companyExists', async ({ request }) => {
    const response = await request.get(`${API_URL}/setup/status`)
    expect(response.status(), `/setup/status тело: ${await response.text()}`).toBe(200)

    const body = (await response.json()) as { companyExists?: unknown }
    expect(typeof body.companyExists, 'по контракту companyExists — boolean').toBe('boolean')
  })
})

test.describe('Экраны CRM', () => {
  test.beforeAll(async () => {
    // Пустая БД — нормальное состояние первого запуска; создаём владельца
    // через публичный API, чтобы экраны были в рабочем состоянии.
    await ensureCompanyExists()
  })

  test('экран входа /login рендерится', async ({ page }) => {
    const response = await page.goto('/login', { waitUntil: 'domcontentloaded' })
    expect(response?.status() ?? 0, 'GET /login должен отвечать 2xx/3xx').toBeLessThan(400)

    await expectAppMounted(page)
    await expect(
      page
        .locator('input[type="email"], input[name="email"], input[autocomplete="email"], input[autocomplete="username"]')
        .first(),
      'на /login должно быть поле email',
    ).toBeVisible()
    await expect(
      page.locator('input[type="password"], input[name="password"], input[autocomplete="current-password"]').first(),
      'на /login должно быть поле пароля',
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: /войти|вход|login|sign\s*in/i }).first(),
      'на /login должна быть кнопка входа',
    ).toBeVisible()
  })

  test('экран первичной настройки /setup доступен', async ({ page, request }) => {
    const statusResponse = await request.get(`${API_URL}/setup/status`)
    expect(statusResponse.status()).toBe(200)
    const { companyExists } = (await statusResponse.json()) as { companyExists: boolean }

    const response = await page.goto('/setup', { waitUntil: 'domcontentloaded' })
    expect(response?.status() ?? 0, 'GET /setup должен отвечать 200').toBe(200)
    await expectAppMounted(page)

    if (companyExists) {
      // Компания уже создана: экран настройки недоступен (редирект/сообщение),
      // но приложение обязано остаться работоспособным.
      expect(page.url()).toMatch(/\/(setup|login|)$/)
    } else {
      // Первый запуск: форма создания компании и владельца.
      await expect(
        page.locator('input[type="email"], input[name="email"]').first(),
        'на /setup должно быть поле email владельца',
      ).toBeVisible()
      await expect(
        page.locator('input[type="password"], input[name="password"]').first(),
        'на /setup должно быть поле пароля',
      ).toBeVisible()
      await expect(
        page.getByRole('button', { name: /создать|настро|начать|зарегистрировать/i }).first(),
        'на /setup должна быть кнопка создания компании',
      ).toBeVisible()
    }
  })
})
