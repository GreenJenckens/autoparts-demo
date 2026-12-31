/** Модель фото-сервера (10I1): HTTPS-origin по умолчанию, opt-in private, write-only ключ, check-статусы. */

import type { PhotoCheckStatus, PhotoSettingsDto } from './photo-library-api'
import { can, type Role } from './rbac'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'

export const PHOTO_STATUS_META: Record<PhotoCheckStatus, { label: string; tone: BadgeTone; description: string }> = {
  not_checked: {
    label: 'не проверено',
    tone: 'neutral',
    description: 'Подключение к фото-серверу ещё не проверялось.',
  },
  connected: {
    label: 'connected',
    tone: 'success',
    description: 'Фото-сервер ответил на проверку. Фото отдаются только через приватный прокси CRM (publishable=false).',
  },
  blocked_external: {
    label: 'blocked_external',
    tone: 'warning',
    description: 'Фото-сервер не подключён: нет URL/ключа или внешний сервис недоступен. Это не ошибка CRM.',
  },
  error: {
    label: 'ошибка проверки',
    tone: 'danger',
    description: 'Проверка завершилась ошибкой; фото не подменяются демонстрационными данными.',
  },
}

export function photoStatusMeta(status: string): { label: string; tone: BadgeTone; description: string } {
  return (
    PHOTO_STATUS_META[status as PhotoCheckStatus] ?? {
      label: 'ошибка проверки',
      tone: 'danger',
      description: 'Неизвестный статус проверки.',
    }
  )
}

export const PHOTO_PRIVATE_PROXY_NOTE =
  'Фото доступны только через приватный прокси CRM (/api/v1/catalog/photos/:sha256) с сессией: publishable=false. Публичного URL для Авито/внешнего мира CRM не выдаёт.'

export interface PhotoSettingsForm {
  enabled: boolean
  url: string
  apiKey: string
}

export function emptyPhotoSettingsForm(): PhotoSettingsForm {
  return { enabled: false, url: '', apiKey: '' }
}

export function photoSettingsToForm(settings: PhotoSettingsDto | null): PhotoSettingsForm {
  return {
    enabled: settings?.enabled ?? false,
    url: settings?.url ?? '',
    apiKey: '',
  }
}

const HOST_FORBIDDEN = /(?:^|\.)(?:localhost|local|internal|localdomain|home|lan)$/u
/** Явный allowlist двух адресов стенда AutoPartsDemo (не общий публичный диапазон). */

function isPrivateIpv4Host(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host)
  if (!match || !match.slice(1).every((part) => Number(part) <= 255)) return false
  const first = Number(match[1])
  const second = Number(match[2])

  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168) || first === 127
}

function strictOrigin(raw: string): string | null {
  const value = raw.trim()
  if (value.length === 0 || value.length > 1_000 || value !== raw) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  if (
    url.protocol !== 'https:' ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0 ||
    url.pathname !== '/' ||
    (url.port.length > 0 && url.port !== '443') ||
    !host.includes('.') ||
    host.endsWith('.') ||
    !/^[a-z0-9.-]+$/u.test(host) ||
    /^\d+(?:\.\d+){3}$/u.test(host) ||
    HOST_FORBIDDEN.test(host)
  ) {
    return null
  }
  return url.origin
}

/**
 * Строгий публичный HTTPS-origin по умолчанию; allowPrivate=true (серверный opt-in)
 * дополнительно принимает http, RFC1918/loopback/явные адреса стенда и порт.
 * path/query/hash/учётные данные запрещены всегда.
 */
export function normalizePhotoOrigin(raw: string, allowPrivate = false): string | null {
  if (!allowPrivate) return strictOrigin(raw)
  const value = raw.trim()
  if (value.length === 0 || value.length > 1_000 || value !== raw) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0 ||
    url.pathname !== '/'
  ) {
    return null
  }
  const host = url.hostname.toLowerCase()
  const hostAllowed =
    isPrivateIpv4Host(host) ||
    host === 'localhost' ||
    host === '[::1]' ||
    (url.protocol === 'https:' && host.includes('.') && !host.endsWith('.'))
  if (!hostAllowed) return null
  if (url.port.length > 0) {
    const port = Number(url.port)
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return null
  }
  return url.origin
}

export interface PhotoSettingsValidation {
  ok: boolean
  errors: { url?: string; apiKey?: string; enabled?: string }
  payload?: { enabled: boolean; url: string | null; apiKey?: string }
}

export function validatePhotoSettingsForm(
  form: PhotoSettingsForm,
  allowPrivateOrigin = false,
): PhotoSettingsValidation {
  const errors: PhotoSettingsValidation['errors'] = {}
  const url = form.url.trim()
  let normalized: string | null = null
  if (url.length > 0) {
    normalized = normalizePhotoOrigin(form.url, allowPrivateOrigin)
    if (normalized === null) {
      errors.url = allowPrivateOrigin
        ? 'Адрес фотобазы: HTTPS-origin или http/private origin без пути, query, учётных данных'
        : 'Адрес фотобазы: публичный HTTPS-origin без пути, query, учётных данных, порта и IP/localhost'
    }
  }
  if (form.enabled && normalized === null) errors.enabled = 'Для включения фото-сервера укажите корректный URL'
  const apiKey = form.apiKey
  if (apiKey.length > 0) {
    if (apiKey.length > 512 || /[\u0000-\u001f\u007f]/u.test(apiKey)) errors.apiKey = 'API-ключ: 1–512 символов без control-символов'
  }
  const ok = Object.keys(errors).length === 0
  return {
    ok,
    errors,
    ...(ok
      ? {
          payload: {
            enabled: form.enabled,
            url: normalized,
            ...(form.apiKey.length > 0 ? { apiKey: form.apiKey } : {}),
          },
        }
      : {}),
  }
}

export function canManagePhotoSettings(role: Role): boolean {
  return can(role, 'settings:manage')
}
