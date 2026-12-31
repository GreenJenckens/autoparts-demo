import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { buildSettingsBoardCells, SettingsV2Hero, type SettingsBoardInput } from './SettingsV2Layout'

afterEach(() => {
  cleanup()
})

function ownerInput(overrides: Partial<SettingsBoardInput> = {}): SettingsBoardInput {
  return {
    role: 'owner',
    canManage: true,
    isOwner: true,
    tabsCount: 9,
    tabsTotal: 9,
    company: { version: 5, updatedAt: '2026-11-06T08:00:00.000Z', timezone: 'Etc/GMT-6' },
    companyFailed: false,
    integrations: { ready: 0, blocked: 9, error: 1, total: 10 },
    integrationsPending: false,
    integrationsFailed: false,
    sessions: { total: 2, current: 1 },
    sessionsFailed: false,
    apiKeys: { active: 1, revoked: 1 },
    apiKeysFailed: false,
    ...overrides,
  }
}

describe('buildSettingsBoardCells: тёмное табло из реальных сводок', () => {
  it('владелец видит подключения, версию реквизитов, сессии, API-ключи и доступ', () => {
    const cells = buildSettingsBoardCells(ownerInput())
    expect(cells.map((cell) => cell.id)).toEqual(['integrations', 'company', 'sessions', 'api-keys', 'access'])

    const integrations = cells.find((cell) => cell.id === 'integrations')
    expect(integrations?.value).toBe('0 / 10')
    expect(integrations?.note).toContain('blocked_external 9')
    expect(integrations?.note).toContain('ошибок 1')
    expect(integrations?.tone).toBe('danger')

    const company = cells.find((cell) => cell.id === 'company')
    expect(company?.value).toBe('v5')
    expect(company?.note).toContain('Etc/GMT-6')

    const sessions = cells.find((cell) => cell.id === 'sessions')
    expect(sessions?.value).toBe('2')
    expect(sessions?.unit).toBe('активных')
    expect(sessions?.note).toBe('текущая в списке: да')

    const apiKeys = cells.find((cell) => cell.id === 'api-keys')
    expect(apiKeys?.value).toBe('1')
    expect(apiKeys?.note).toBe('отозвано 1 · всего 2')

    const access = cells.find((cell) => cell.id === 'access')
    expect(access?.value).toBe('9 / 9')
    expect(access?.note).toContain('роль «Владелец»')
    expect(access?.note).not.toContain('только личные')
  })

  it('пока ответа нет — «…», при ошибке — «—» с причиной (без демо-значений)', () => {
    const pending = buildSettingsBoardCells(
      ownerInput({
        company: null,
        integrations: null,
        integrationsPending: true,
        sessions: null,
        apiKeys: null,
      }),
    )
    expect(pending.every((cell) => cell.id === 'access' || cell.value === '…')).toBe(true)
    expect(pending.find((cell) => cell.id === 'integrations')?.note).toBe('загружаем статусы…')
    expect(pending.find((cell) => cell.id === 'sessions')?.value).toBe('…')

    const failed = buildSettingsBoardCells(
      ownerInput({
        company: null,
        companyFailed: true,
        integrations: null,
        integrationsFailed: true,
        sessions: null,
        sessionsFailed: true,
        apiKeys: null,
        apiKeysFailed: true,
      }),
    )
    expect(failed.every((cell) => cell.id === 'access' || cell.value === '—')).toBe(true)
    expect(failed.find((cell) => cell.id === 'company')?.note).toContain('не загружены')
    expect(failed.find((cell) => cell.id === 'integrations')?.note).toContain('не загружены')
    expect(failed.find((cell) => cell.id === 'api-keys')?.note).toContain('не загружены')
  })

  it('менеджер без settings:manage видит только сессии и доступ (только личные настройки)', () => {
    const cells = buildSettingsBoardCells(
      ownerInput({
        role: 'manager',
        canManage: false,
        isOwner: false,
        tabsCount: 3,
        company: null,
        companyFailed: false,
        integrations: null,
        apiKeys: null,
      }),
    )
    expect(cells.map((cell) => cell.id)).toEqual(['sessions', 'access'])
    const access = cells.find((cell) => cell.id === 'access')
    expect(access?.value).toBe('3 / 9')
    expect(access?.note).toContain('роль «Менеджер»')
    expect(access?.note).toContain('только личные настройки')
  })
})

describe('SettingsV2Hero: реальная шапка раздела', () => {
  it('показывает H1 «Настройки», компанию, роль, пользователя и раздел', () => {
    render(
      <SettingsV2Hero
        role="owner"
        userName="Александр Владельцев"
        companyName="ООО «AutoParts Demo»"
        canManage
        activeTabLabel="Компания"
        tabsCount={9}
        tabsTotal={9}
      />,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Настройки' })).toBeTruthy()
    expect(screen.getByText('ООО «AutoParts Demo»')).toBeTruthy()
    expect(screen.getByText('Владелец')).toBeTruthy()
    expect(screen.getByText('Александр Владельцев')).toBeTruthy()
    expect(screen.getByText('раздел: Компания')).toBeTruthy()
    expect(screen.getByText('управление настройками')).toBeTruthy()
    expect(screen.getByText('часовой пояс', { exact: false })).toBeTruthy()
  })

  it('менеджер видит пометку «только личные настройки»', () => {
    render(
      <SettingsV2Hero
        role="manager"
        userName="Марина Соколова"
        companyName="ООО «AutoParts Demo»"
        canManage={false}
        activeTabLabel="Профиль"
        tabsCount={3}
        tabsTotal={9}
      />,
    )
    expect(screen.getByText('только личные настройки')).toBeTruthy()
    expect(screen.getByText('раздел: Профиль')).toBeTruthy()
  })
})
