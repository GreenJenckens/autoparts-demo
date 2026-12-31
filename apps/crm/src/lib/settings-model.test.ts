import { describe, expect, it } from 'vitest'

import type { SupplierDto } from './catalog-api'
import {
  FAPI_STATIC_VIEW,
  INTEGRATION_STATUS_META,
  apiKeyPrefixLabel,
  defaultSettingsTab,
  describeUserAgent,
  formatSessionDateTime,
  integrationSummaryText,
  integrationStatusView,
  parseSettingsTab,
  providerIntegrationView,
  supplierIntegrationViews,
  summarizeIntegrations,
  toApiKeyView,
  toSessionView,
  validatePasswordForm,
  validateProfileForm,
  visibleSettingsTabs,
  type ApiKeyDto,
  type SessionDto,
} from './settings-model'

describe('вкладки настроек по ролям', () => {
  it('владелец видит все 9 вкладок', () => {
    expect(visibleSettingsTabs('owner').map((tab) => tab.id)).toEqual([
      'company',
      'profile',
      'sessions',
      'security',
      'api-keys',
      'integrations',
      'routes',
      'prices',
      'accounting',
    ])
  })

  it('менеджер и бухгалтер видят только личные вкладки', () => {
    for (const role of ['manager', 'accountant'] as const) {
      expect(visibleSettingsTabs(role).map((tab) => tab.id)).toEqual(['profile', 'sessions', 'security'])
    }
  })

  it('недоступная вкладка из URL заменяется первой доступной', () => {
    expect(parseSettingsTab('company', 'manager')).toBe('profile')
    expect(parseSettingsTab('api-keys', 'accountant')).toBe('profile')
    expect(parseSettingsTab('sessions', 'manager')).toBe('sessions')
    expect(parseSettingsTab(undefined, 'owner')).toBe('company')
    expect(parseSettingsTab('unknown', 'owner')).toBe('company')
    expect(defaultSettingsTab('manager')).toBe('profile')
  })
})

describe('сессии: браузер, даты и метка текущей', () => {
  it('определяет браузер и ОС из User-Agent', () => {
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36')).toContain('Chrome')
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36')).toContain('Windows')
    expect(describeUserAgent('Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0')).toBe('Firefox · Linux')
    expect(describeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1) Version/18 Safari/604.1')).toContain('iOS')
    expect(describeUserAgent(null)).toBe('Браузер не определён')
    expect(describeUserAgent('')).toBe('Браузер не определён')
  })

  it('некорректная дата не превращается в Invalid Date', () => {
    expect(formatSessionDateTime('not-a-date')).toBe('—')
    expect(formatSessionDateTime(null)).toBe('—')
    expect(formatSessionDateTime('2026-11-06T08:05:00.000Z')).toMatch(/06\.11\.2026/)
  })

  it('маппит сессию: текущая, IP и браузер', () => {
    const session: SessionDto = {
      id: 's1',
      createdAt: '2026-11-06T08:05:00.000Z',
      expiresAt: '2026-11-13T08:05:00.000Z',
      ip: '127.0.0.1',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36',
      current: true,
    }
    const view = toSessionView(session)
    expect(view.current).toBe(true)
    expect(view.ipLabel).toBe('127.0.0.1')
    expect(view.browserLabel).toBe('Chrome · Windows')
    expect(view.createdAtLabel).toMatch(/06\.11\.2026/)
    expect(view.expiresAtLabel).toMatch(/13\.11\.2026/)

    const anonymous = toSessionView({ ...session, id: 's2', current: false, ip: null, userAgent: null })
    expect(anonymous.current).toBe(false)
    expect(anonymous.ipLabel).toBe('IP не записан')
    expect(anonymous.browserLabel).toBe('Браузер не определён')
  })
})

describe('профиль: смена email требует пароль', () => {
  it('имя без пароля допустимо', () => {
    const result = validateProfileForm({ name: 'Иван', email: 'fixture-76@example.test', currentPassword: '' }, 'fixture-76@example.test')
    expect(result.ok).toBe(true)
    expect(result.emailChanged).toBe(false)
    expect(result.requiresPassword).toBe(false)
  })

  it('смена email без текущего пароля отклоняется', () => {
    const result = validateProfileForm(
      { name: 'Иван', email: 'fixture-356@example.test', currentPassword: '' },
      'fixture-76@example.test',
    )
    expect(result.ok).toBe(false)
    expect(result.errors.currentPassword).toContain('текущий пароль')
    expect(result.emailChanged).toBe(true)
  })

  it('email нормализуется в нижний регистр, неверный формат — ошибка', () => {
    const result = validateProfileForm(
      { name: 'Иван', email: ' fixture-356@example.test ', currentPassword: 'secret-123' },
      'fixture-76@example.test',
    )
    expect(result.ok).toBe(true)
    expect(result.values.email).toBe('fixture-356@example.test')

    const invalid = validateProfileForm(
      { name: 'Иван', email: 'nope', currentPassword: 'secret-123' },
      'fixture-76@example.test',
    )
    expect(invalid.errors.email).toBeTruthy()
  })

  it('пустое имя — ошибка', () => {
    const result = validateProfileForm({ name: '  ', email: 'fixture-76@example.test', currentPassword: '' }, 'fixture-76@example.test')
    expect(result.ok).toBe(false)
    expect(result.errors.name).toBeTruthy()
  })
})

describe('смена пароля', () => {
  it('короткий пароль и несовпадение подтверждения отклоняются', () => {
    const short = validatePasswordForm({ currentPassword: 'old-password', newPassword: 'short', confirmPassword: 'short' })
    expect(short.ok).toBe(false)
    expect(short.errors.newPassword).toContain('10')

    const mismatch = validatePasswordForm({
      currentPassword: 'old-password',
      newPassword: 'new-password-123',
      confirmPassword: 'new-password-124',
    })
    expect(mismatch.errors.confirmPassword).toBeTruthy()
  })

  it('совпадение с текущим паролем — ошибка, корректная пара проходит', () => {
    const same = validatePasswordForm({
      currentPassword: 'same-password-1',
      newPassword: 'same-password-1',
      confirmPassword: 'same-password-1',
    })
    expect(same.errors.newPassword).toContain('совпадает')

    const ok = validatePasswordForm({
      currentPassword: 'old-password-1',
      newPassword: 'new-password-2',
      confirmPassword: 'new-password-2',
    })
    expect(ok.ok).toBe(true)
    expect(ok.values).toEqual({ currentPassword: 'old-password-1', newPassword: 'new-password-2' })
  })
})

describe('API-ключи: префикс и статус', () => {
  const base: ApiKeyDto = {
    id: 'k1',
    name: 'Сайт',
    prefix: 'ab12cd34',
    scopes: ['company:read'],
    createdAt: '2026-11-06T08:05:00.000Z',
    lastUsedAt: null,
    revokedAt: null,
  }

  it('показывает только префикс, не полный секрет', () => {
    expect(apiKeyPrefixLabel('ab12cd34')).toBe('pa_ab12cd34_…')
    expect(apiKeyPrefixLabel('')).toBe('pa_…')
  })

  it('различает активный и отозванный ключ', () => {
    const active = toApiKeyView(base)
    expect(active.revoked).toBe(false)
    expect(active.lastUsedLabel).toBe('ещё не использовался')
    expect(active.scopesLabel).toBe('company:read')

    const revoked = toApiKeyView({ ...base, revokedAt: '2026-11-06T09:00:00.000Z' })
    expect(revoked.revoked).toBe(true)
    expect(revoked.lastUsedLabel).toContain('отозван')
  })
})

describe('интеграции: честные статусы без «подключено»', () => {
  const suppliers: SupplierDto[] = [
    { id: 'rossko', title: 'ROSSKO', status: 'blocked_external', enabled: true, settings: null, secretConfigured: false },
    { id: 'voskhod', title: 'Восход-Авто', status: 'ready', enabled: true, settings: null, secretConfigured: true },
  ]

  it('10 поставщиков всегда в списке; отсутствующие — статус неизвестен, а не ready', () => {
    const views = supplierIntegrationViews(suppliers)
    expect(views).toHaveLength(10)
    expect(views[0]?.status).toBe('blocked_external')
    expect(views[1]?.status).toBe('ready')
    expect(views[2]?.status).toBe('unknown')
    expect(views[2]?.title).toBeTruthy()
  })

  it('пустой ответ API не превращается в «подключено»', () => {
    const views = supplierIntegrationViews([])
    expect(views).toHaveLength(10)
    expect(views.every((view) => view.status === 'unknown')).toBe(true)
    expect(views.every((view) => view.source === 'api')).toBe(true)
  })

  it('терминал и КОМТЕТ: статус провайдера и причина', () => {
    const terminal = providerIntegrationView('terminal', {
      status: 'blocked_external',
      reason: 'Нет ключей',
      missing: ['ALFA_TERMINAL_API_KEY'],
    })
    expect(terminal.statusLabel).toBe('blocked_external')
    expect(terminal.reason).toBe('Нет ключей')
    expect(terminal.missing).toEqual(['ALFA_TERMINAL_API_KEY'])

    const unknown = providerIntegrationView('fiscal', null)
    expect(unknown.status).toBe('unknown')
    expect(unknown.source).toBe('api')
  })

  it('FAPI помечен как справочная запись, а не как живой статус', () => {
    expect(FAPI_STATIC_VIEW.status).toBe('blocked_external')
    expect(FAPI_STATIC_VIEW.source).toBe('static')
    expect(FAPI_STATIC_VIEW.reason).toContain('статус-эндпоинта')
  })

  it('сводка и подписи статусов', () => {
    expect(integrationStatusView('ready').label).toBe('подключено')
    expect(INTEGRATION_STATUS_META.error.tone).toBe('danger')
    const summary = summarizeIntegrations([
      { ...FAPI_STATIC_VIEW },
      { ...FAPI_STATIC_VIEW, id: 'x', status: 'ready' },
      { ...FAPI_STATIC_VIEW, id: 'y', status: 'error' },
    ])
    expect(summary).toEqual({ ready: 1, blocked: 1, error: 1, total: 3 })
    expect(integrationSummaryText(summary)).toContain('подключено 1 из 3')
  })
})
