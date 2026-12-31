/**
 * Срез 2 — визуальные доказательства «Проценки» без ключей поставщиков:
 * экран в blocked-состоянии на 390/1440 в темах light/dark.
 *
 * Скриншоты: docs/evidence/procenka/procenka-blocked-<width>-<theme>.png
 * Запуск (после task-11/12, строгий режим): E2E_SLICE2_STRICT=1 pnpm exec playwright test tests/e2e/procenka-visual.spec.ts
 */
import { expect, test, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

import { ensureCompanyExists, resolveOwnerCredentials } from './support/setup'
import { loginApi, type Credentials } from './support/api'

const OUT_DIR = resolve(process.cwd(), 'docs', 'evidence', 'procenka')
const STRICT = process.env.E2E_SLICE2_STRICT === '1'
const ARTICLE = '12345'
const BRAND = 'BOSCH'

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

test('Скриншоты /procenka: blocked-состояние, 390/1440, light/dark', async ({ page }, testInfo) => {
  const width = testInfo.project.name === '390' ? 390 : 1440
  await mkdir(OUT_DIR, { recursive: true })

  // Сессия через API + cookie в браузерный контекст.
  const session = await loginApi(ownerCredentials)
  expect(session.status, `вход владельца: ${JSON.stringify(session.body)}`).toBe(200)
  const state = await session.context.storageState()
  await session.context.dispose()
  await page.context().addCookies(state.cookies)

  await page.goto('/procenka', { waitUntil: 'domcontentloaded' })
  const input = articleInput(page)
  const inputVisible = await input.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false)
  if (!inputVisible) {
    if (STRICT) expect(inputVisible, 'экран /procenka должен быть реализован (task-12)').toBe(true)
    test.skip(true, 'Экран /procenka ещё не реализован (task-12)')
  }

  const form = page.getByRole('search', { name: 'Поиск предложений поставщиков' })
  await input.fill(ARTICLE)
  await form.getByRole('combobox', { name: /бренд/i }).fill(BRAND)
  const [response] = await Promise.all([
    page.waitForResponse(
      (candidate) => candidate.url().includes('/catalog/quotes') && candidate.request().method() === 'POST',
      { timeout: 15_000 },
    ),
    form.getByRole('button', { name: 'Найти', exact: true }).click(),
  ])
  expect(response.request().postDataJSON()).toMatchObject({ article: ARTICLE, brand: BRAND })
  expect(response.status(), 'POST /catalog/quotes: без ключей честный failed-поиск').toBe(201)

  await expect(page).toHaveURL(/[?&]q=[^&]+/)

  // Снимок состояния, а не тест меню оформления: задаём режим темы до загрузки.
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((mode) => window.localStorage.setItem('autoparts-demo.invalid', mode), theme)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)

    const sourceList = page.getByRole('list', { name: 'Статусы источников' })
    await expect(sourceList.getByRole('listitem').filter({ hasText: 'нет доступа' })).toHaveCount(10)
    await expect(page.getByText('Предложений нет', { exact: true })).toBeVisible()
    await page.screenshot({ path: `${OUT_DIR}/procenka-blocked-${width}-${theme}.png`, fullPage: true })
  }
})
