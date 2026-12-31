/**
 * Публичная заглушка сайта `autoparts-demo.invalid` (срез 1).
 *
 * Проверяем публичный каталог и поиск, контакты
 * магазина и отсутствие внутренних утечек (CRM, поставщики, API).
 * Текст сравниваем в нижнем регистре и по цифрам телефона — форматирование
 * не должно ломать проверку.
 */
import { expect, test } from '@playwright/test'
import { SITE_URL } from './support/test-data'

const PHONE_DIGITS = '70000000001'

test.describe('Публичная заглушка сайта', () => {
  test('видны основной поиск, переход в каталог и контакты', async ({ page }) => {
    const response = await page.goto(`${SITE_URL}/`, { waitUntil: 'domcontentloaded' })
    expect(response?.status() ?? 0, 'GET / сайта должен отвечать 200').toBe(200)

    const body = page.locator('body')
    await expect(body, 'должен быть брендинг «AutoParts Demo»').toContainText('AutoParts Demo')
    await expect(page.getByRole('link', { name: 'Открыть каталог' })).toHaveAttribute('href', '/catalog')
    await expect(page.getByRole('search', { name: 'Поиск по артикулу' })).toBeVisible()
    await expect(body, 'должен быть адрес: Примероград').toContainText('Примероград')
    await expect(body, 'должен быть адрес: Демонстрационная 1').toContainText('Демонстрационная')

    const text = await body.innerText()
    const digits = text.replace(/\D+/g, '')
    expect(digits, 'телефон +7 000 000 0032 (в любом форматировании)').toContain(PHONE_DIGITS)

    await expect(body, 'должен быть email fixture-44@example.test').toContainText('fixture-44@example.test')
  })

  test('нет внутренних утечек: CRM, «поставщик», API', async ({ page }) => {
    await page.goto(`${SITE_URL}/`, { waitUntil: 'domcontentloaded' })
    const bodyText = (await page.locator('body').innerText()).toLowerCase()

    expect(bodyText, 'публичная страница не должна упоминать CRM').not.toMatch(/\bcrm\b/)
    expect(bodyText, 'публичная страница не должна упоминать поставщиков').not.toMatch(/поставщик/)
    expect(bodyText, 'публичная страница не должна упоминать API').not.toMatch(/\bapi\b/)

    const title = (await page.title()).toLowerCase()
    expect(title, 'title страницы не должен содержать CRM').not.toMatch(/\bcrm\b/)
  })
})
