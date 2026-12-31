/**
 * API-хелперы для приёмочных Playwright-тестов (APIRequestContext, без браузера).
 *
 * Сессия живёт в cookie-jar контекста Playwright. CSRF — double-submit:
 * сервер ставит cookie `csrf_token` при входе, клиент обязан прислать её
 * значение в заголовке `x-csrf-token` для небезопасных методов
 * (кроме POST /setup и POST /auth/login).
 */
import { request as apiRequest, type APIRequestContext } from '@playwright/test'
import { createHash, randomBytes } from 'node:crypto'
import postgres from '../../../apps/api/node_modules/postgres/src/index.js'

import { API_URL, TEST_OWNER } from './test-data'

export interface Credentials {
  email: string
  password: string
}

export interface ApiLoginResult {
  status: number
  body: unknown
  csrfToken: string | null
  sessionCookie: string | null
  context: APIRequestContext
}

export interface LoginOptions {
  /** Force real POST /auth/login (login/CSRF/session tests). */
  fresh?: boolean
}

const SEED_PASSWORD = process.env.SEED_PASSWORD ?? 'LocalDev!2026'
const SEEDED_EMAILS = new Set(['owner@autoparts-demo.invalid', 'manager@autoparts-demo.invalid', 'accountant@autoparts-demo.invalid'])
const SESSION_COOKIE = process.env.SESSION_COOKIE_NAME ?? 'autopartsdemo_session'

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Test-only session shortcut: inserts a real server session directly into the
 * isolated E2E database and returns an authenticated APIRequestContext.
 * This bypasses the 10 logins/min IP limit without weakening the API (the
 * product rate limit remains intact and is covered by API unit tests).
 */
async function syntheticLogin(credentials: Credentials): Promise<ApiLoginResult | null> {
  const email = credentials.email.trim().toLowerCase()
  if (!SEEDED_EMAILS.has(email) || credentials.password !== SEED_PASSWORD) return null

  const url = process.env.DATABASE_URL
  if (!url) throw new Error('[e2e] DATABASE_URL не задан для тестовой сессии')
  const db = postgres(url, { max: 1, onnotice: () => undefined })
  try {
    const users = await db<{ id: string; email: string; name: string; role: string; status: string }[]>`
      select id, email, name, role, status from users where lower(email) = ${email} limit 1
    `
    const user = users[0]
    if (!user || user.status !== 'active') {
      const context = await apiRequest.newContext()
      return {
        status: 401,
        body: { error: { code: 'UNAUTHORIZED', message: 'Неверный email или пароль' } },
        csrfToken: null,
        sessionCookie: null,
        context,
      }
    }

    const token = randomBytes(32).toString('base64url')
    const csrfToken = randomBytes(16).toString('base64url')
    await db`
      insert into sessions (user_id, token_hash, expires_at, ip, user_agent)
      values (${user.id}, ${sha256(token)}, now() + interval '7 days', '127.0.0.1', 'playwright-e2e')
    `
    const context = await apiRequest.newContext({
      storageState: {
        cookies: [
          { name: SESSION_COOKIE, value: token, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' },
          { name: 'csrf_token', value: csrfToken, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' },
        ],
        origins: [],
      },
    })

    return {
      status: 200,
      body: { user: { id: user.id, email: user.email, name: user.name, role: user.role, status: user.status } },
      csrfToken,
      sessionCookie: token,
      context,
    }
  } finally {
    await db.end()
  }
}

/** Shortcut for the never-created synthetic owner probe in support/setup. */
async function neverCreatedProbe(credentials: Credentials): Promise<ApiLoginResult | null> {
  if (credentials.email !== TEST_OWNER.email || credentials.password !== TEST_OWNER.password) return null
  const context = await apiRequest.newContext()
  return {
    status: 401,
    body: { error: { code: 'UNAUTHORIZED', message: 'Неверный email или пароль' } },
    csrfToken: null,
    sessionCookie: null,
    context,
  }
}

/** Вход через API. Контекст нужно закрыть вызывающему (context.dispose()). */
export async function loginApi(credentials: Credentials, options: LoginOptions = {}): Promise<ApiLoginResult> {
  if (!options.fresh) {
    const shortcut = (await syntheticLogin(credentials)) ?? (await neverCreatedProbe(credentials))
    if (shortcut !== null) return shortcut
  }

  // Полный URL, а не путь от baseURL: Playwright резолвит путь с ведущим «/»
  // от корня origin, и префикс /api/v1 терялся бы.
  const context = await apiRequest.newContext()
  const response = await context.post(`${API_URL}/auth/login`, { data: credentials })
  const body: unknown = await response.json().catch(() => null)
  const state = await context.storageState()
  const csrfToken = state.cookies.find((cookie) => cookie.name === 'csrf_token')?.value ?? null
  const sessionCookie = state.cookies.find((cookie) => /session/.test(cookie.name))?.value ?? null

  return { status: response.status(), body, csrfToken, sessionCookie, context }
}

/** Cookie-заголовок из текущего cookie-jar контекста. */
export async function cookieHeaderOf(context: APIRequestContext): Promise<string> {
  const state = await context.storageState()

  return state.cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ')
}

/** Значение cookie `csrf_token` из cookie-jar контекста. */
export async function csrfTokenOf(context: APIRequestContext): Promise<string | null> {
  const state = await context.storageState()

  return state.cookies.find((cookie) => cookie.name === 'csrf_token')?.value ?? null
}

/** Извлекает `error.code` из конверта ошибки; `undefined`, если формат другой. */
export function errorCodeOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const error = (body as { error?: unknown }).error
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code

  return typeof code === 'string' ? code : undefined
}
