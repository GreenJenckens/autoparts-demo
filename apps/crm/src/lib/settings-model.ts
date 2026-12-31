/**
 * Модель настроек: вкладки по правам, сессии (браузер/IP/метки), профиль,
 * смена пароля, API-ключи и статусы интеграций.
 *
 * Чистые функции — их проверяют тесты; запросы живут в `settings-api.ts`.
 * Вкладки скрываются по правам, но сервер проверяет права независимо.
 */

import { SUPPLIER_FALLBACK_TITLES, SUPPLIER_IDS, type SupplierDto } from './catalog-api'
import { can, type Permission, type Role } from './rbac'

// ── вкладки ────────────────────────────────────────────────────────────────

export const SETTINGS_TABS = [
  { id: 'company', label: 'Компания', permission: 'settings:manage' },
  { id: 'profile', label: 'Профиль' },
  { id: 'sessions', label: 'Сессии' },
  { id: 'security', label: 'Безопасность' },
  { id: 'api-keys', label: 'API-ключи', ownerOnly: true },
  { id: 'integrations', label: 'Интеграции', permission: 'settings:manage' },
  { id: 'routes', label: 'Маршруты', permission: 'settings:manage' },
  { id: 'prices', label: 'Прайсы', permission: 'settings:manage' },
  { id: 'accounting', label: 'Обмен с 1С', permission: 'settings:manage' },
] as const

export type SettingsTabId = (typeof SETTINGS_TABS)[number]['id']

export interface SettingsTabView {
  id: SettingsTabId
  label: string
  permission?: Permission
  ownerOnly?: boolean
}

export function isSettingsTabId(value: unknown): value is SettingsTabId {
  return typeof value === 'string' && SETTINGS_TABS.some((tab) => tab.id === value)
}

/** Вкладка по умолчанию для роли: первая доступная. */
export function defaultSettingsTab(role: Role): SettingsTabId {
  const tabs = visibleSettingsTabs(role)
  return tabs[0]?.id ?? 'profile'
}

export function parseSettingsTab(value: unknown, role: Role): SettingsTabId {
  if (isSettingsTabId(value) && visibleSettingsTabs(role).some((tab) => tab.id === value)) {
    return value
  }
  return defaultSettingsTab(role)
}

export function visibleSettingsTabs(role: Role): SettingsTabView[] {
  return SETTINGS_TABS.filter((tab) => {
    if ('ownerOnly' in tab && tab.ownerOnly === true && role !== 'owner') {
      return false
    }
    if ('permission' in tab && tab.permission !== undefined && !can(role, tab.permission)) {
      return false
    }
    return true
  }).map((tab) => ({ ...tab }))
}

// ── профиль и пароль ───────────────────────────────────────────────────────

export const PASSWORD_MIN_LENGTH = 10
export const PASSWORD_MAX_LENGTH = 200

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export interface ProfileForm {
  name: string
  email: string
  currentPassword: string
}

export interface ProfileFormValidation {
  ok: boolean
  errors: Partial<Record<keyof ProfileForm, string>>
  values: { name: string; email: string; currentPassword: string }
  nameChanged: boolean
  emailChanged: boolean
  /** Смена email требует текущий пароль (контракт §3.2). */
  requiresPassword: boolean
}

/** Проверка формы профиля: email — только с текущим паролем, email в нижнем регистре. */
export function validateProfileForm(form: ProfileForm, currentEmail: string): ProfileFormValidation {
  const errors: Partial<Record<keyof ProfileForm, string>> = {}
  const values = {
    name: form.name.trim(),
    email: form.email.trim().toLowerCase(),
    currentPassword: form.currentPassword,
  }

  if (values.name.length === 0) {
    errors.name = 'Укажите имя'
  } else if (values.name.length > 200) {
    errors.name = 'Имя — не длиннее 200 символов'
  }

  if (values.email.length === 0) {
    errors.email = 'Укажите email'
  } else if (!EMAIL_PATTERN.test(values.email) || values.email.length > 254) {
    errors.email = 'Похоже, это не email'
  }

  const emailChanged = values.email !== currentEmail.trim().toLowerCase()
  const nameChanged = values.name.length > 0
  const requiresPassword = emailChanged

  if (requiresPassword && values.currentPassword.length === 0) {
    errors.currentPassword = 'Для смены email введите текущий пароль'
  }

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    values,
    nameChanged,
    emailChanged,
    requiresPassword,
  }
}

export interface PasswordForm {
  currentPassword: string
  newPassword: string
  confirmPassword: string
}

export interface PasswordFormValidation {
  ok: boolean
  errors: Partial<Record<keyof PasswordForm, string>>
  values: { currentPassword: string; newPassword: string }
}

/** Смена пароля: длина по серверной схеме (10..200) и подтверждение. */
export function validatePasswordForm(form: PasswordForm): PasswordFormValidation {
  const errors: Partial<Record<keyof PasswordForm, string>> = {}
  const values = { currentPassword: form.currentPassword, newPassword: form.newPassword }

  if (values.currentPassword.length === 0) {
    errors.currentPassword = 'Введите текущий пароль'
  }
  if (values.newPassword.length < PASSWORD_MIN_LENGTH) {
    errors.newPassword = `Пароль должен быть не короче ${PASSWORD_MIN_LENGTH} символов`
  } else if (values.newPassword.length > PASSWORD_MAX_LENGTH) {
    errors.newPassword = `Пароль — не длиннее ${PASSWORD_MAX_LENGTH} символов`
  } else if (values.currentPassword.length > 0 && values.newPassword === values.currentPassword) {
    errors.newPassword = 'Новый пароль совпадает с текущим'
  }
  if (form.confirmPassword !== values.newPassword) {
    errors.confirmPassword = 'Пароли не совпадают'
  }

  return { ok: Object.keys(errors).length === 0, errors, values }
}

// ── сессии ─────────────────────────────────────────────────────────────────

export interface SessionDto {
  id: string
  createdAt: string | null
  expiresAt: string | null
  ip: string | null
  userAgent: string | null
  current: boolean
}

export interface SessionView {
  id: string
  createdAtLabel: string
  expiresAtLabel: string | null
  ipLabel: string
  browserLabel: string
  current: boolean
}

const BROWSERS: readonly { pattern: RegExp; label: string }[] = [
  { pattern: /YaBrowser/i, label: 'Яндекс.Браузер' },
  { pattern: /Edg\//i, label: 'Edge' },
  { pattern: /OPR\/|Opera/i, label: 'Opera' },
  { pattern: /Firefox\//i, label: 'Firefox' },
  { pattern: /Chrome\//i, label: 'Chrome' },
  { pattern: /Safari\//i, label: 'Safari' },
]

const PLATFORMS: readonly { pattern: RegExp; label: string }[] = [
  { pattern: /Android/i, label: 'Android' },
  { pattern: /iPhone|iPad|iPod/i, label: 'iOS' },
  { pattern: /Windows/i, label: 'Windows' },
  { pattern: /Mac OS X|Macintosh/i, label: 'macOS' },
  { pattern: /Linux/i, label: 'Linux' },
]

/** Человеческое описание браузера и ОС из User-Agent; без UA — честное «не определён». */
export function describeUserAgent(userAgent: string | null | undefined): string {
  const ua = typeof userAgent === 'string' ? userAgent : ''
  if (ua.length === 0) {
    return 'Браузер не определён'
  }
  const browser = BROWSERS.find((entry) => entry.pattern.test(ua))?.label
  const platform = PLATFORMS.find((entry) => entry.pattern.test(ua))?.label
  if (browser && platform) {
    return `${browser} · ${platform}`
  }
  return browser ?? platform ?? 'Браузер не определён'
}

/** «06.11.2026, 14:05»; некорректная дата → «—», а не Invalid Date. */
export function formatSessionDateTime(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return '—'
  }
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  } catch {
    return '—'
  }
}

export function toSessionView(session: SessionDto): SessionView {
  return {
    id: session.id,
    createdAtLabel: formatSessionDateTime(session.createdAt),
    expiresAtLabel: session.expiresAt ? formatSessionDateTime(session.expiresAt) : null,
    ipLabel: session.ip && session.ip.length > 0 ? session.ip : 'IP не записан',
    browserLabel: describeUserAgent(session.userAgent),
    current: session.current,
  }
}

// ── API-ключи ──────────────────────────────────────────────────────────────

export interface ApiKeyDto {
  id: string
  name: string
  prefix: string
  scopes: string[]
  createdAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
}

export interface ApiKeyView {
  id: string
  name: string
  prefixLabel: string
  scopesLabel: string
  createdAtLabel: string
  lastUsedLabel: string
  revoked: boolean
}

/** Сырой ключ показывается один раз; здесь только безопасная метка префикса. */
export function apiKeyPrefixLabel(prefix: string): string {
  return prefix.length > 0 ? `pa_${prefix}_…` : 'pa_…'
}

export function toApiKeyView(key: ApiKeyDto): ApiKeyView {
  const revoked = key.revokedAt !== null
  return {
    id: key.id,
    name: key.name,
    prefixLabel: apiKeyPrefixLabel(key.prefix),
    scopesLabel: key.scopes.length > 0 ? key.scopes.join(', ') : '—',
    createdAtLabel: formatSessionDateTime(key.createdAt),
    lastUsedLabel: revoked
      ? `отозван ${formatSessionDateTime(key.revokedAt)}`
      : key.lastUsedAt
        ? `использован ${formatSessionDateTime(key.lastUsedAt)}`
        : 'ещё не использовался',
    revoked,
  }
}

// ── интеграции ─────────────────────────────────────────────────────────────

export type IntegrationKind = 'supplier' | 'fapi' | 'terminal' | 'fiscal'

export const INTEGRATION_KIND_LABELS: Record<IntegrationKind, string> = {
  supplier: 'Поставщик',
  fapi: 'FAPI (аналоги)',
  terminal: 'Терминал Альфа-Банка',
  fiscal: 'КОМТЕТ / ОФД',
}

export type IntegrationStatus = 'ready' | 'blocked_external' | 'error' | 'disabled' | 'unknown'

export interface IntegrationView {
  id: string
  title: string
  kind: IntegrationKind
  status: IntegrationStatus
  statusLabel: string
  tone: 'success' | 'warning' | 'danger' | 'neutral'
  reason: string | null
  missing: string[]
  /** `api` — реальный статус из API; `static` — справочно, статус-эндпоинта нет. */
  source: 'api' | 'static'
  /** Для поставщиков: включено ли подключение (null — статус не получен). */
  enabled?: boolean | null
  /** Для поставщиков: на сервере есть зашифрованный секрет (значение не отдаётся). */
  secretConfigured?: boolean
}

export const INTEGRATION_STATUS_META: Record<
  IntegrationStatus,
  { label: string; tone: IntegrationView['tone'] }
> = {
  ready: { label: 'подключено', tone: 'success' },
  blocked_external: { label: 'blocked_external', tone: 'warning' },
  error: { label: 'ошибка', tone: 'danger' },
  disabled: { label: 'отключено', tone: 'neutral' },
  unknown: { label: 'статус неизвестен', tone: 'neutral' },
}

export function integrationStatusView(status: IntegrationStatus): {
  label: string
  tone: IntegrationView['tone']
} {
  return INTEGRATION_STATUS_META[status]
}

function asIntegrationStatus(value: unknown): IntegrationStatus {
  return value === 'ready' ||
    value === 'blocked_external' ||
    value === 'error' ||
    value === 'disabled'
    ? value
    : 'unknown'
}

/** 8 поставщиков: реальные статусы из `GET /catalog/suppliers` (без выдуманных «подключено»). */
export function supplierIntegrationViews(suppliers: readonly SupplierDto[]): IntegrationView[] {
  const byId = new Map(suppliers.map((supplier) => [supplier.id, supplier]))
  return SUPPLIER_IDS.map((id) => {
    const supplier = byId.get(id)
    const status = supplier ? asIntegrationStatus(supplier.status) : 'unknown'
    const meta = integrationStatusView(status)
    const enabled = supplier?.enabled ?? false
    return {
      id,
      title: supplier?.title ?? SUPPLIER_FALLBACK_TITLES[id],
      kind: 'supplier',
      status,
      statusLabel: meta.label,
      tone: meta.tone,
      reason: supplier
        ? status === 'blocked_external'
          ? enabled
            ? 'Нет ключей/доступа в окружении API: адаптер честно отвечает blocked_external.'
            : 'Подключение отключено в настройках компании.'
          : status === 'error'
            ? 'Адаптер вернул ошибку. Повторите поиск в проценке.'
            : null
        : 'API не вернул статус поставщика.',
      missing: [],
      source: 'api',
      enabled: supplier?.enabled ?? null,
      secretConfigured: supplier?.secretConfigured ?? false,
    }
  })
}

/** Терминал/КОМТЕТ: реальный статус из `/terminal/status` и `/fiscal/status`. */
export function providerIntegrationView(
  kind: 'terminal' | 'fiscal',
  provider: { status: string; reason?: string; missing: readonly string[] } | null,
): IntegrationView {
  const status = asIntegrationStatus(provider?.status)
  const meta = integrationStatusView(status)
  return {
    id: kind,
    title: INTEGRATION_KIND_LABELS[kind],
    kind,
    status,
    statusLabel: meta.label,
    tone: meta.tone,
    reason: provider?.reason ?? 'Статус провайдера не получен от API.',
    missing: provider ? [...provider.missing] : [],
    source: 'api',
  }
}

/**
 * FAPI: отдельного статус-эндпоинта в контракте нет. Показываем справочную
 * запись `static` без выдуманного «подключено» и прямо говорим об этом в UI.
 */
export const FAPI_STATIC_VIEW: IntegrationView = {
  id: 'fapi',
  title: INTEGRATION_KIND_LABELS.fapi,
  kind: 'fapi',
  status: 'blocked_external',
  statusLabel: 'blocked_external',
  tone: 'warning',
  reason:
    'Отдельного статус-эндпоинта FAPI нет. В проценке аналоги FAPI отвечают blocked_external, если ключ не настроен в окружении API.',
  missing: ['FAPI_API_KEY'],
  source: 'static',
}

export interface IntegrationSummary {
  ready: number
  blocked: number
  error: number
  total: number
}

export function summarizeIntegrations(views: readonly IntegrationView[]): IntegrationSummary {
  return {
    ready: views.filter((view) => view.status === 'ready').length,
    blocked: views.filter((view) => view.status === 'blocked_external').length,
    error: views.filter((view) => view.status === 'error').length,
    total: views.length,
  }
}

/** Сводка одной строкой: «подключено 0 из 10 · blocked_external 9 · ошибок 1». */
export function integrationSummaryText(summary: IntegrationSummary): string {
  const parts = [`подключено ${summary.ready} из ${summary.total}`]
  if (summary.blocked > 0) {
    parts.push(`blocked_external ${summary.blocked}`)
  }
  if (summary.error > 0) {
    parts.push(`ошибок ${summary.error}`)
  }
  return parts.join(' · ')
}
