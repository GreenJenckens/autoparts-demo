/**
 * Приёмочные сценарии среза 1 (task-7): первичная настройка, вход/выход,
 * сессии, CSRF и RBAC на реальных HTTP-эндпоинтах + UI-вход/выход.
 *
 * Требования к окружению:
 * - API/CRM/сайт поднимает Playwright `webServer` (или уже запущенные dev-серверы);
 * - БД мигрирована; пустая БД допустима — владелец создаётся через публичный POST /setup;
 * - для RBAC-проверок нужны seed-пользователи (`pnpm db:seed`):
 *   manager@ / accountant@ / owner@autoparts-demo.invalid, пароль SEED_PASSWORD (default LocalDev!2026).
 *   Без них RBAC-тесты помечаются skipped с причиной (не fake-pass).
 *
 * Переменные окружения:
 *   E2E_OWNER_EMAIL / E2E_OWNER_PASSWORD — владелец, под которым проверяется UI
 *   (по умолчанию: синтетический владелец из support/test-data.ts либо seed-владелец).
 *
 * ВАЖНО: запросы к API используют полные URL. Путь с ведущим «/» в Playwright
 * резолвится от корня origin и терял бы префикс `/api/v1`.
 */
import { expect, request as apiRequest, test, type Page } from '@playwright/test'

import { API_URL, TEST_OWNER } from './support/test-data'
import { ensureCompanyExists, resolveOwnerCredentials } from './support/setup'
import {
  csrfTokenOf,
  errorCodeOf,
  loginApi,
  type ApiLoginResult,
  type Credentials,
} from './support/api'

const SEED_PASSWORD = process.env.SEED_PASSWORD ?? 'LocalDev!2026'
const SEEDED_MANAGER: Credentials = { email: 'manager@autoparts-demo.invalid', password: SEED_PASSWORD }
const SEEDED_ACCOUNTANT: Credentials = { email: 'accountant@autoparts-demo.invalid', password: SEED_PASSWORD }

/** API-сценарии достаточно прогнать один раз: проект 1440, второй проект — только UI. */
function apiOnly(): void {
  test.skip(test.info().project.name !== '1440', 'API-сценарии приёмки выполняются один раз (проект 1440)')
}

let ownerCredentials: Credentials

test.beforeAll(async () => {
  await ensureCompanyExists()
  ownerCredentials = await resolveOwnerCredentials()
})

async function loginSeeded(credentials: Credentials): Promise<ApiLoginResult | null> {
  const session = await loginApi(credentials)
  if (session.status === 401) {
    await session.context.dispose()
    return null
  }
  expect(session.status, `вход ${credentials.email}: ${JSON.stringify(session.body)}`).toBe(200)
  return session
}

test.describe('Приёмка: первичная настройка', () => {
  test('setup/status и запрет повторной настройки', async () => {
    apiOnly()
    const context = await apiRequest.newContext()
    try {
      const status = await context.get(`${API_URL}/setup/status`)
      expect(status.status(), await status.text()).toBe(200)
      const statusBody = (await status.json()) as { companyExists?: unknown }
      expect(statusBody.companyExists, 'после ensureCompanyExists компания должна существовать').toBe(true)

      const duplicate = await context.post(`${API_URL}/setup`, { data: TEST_OWNER })
      const duplicateText = await duplicate.text()
      expect(duplicate.status(), `повторный setup: ${duplicateText}`).toBe(409)
      expect(errorCodeOf(JSON.parse(duplicateText))).toBe('CONFLICT')
    } finally {
      await context.dispose()
    }
  })
})

test.describe('Приёмка: вход, сессия, CSRF, выход', () => {
  test('login → me → CSRF-защита → logout → 401', async () => {
    apiOnly()
    // fresh: проверяем реальный POST /auth/login и CSRF, а не shortcut тестовых сессий.
    const session = await loginApi(ownerCredentials, { fresh: true })
    expect(session.status, `вход: ${JSON.stringify(session.body)}`).toBe(200)
    const loginBody = session.body as { user?: { role?: string; email?: string } }
    expect(loginBody.user?.role, 'владелец должен иметь роль owner').toBe('owner')
    expect(loginBody.user?.email?.toLowerCase()).toBe(ownerCredentials.email.toLowerCase())

    const context = session.context
    try {
      const me = await context.get(`${API_URL}/auth/me`)
      expect(me.status(), await me.text()).toBe(200)
      const meBody = (await me.json()) as { user?: unknown; company?: { id?: unknown } }
      expect(meBody.user, '/auth/me должен вернуть пользователя').toBeTruthy()
      expect(typeof meBody.company?.id, '/auth/me должен вернуть компанию').toBe('string')

      const csrfToken = session.csrfToken ?? (await csrfTokenOf(context))
      expect(csrfToken, 'сервер обязан выдать cookie csrf_token').toBeTruthy()

      // Небезопасный метод без CSRF-заголовка отклоняется, сессия не рвётся.
      const logoutNoCsrf = await context.post(`${API_URL}/auth/logout`)
      const noCsrfBody: unknown = await logoutNoCsrf.json().catch(() => null)
      expect(logoutNoCsrf.status(), 'logout без CSRF должен быть отклонён').toBe(403)
      expect(errorCodeOf(noCsrfBody)).toBe('FORBIDDEN')
      expect(String((noCsrfBody as { error?: { message?: string } }).error?.message)).toContain('CSRF')

      const stillAuthenticated = await context.get(`${API_URL}/auth/me`)
      expect(stillAuthenticated.status(), 'отказ CSRF не должен разлогинивать').toBe(200)

      const logout = await context.post(`${API_URL}/auth/logout`, {
        headers: { 'x-csrf-token': csrfToken as string },
      })
      expect(logout.status(), await logout.text()).toBe(204)

      const afterLogout = await context.get(`${API_URL}/auth/me`)
      expect(afterLogout.status(), 'после выхода сессия недействительна').toBe(401)
      expect(errorCodeOf(await afterLogout.json())).toBe('UNAUTHORIZED')
    } finally {
      await context.dispose()
    }
  })
})

test.describe('Приёмка: RBAC (реальные эндпоинты среза 1)', () => {
  test('manager: /staff и /staff/invites → 403 FORBIDDEN', async () => {
    apiOnly()
    const session = await loginSeeded(SEEDED_MANAGER)
    test.skip(session === null, 'seed-пользователи не созданы: выполните pnpm db:seed (dev-only)')
    if (session === null) return

    try {
      const staff = await session.context.get(`${API_URL}/staff`)
      const staffBody: unknown = await staff.json().catch(() => null)
      expect(staff.status(), 'manager не имеет staff:read').toBe(403)
      expect(errorCodeOf(staffBody)).toBe('FORBIDDEN')

      const csrfToken = session.csrfToken ?? (await csrfTokenOf(session.context))
      expect(csrfToken, 'CSRF-cookie нужна для небезопасного метода').toBeTruthy()
      const invite = await session.context.post(`${API_URL}/staff/invites`, {
        headers: { 'x-csrf-token': csrfToken as string },
        data: { email: 'invite.manager.acceptance@autoparts-demo.invalid', role: 'manager' },
      })
      const inviteText = await invite.text()
      expect(invite.status(), `manager POST /staff/invites: ${inviteText}`).toBe(403)
      expect(errorCodeOf(JSON.parse(inviteText))).toBe('FORBIDDEN')
      expect(inviteText, '403 должен быть по правам, а не по CSRF').not.toContain('CSRF')
    } finally {
      await session.context.dispose()
    }
  })

  test('accountant: /staff и /staff/invites → 403 FORBIDDEN (складского API в срезе 1 нет — N/A)', async () => {
    apiOnly()
    const session = await loginSeeded(SEEDED_ACCOUNTANT)
    test.skip(session === null, 'seed-пользователи не созданы: выполните pnpm db:seed (dev-only)')
    if (session === null) return

    try {
      const staff = await session.context.get(`${API_URL}/staff`)
      expect(staff.status(), 'accountant не имеет staff:read').toBe(403)
      expect(errorCodeOf(await staff.json().catch(() => null))).toBe('FORBIDDEN')

      const csrfToken = session.csrfToken ?? (await csrfTokenOf(session.context))
      const invite = await session.context.post(`${API_URL}/staff/invites`, {
        headers: { 'x-csrf-token': csrfToken as string },
        data: { email: 'invite.accountant.acceptance@autoparts-demo.invalid', role: 'accountant' },
      })
      const inviteText = await invite.text()
      expect(invite.status(), `accountant POST /staff/invites: ${inviteText}`).toBe(403)
      expect(errorCodeOf(JSON.parse(inviteText))).toBe('FORBIDDEN')
      expect(inviteText, '403 должен быть по правам, а не по CSRF').not.toContain('CSRF')
    } finally {
      await session.context.dispose()
    }
  })
})

test.describe('Приёмка UI: вход и выход', () => {
  async function loginThroughUi(page: Page): Promise<void> {
    await page.goto('/login', { waitUntil: 'domcontentloaded' })
    await page.locator('input[name="email"]').fill(ownerCredentials.email)
    await page.locator('input[name="password"]').fill(ownerCredentials.password)
    await page.getByRole('button', { name: /^войти$/i }).click()

    await expect(page, 'после входа должен открыться не /login').not.toHaveURL(/\/login$/, { timeout: 20_000 })
    // :visible — на 390 px боковая навигация живёт в закрытом drawer и не видна.
    await expect(page.locator('main:visible').first(), 'оболочка CRM должна отрендериться').toBeVisible()
    await expect(page.getByRole('button', { name: /Меню пользователя/i })).toBeVisible()
  }

  test('вход владельца и выход через меню пользователя', async ({ page }) => {
    await loginThroughUi(page)

    await page.getByRole('button', { name: /Меню пользователя/i }).click()
    await page.getByRole('menuitem', { name: /Выйти/i }).click()

    await expect(page, 'после выхода должен открыться /login').toHaveURL(/\/login$/, { timeout: 20_000 })
    await expect(page.locator('input[name="email"]')).toBeVisible()
  })
})
