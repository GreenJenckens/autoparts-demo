import { useEffect, useSyncExternalStore, type ReactNode } from 'react'

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { rotateQueryClient } from './query-client'
import { isRole, type Role } from './rbac'

/**
 * Сессия сотрудника CRM: единственный источник состояния входа для провайдера,
 * guards маршрутов и экранов. Хранится вне React (module store), чтобы
 * `beforeLoad` TanStack Router мог дождаться `/auth/me` до отрисовки.
 */

export interface SessionUser {
  id: string
  email: string
  name: string
  role: Role
  status?: string
}

export interface SessionCompany {
  id: string
  name: string
  inn?: string | null
}

export type SessionState =
  | { status: 'loading' }
  | { status: 'anonymous' }
  | { status: 'authenticated'; user: SessionUser; company: SessionCompany }
  | { status: 'unavailable'; message: string; code: string }

interface AuthMeResponse {
  user?: unknown
  company?: unknown
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function readString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Проверяет и нормализует ответ `/auth/me`; неизвестную роль не «угадывает». */
export function normalizeSession(payload: unknown): SessionState {
  const root = asRecord(payload)
  const user = asRecord(root?.['user'])
  const company = asRecord(root?.['company'])

  if (!user || !company) {
    return {
      status: 'unavailable',
      message: 'Сервер вернул неожиданный ответ /auth/me. Обновите страницу.',
      code: 'INVALID_SESSION_RESPONSE',
    }
  }

  const id = readString(user, 'id')
  const email = readString(user, 'email')
  const name = readString(user, 'name')
  const role = user['role']

  if (!id || !email || !name || !isRole(role)) {
    return {
      status: 'unavailable',
      message: 'Сервер вернул сессию с неизвестной ролью или неполными данными.',
      code: 'INVALID_SESSION_RESPONSE',
    }
  }

  const companyId = readString(company, 'id')
  const companyName = readString(company, 'name')

  if (!companyId || !companyName) {
    return {
      status: 'unavailable',
      message: 'Сервер вернул неполные данные компании. Обновите страницу.',
      code: 'INVALID_SESSION_RESPONSE',
    }
  }

  const status = readString(user, 'status')
  const inn = typeof company['inn'] === 'string' ? company['inn'] : null

  return {
    status: 'authenticated',
    user: { id, email, name, role, ...(status ? { status } : {}) },
    company: { id: companyId, name: companyName, inn },
  }
}

// ── module store ────────────────────────────────────────────────────────────

let state: SessionState = { status: 'loading' }
const listeners = new Set<() => void>()
let inflight: Promise<SessionState> | null = null

let identity: string | null = null
let sessionEpoch = 0
function setState(next: SessionState): SessionState {
  if (next.status !== 'loading') {
    const id = next.status === 'authenticated' ? JSON.stringify([next.company.id, next.user.id, next.user.role]) : null
    if (identity !== id || next.status === 'anonymous') {
      rotateQueryClient()
    }
    identity = id
  }
  state = next
  for (const listener of listeners) {
    listener()
  }
  return state
}

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getSessionSnapshot(): SessionState {
  return state
}

async function loadSession(epoch: number): Promise<SessionState> {
  const finish = (next: SessionState) => epoch === sessionEpoch ? setState(next) : state
  setState({ status: 'loading' })
  try {
    const payload = await apiFetch<AuthMeResponse>('/auth/me', { skipUnauthorizedHandler: true })
    return finish(normalizeSession(payload))
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return finish({ status: 'anonymous' })
    }
    if (error instanceof ApiError && error.status === 403) {
      // Аккаунт деактивирован/заблокирован: не притворяемся, что вход возможен.
      return finish({ status: 'unavailable', message: describeApiError(error), code: error.code })
    }
    return finish({
      status: 'unavailable',
      message: describeApiError(error),
      code: error instanceof ApiUnavailableError ? error.code : error instanceof ApiError ? error.code : 'UNKNOWN',
    })
  }
}

/**
 * Гарантирует, что сессия проверена хотя бы один раз.
 * `force = true` перезапрашивает `/auth/me` (после входа/выхода/потери связи).
 */
export function ensureSession(force = false): Promise<SessionState> {
  if (!force && state.status !== 'loading') {
    return Promise.resolve(state)
  }
  if (inflight) {
    return inflight
  }
  const epoch = sessionEpoch
  inflight = loadSession(epoch).finally(() => {
    if (epoch === sessionEpoch) inflight = null
  })
  return inflight
}

export function refreshSession(): Promise<SessionState> {
  return ensureSession(true)
}

/** Локальный сброс после 401: сервер уже сказал, что сессии нет. */
export function resetSession(): void {
  sessionEpoch++
  inflight = null
  setState({ status: 'anonymous' })
}

/**
 * Точечное обновление данных компании в уже загруженной сессии.
 *
 * Нужно после PATCH реквизитов: полный `refreshSession()` переводит состояние
 * в `loading`, из-за чего оболочка размонтирует страницу и теряет уведомление
 * «сохранено». Здесь обновляем только изменившиеся поля без сетевого запроса.
 */
export function updateSessionCompany(patch: Partial<SessionCompany>): void {
  if (state.status !== 'authenticated') {
    return
  }
  setState({ ...state, company: { ...state.company, ...patch } })
}

/** Точечное обновление профиля пользователя (имя/email) без мигания загрузки. */
export function updateSessionUser(patch: Partial<SessionUser>): void {
  if (state.status !== 'authenticated') {
    return
  }
  setState({ ...state, user: { ...state.user, ...patch } })
}

/** Второй шаг входа: сервер вернул challenge вместо сессии. */
export interface TwoFactorChallenge {
  twoFactorRequired: true
  challengeToken: string
}

interface LoginResponse {
  twoFactorRequired?: unknown
  challengeToken?: unknown
}

/** Вход по email/паролю. Ошибки (401/429/сеть) пробрасываются в форму. */
export async function loginWithPassword(
  email: string,
  password: string,
): Promise<SessionUser | TwoFactorChallenge> {
  const response = await apiFetch<LoginResponse>('/auth/login', {
    method: 'POST',
    json: { email: email.trim().toLowerCase(), password },
    skipUnauthorizedHandler: true,
  })

  if (response.twoFactorRequired === true) {
    if (typeof response.challengeToken !== 'string' || response.challengeToken.length === 0) {
      throw new ApiError({
        code: 'INVALID_2FA_RESPONSE',
        message: 'Сервер запросил 2FA, но не вернул challenge. Обновите страницу.',
        status: 500,
      })
    }

    return { twoFactorRequired: true, challengeToken: response.challengeToken }
  }

  const next = await refreshSession()
  if (next.status !== 'authenticated') {
    throw new ApiError({
      code: 'SESSION_NOT_ESTABLISHED',
      message: 'Вход выполнен, но сессия не установилась. Проверьте cookie и CORS на сервере.',
      status: 401,
    })
  }
  return next.user
}

/** Второй шаг: одноразовый код TOTP/recovery. */
export async function loginWithTotp(challengeToken: string, code: string): Promise<SessionUser> {
  await apiFetch('/auth/login/totp', {
    method: 'POST',
    json: { challengeToken, code },
    skipUnauthorizedHandler: true,
  })

  const next = await refreshSession()
  if (next.status !== 'authenticated') {
    throw new ApiError({
      code: 'SESSION_NOT_ESTABLISHED',
      message: 'Код принят, но сессия не установилась. Проверьте cookie и CORS на сервере.',
      status: 401,
    })
  }
  return next.user
}

/** Выход: только после подтверждения сервера чистим локальную сессию. */
export async function logoutSession(): Promise<void> {
  await apiFetch('/auth/logout', { method: 'POST' })
  resetSession()
}

export function useSession(): SessionState {
  return useSyncExternalStore(subscribeSession, getSessionSnapshot, getSessionSnapshot)
}

export function useSessionUser(): SessionUser | null {
  const session = useSession()
  return session.status === 'authenticated' ? session.user : null
}

/** Провайдер сессии: запускает проверку `/auth/me` один раз при старте приложения. */
export function SessionProvider({ children }: { children: ReactNode }) {
  // Guards маршрутов уже вызывают ensureSession(); этот вызов — страховка для
  // экранов вне guard-цепочки, дедуплицируется общим in-flight промисом.
  useEffect(() => {
    void ensureSession()
  }, [])
  return <>{children}</>
}
