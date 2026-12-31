/**
 * Визуальные доказательства приёмки среза 1: CRM вход/оболочка/заглушка
 * и публичная заглушка сайта на ширинах 390 и 1440 в темах light/dark.
 *
 * Скриншоты сохраняются в `docs/evidence/acceptance/` (пути строятся от
 * корня репозитория — запускайте Playwright из корня).
 *
 * Сессия берётся через API (`loginApi`) и подкладывается в браузерный контекст
 * cookie — без лишней нагрузки на rate-limit входа. Тема задаётся через
 * `localStorage['autoparts-demo.invalid']` (тот же ключ, что использует оболочка).
 */
import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

import { SITE_URL } from './support/test-data'
import { ensureCompanyExists, resolveOwnerCredentials } from './support/setup'
import { loginApi } from './support/api'

const OUT_DIR = resolve(process.cwd(), 'docs', 'evidence', 'acceptance')
const CRM = 'http://127.0.0.1:5173'

async function setTheme(page: import('@playwright/test').Page, mode: 'light' | 'dark'): Promise<void> {
  await page.evaluate((theme) => window.localStorage.setItem('autoparts-demo.invalid', theme), mode)
  await page.reload({ waitUntil: 'domcontentloaded' })
}

test.describe('Приёмка: визуальные доказательства', () => {
  test('вход, оболочка, экран-заглушка и сайт (390/1440, light/dark)', async ({ browser }, testInfo) => {
    await mkdir(OUT_DIR, { recursive: true })

    const width = testInfo.project.name === '390' ? 390 : 1440
    const height = width === 390 ? 844 : 900

    await ensureCompanyExists()
    const credentials = await resolveOwnerCredentials()
    const api = await loginApi(credentials)
    expect(api.status, `вход владельца (${credentials.email}): ${JSON.stringify(api.body)}`).toBe(200)
    const storage = await api.context.storageState()
    await api.context.dispose()

    const context = await browser.newContext({ viewport: { width, height } })
    try {
      const page = await context.newPage()

      // --- Экран входа: тема задаётся до загрузки, чтобы не было «мигания» ---
      await page.goto(`${CRM}/login`, { waitUntil: 'domcontentloaded' })
      await setTheme(page, 'light')
      await expect(page.locator('input[name="email"]')).toBeVisible()
      await page.screenshot({ path: `${OUT_DIR}/crm-login-${width}-light.png`, fullPage: true })
      await setTheme(page, 'dark')
      await page.screenshot({ path: `${OUT_DIR}/crm-login-${width}-dark.png`, fullPage: true })

      // --- Оболочка CRM под владельцем ---
      await context.addCookies(storage.cookies)
      await page.goto(`${CRM}/`, { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('button', { name: /Меню пользователя/i })).toBeVisible({ timeout: 20_000 })
      await setTheme(page, 'light')
      await page.screenshot({ path: `${OUT_DIR}/crm-shell-${width}-light.png`, fullPage: true })
      await setTheme(page, 'dark')
      await page.screenshot({ path: `${OUT_DIR}/crm-shell-${width}-dark.png`, fullPage: true })

      // --- Один экран-заглушка (заказы) в обеих темах ---
      await page.goto(`${CRM}/orders`, { waitUntil: 'domcontentloaded' })
      await expect(page.locator('h1, h2').first()).toBeVisible({ timeout: 20_000 })
      await setTheme(page, 'dark')
      await page.screenshot({ path: `${OUT_DIR}/crm-stub-orders-${width}-dark.png`, fullPage: true })
      await setTheme(page, 'light')
      await page.screenshot({ path: `${OUT_DIR}/crm-stub-orders-${width}-light.png`, fullPage: true })

      // --- Публичная заглушка сайта ---
      await page.goto(`${SITE_URL}/`, { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('link', { name: 'Открыть каталог' })).toBeVisible()
      await page.screenshot({ path: `${OUT_DIR}/site-stub-${width}.png`, fullPage: true })
    } finally {
      await context.close()
    }
  })
})
