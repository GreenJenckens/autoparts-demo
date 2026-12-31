/**
 * HTTP-клиент CRM.
 *
 * Контракт среза 1 (docs/contracts/foundation-contract.md):
 * - production: API на текущем origin; dev: отдельный локальный порт 3001;
 * - cookie-сессия: `credentials: 'include'`;
 * - CSRF: double-submit токен из cookie `csrf_token` в заголовке `x-csrf-token`
 *   для всех небезопасных методов, кроме `/setup` и `/auth/login`;
 * - ошибки всегда `{ error: { code, message, requestId } }` — UI показывает код
 *   и человеческий текст, а не «пустой успех»;
 * - 401 уводит на `/login` через глобальный обработчик (кроме проверки сессии).
 *
 * Если сервер недоступен, бросается `ApiUnavailableError`; UI обязан показать
 * честное состояние недоступности и не подставлять фиктивные данные.
 */

/** Не отправляем пользователей production-сборки на loopback их компьютера. */
export function resolveApiBase(configured: string | undefined, production: boolean): string {
  const override = configured?.trim()
  if (override) return normalizeBase(override)
  return production ? '/api/v1' : 'http://127.0.0.1:3001/api/v1'
}

export const API_BASE_URL = resolveApiBase(import.meta.env.VITE_API_BASE, import.meta.env.PROD)

export const CSRF_COOKIE_NAME = 'csrf_token'
export const CSRF_HEADER_NAME = 'x-csrf-token'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
/** Пути, для которых сервер не требует CSRF-токен (контракт среза 1). */
const CSRF_EXEMPT_PATHS = ['/setup', '/auth/login', '/auth/login/totp']

function normalizeBase(base: string): string {
  const trimmed = base.trim()
  return trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed
}

export interface ApiErrorBody {
  code?: string
  message?: string
  requestId?: string
}

/**
 * Боевые маршруты Fastify отдают `{ error: { code, message, requestId } }`,
 * а часть контрактов (включая ИИ-подбор) описывает плоский `{ code, message }`.
 * Поддерживаем оба варианта, не меняя ApiError-контракт для вызывающего кода.
 */
interface ApiErrorEnvelope extends ApiErrorBody {
  error?: ApiErrorBody
}

/** Ошибка API с машиночитаемым кодом и человеческим сообщением. */
export class ApiError extends Error {
  readonly code: string
  readonly status: number
  readonly requestId?: string

  constructor(options: { code: string; message: string; status: number; requestId?: string }) {
    super(options.message)
    this.name = 'ApiError'
    this.code = options.code
    this.status = options.status
    if (options.requestId !== undefined) {
      this.requestId = options.requestId
    }
  }
}

/** Сервер не ответил (сеть, CORS, сервер не запущен) — это не «неверный пароль». */
export class ApiUnavailableError extends Error {
  readonly code = 'API_UNAVAILABLE'

  constructor(message = 'Нет связи с сервером. Проверьте, запущен ли API.', options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ApiUnavailableError'
  }
}

export type ApiRequestInit = RequestInit & {
  /** JSON-тело запроса; выставляет content-type и сериализует. */
  json?: unknown
  /**
   * Не дёргать глобальный обработчик 401. Нужно для проверки сессии
   * (`/auth/me`) и входа: 401 там — ожидаемый ответ, а не истёкшая сессия.
   */
  skipUnauthorizedHandler?: boolean
}

type UnauthorizedHandler = (error: ApiError) => void

let unauthorizedHandler: UnauthorizedHandler | null = null

/** Глобальная реакция на 401: сброс сессии + переход на /login. */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler
}

/** Читает cookie по имени; в браузере с запретом cookie вернёт null. */
export function getCookie(name: string): string | null {
  if (typeof document === 'undefined' || !document.cookie) {
    return null
  }
  const prefix = `${name}=`
  for (const chunk of document.cookie.split(';')) {
    const entry = chunk.trim()
    if (entry.startsWith(prefix)) {
      try {
        return decodeURIComponent(entry.slice(prefix.length))
      } catch {
        return entry.slice(prefix.length)
      }
    }
  }
  return null
}

export function getCsrfToken(): string | null {
  return getCookie(CSRF_COOKIE_NAME)
}

function isCsrfExempt(path: string): boolean {
  const pathname = path.startsWith('http') ? new URL(path).pathname : path.split('?')[0] ?? path
  return CSRF_EXEMPT_PATHS.some((exempt) => pathname === exempt || pathname.endsWith(exempt))
}

function buildUrl(path: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path
  }
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`
}

async function readErrorEnvelope(response: Response): Promise<ApiErrorEnvelope> {
  try {
    const text = await response.text()
    if (!text) {
      return {}
    }
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed === 'object' && parsed !== null) {
      return parsed as ApiErrorEnvelope
    }
    return {}
  } catch {
    return {}
  }
}

function fallbackMessage(status: number): string {
  if (status === 401) return 'Требуется вход в систему.'
  if (status === 403) return 'Недостаточно прав для этого действия.'
  if (status === 404) return 'Запись не найдена.'
  if (status === 409) return 'Конфликт данных. Обновите страницу и попробуйте снова.'
  if (status === 429) return 'Слишком много запросов. Подождите и повторите.'
  if (status >= 500) return 'Ошибка на сервере. Попробуйте позже.'
  return `Запрос отклонён (код ${status}).`
}

/**
 * Запрос к API. Возвращает разобранный JSON (или undefined для 204).
 * Бросает `ApiError` для HTTP-ошибок и `ApiUnavailableError` при отсутствии сети.
 */
export async function apiFetch<T>(path: string, init: ApiRequestInit = {}): Promise<T> {
  const { json, skipUnauthorizedHandler = false, headers: initHeaders, ...rest } = init
  const method = (rest.method ?? (json !== undefined ? 'POST' : 'GET')).toUpperCase()
  const headers = new Headers(initHeaders)

  if (json !== undefined) {
    headers.set('content-type', 'application/json')
  }

  if (!SAFE_METHODS.has(method) && !isCsrfExempt(path)) {
    const token = getCsrfToken()
    if (token) {
      headers.set(CSRF_HEADER_NAME, token)
    }
  }

  const url = buildUrl(path)
  const request: RequestInit = {
    ...rest,
    method,
    headers,
    credentials: rest.credentials ?? 'include',
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  }

  let response: Response
  try {
    response = await fetch(url, request)
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'AbortError') {
      throw cause
    }
    throw new ApiUnavailableError(undefined, { cause })
  }

  if (!response.ok) {
    const envelope = await readErrorEnvelope(response)
    const detail = envelope.error ?? envelope
    const error = new ApiError({
      code: detail.code ?? `HTTP_${response.status}`,
      message: detail.message ?? fallbackMessage(response.status),
      status: response.status,
      requestId: detail.requestId,
    })

    if (response.status === 401 && !skipUnauthorizedHandler) {
      unauthorizedHandler?.(error)
    }
    throw error
  }

  if (response.status === 204) {
    return undefined as T
  }

  const text = await response.text()
  if (!text) {
    return undefined as T
  }

  try {
    return JSON.parse(text) as T
  } catch {
    throw new ApiError({
      code: 'INVALID_RESPONSE',
      message: 'Сервер вернул неожиданный ответ. Обновите страницу.',
      status: response.status,
    })
  }
}

export interface DownloadedFile {
  blob: Blob
  /** Имя файла из Content-Disposition, если сервер его прислал. */
  filename: string | null
}

function parseContentDispositionFilename(disposition: string): string | null {
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition)
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1].trim())
    } catch {
      return utf8[1].trim()
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition)
  return plain?.[1]?.trim() ?? null
}

/**
 * Скачивание файла через API (cookie отправляются, JSON-ошибки разбираются).
 * Нужен для документов: файл отдаётся только с сессией и проверкой компании.
 */
export async function apiDownloadFile(
  path: string,
  init: Omit<ApiRequestInit, 'json'> = {},
): Promise<DownloadedFile> {
  const { skipUnauthorizedHandler = false, headers: initHeaders, ...rest } = init
  const method = (rest.method ?? 'GET').toUpperCase()
  const headers = new Headers(initHeaders)
  const url = buildUrl(path)

  let response: Response
  try {
    response = await fetch(url, {
      ...rest,
      method,
      headers,
      credentials: rest.credentials ?? 'include',
    })
  } catch (cause) {
    throw new ApiUnavailableError(undefined, { cause })
  }

  if (!response.ok) {
    const envelope = await readErrorEnvelope(response)
    const detail = envelope.error ?? envelope
    const error = new ApiError({
      code: detail.code ?? `HTTP_${response.status}`,
      message: detail.message ?? fallbackMessage(response.status),
      status: response.status,
      requestId: detail.requestId,
    })
    if (response.status === 401 && !skipUnauthorizedHandler) {
      unauthorizedHandler?.(error)
    }
    throw error
  }

  const disposition = response.headers.get('content-disposition')
  return {
    blob: await response.blob(),
    filename: disposition ? parseContentDispositionFilename(disposition) : null,
  }
}

/** Единое человеческое описание ошибки для экранов состояния. */
export function describeApiError(error: unknown): string {  if (error instanceof ApiError) {
    if (error.status === 401) return 'Неверный email или пароль.'
    if (error.status === 403) return 'Недостаточно прав для этого действия.'
    if (error.status === 429) return 'Слишком много попыток. Подождите минуту и повторите.'
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером API. Проверьте, что сервер запущен, и повторите попытку.'
  }
  if (error instanceof Error && error.message) {
    return error.message
  }
  return 'Неизвестная ошибка. Попробуйте ещё раз.'
}
