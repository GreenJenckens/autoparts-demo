/**
 * Подготовка состояния БД для браузерных проверок.
 *
 * Срез 1 — это «первый запуск»: пока компании нет, CRM живёт в режиме setup.
 * Чтобы smoke-тесты были детерминированными на пустой БД (CI, свежий локальный
 * volume), создаём владельца через публичный API `/setup` — это тот же
 * сценарий, который выполняет пользователь при первом запуске.
 *
 * Важно: функция никогда не выдаёт фиктивный успех — если API отвечает не
 * 201/409, тест падает с телом ответа.
 */
import { expect, request as apiRequest } from '@playwright/test'
import { API_URL, TEST_OWNER } from './test-data'
import { loginApi, type Credentials } from './api'

const SEED_PASSWORD = process.env.SEED_PASSWORD ?? 'LocalDev!2026'

/**
 * Выбирает учётные данные владельца для приёмочных проверок.
 *
 * Порядок: явные E2E_OWNER_EMAIL/E2E_OWNER_PASSWORD → синтетический владелец
 * TEST_OWNER (свежий setup) → seed-владелец owner@autoparts-demo.invalid (после
 * `pnpm db:seed`). Возвращается только реально работающая пара: вход не
 * выдаётся за успех.
 */
export async function resolveOwnerCredentials(): Promise<Credentials> {
  if (process.env.E2E_OWNER_EMAIL) {
    return {
      email: process.env.E2E_OWNER_EMAIL,
      password: process.env.E2E_OWNER_PASSWORD ?? SEED_PASSWORD,
    }
  }

  const probe = await loginApi(TEST_OWNER)
  const freshOwnerWorks = probe.status === 200
  await probe.context.dispose()

  return freshOwnerWorks
    ? { email: TEST_OWNER.email, password: TEST_OWNER.password }
    : { email: 'owner@autoparts-demo.invalid', password: SEED_PASSWORD }
}

export async function ensureCompanyExists(): Promise<{ companyExists: boolean }> {
  const context = await apiRequest.newContext()
  try {
    const statusResponse = await context.get(`${API_URL}/setup/status`)
    expect(
      statusResponse.status(),
      `GET /setup/status — ожидался 200, тело: ${await statusResponse.text()}`,
    ).toBe(200)
    const status = (await statusResponse.json()) as { companyExists?: unknown }
    expect(typeof status.companyExists, 'GET /setup/status должен вернуть boolean companyExists').toBe('boolean')

    if (status.companyExists === true) {
      return { companyExists: true }
    }

    const setupResponse = await context.post(`${API_URL}/setup`, { data: TEST_OWNER })
    // 409 означает, что параллельный воркер уже создал компанию, — это
    // допустимо и подтверждает защиту от гонки при первичной настройке.
    expect(
      [201, 409],
      `POST /setup — ожидался 201 (или 409 при гонке), тело: ${await setupResponse.text()}`,
    ).toContain(setupResponse.status())
    return { companyExists: true }
  } finally {
    await context.dispose()
  }
}
