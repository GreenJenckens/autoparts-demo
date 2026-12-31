import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../lib/api'
import type { TerminalAgentDto, TerminalPairingDto, TerminalSettingsDto } from '../../lib/terminal-api'
import { TerminalSettingsCard, type TerminalSettingsCardProps } from './TerminalSettingsCard'

afterEach(() => {
  cleanup()
})

const SETTINGS: TerminalSettingsDto = {
  id: 'term-1',
  name: 'Терминал кассы',
  workstation: 'PC-CASHIER-1',
  comPort: 'COM3',
  bankTerminalId: null,
  version: 2,
  updatedAt: '2026-11-08T10:00:00.000Z',
}

const AGENT: TerminalAgentDto = {
  id: 'agent-1',
  terminalId: 'term-1',
  workstation: 'PC-CASHIER-1',
  agentVersion: '0.6.4',
  driver: null,
  terminal: { transportState: 'ready' },
  capabilities: ['purchase_card'],
  lastSeenAt: new Date().toISOString(),
  revokedAt: null,
  createdAt: '2026-11-08T09:00:00.000Z',
}

interface Handles {
  onSaveSettings: ReturnType<typeof vi.fn>
  onCreatePairing: ReturnType<typeof vi.fn>
  onRevokeAgent: ReturnType<typeof vi.fn>
  onReload: ReturnType<typeof vi.fn>
  onReloadAgents: ReturnType<typeof vi.fn>
}

function renderCard(overrides: Partial<TerminalSettingsCardProps> = {}): Handles {
  const onSaveSettings = vi.fn().mockResolvedValue({ ...SETTINGS, version: 3 })
  const onCreatePairing = vi.fn().mockResolvedValue({
    pairingId: 'p1',
    code: 'ab'.repeat(32),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  } satisfies TerminalPairingDto)
  const onRevokeAgent = vi.fn().mockResolvedValue({ ...AGENT, revokedAt: new Date().toISOString() })
  const onReload = vi.fn()
  const onReloadAgents = vi.fn()
  const props: TerminalSettingsCardProps = {
    settings: SETTINGS,
    isPending: false,
    loadError: null,
    agents: [AGENT],
    agentsPending: false,
    agentsError: null,
    canManage: true,
    role: 'owner',
    onReload,
    onReloadAgents,
    onSaveSettings,
    onCreatePairing,
    onRevokeAgent,
    ...overrides,
  }
  render(<TerminalSettingsCard {...props} />)
  return { onSaveSettings, onCreatePairing, onRevokeAgent, onReload, onReloadAgents }
}

describe('TerminalSettingsCard: настройки', () => {
  it('показывает настройки, версию, агента и статус связи', () => {
    renderCard()
    expect(screen.getByRole('heading', { name: 'Терминал Альфа-Банка' })).toBeTruthy()
    expect((screen.getByLabelText('Название терминала') as HTMLInputElement).value).toBe('Терминал кассы')
    expect((screen.getByLabelText('Рабочее место терминала') as HTMLInputElement).value).toBe('PC-CASHIER-1')
    expect(screen.getByText(/Версия: 2/)).toBeTruthy()
    expect(screen.getAllByText('на связи').length).toBeGreaterThan(0)
    expect(screen.getByText(/capabilities: purchase_card/)).toBeTruthy()
  })

  it('пустое название не отправляется', async () => {
    const user = userEvent.setup()
    const { onSaveSettings } = renderCard()
    await user.clear(screen.getByLabelText('Название терминала'))
    await user.click(screen.getByRole('button', { name: 'Сохранить настройки' }))
    expect(onSaveSettings).not.toHaveBeenCalled()
    expect(screen.getByText(/Название: 1–120 символов/)).toBeTruthy()
  })

  it('сохранение передаёт expectedVersion и поля', async () => {
    const user = userEvent.setup()
    const { onSaveSettings } = renderCard()
    const workstation = screen.getByLabelText('Рабочее место терминала')
    await user.clear(workstation)
    await user.type(workstation, 'PC-NEW')
    await user.click(screen.getByRole('button', { name: 'Сохранить настройки' }))
    await waitFor(() => expect(onSaveSettings).toHaveBeenCalledTimes(1))
    expect(onSaveSettings.mock.calls[0]?.[0]).toMatchObject({
      expectedVersion: 2,
      name: 'Терминал кассы',
      workstation: 'PC-NEW',
      comPort: 'COM3',
      bankTerminalId: null,
    })
    expect(await screen.findByText(/Настройки терминала сохранены. Новая версия: 3/)).toBeTruthy()
  })

  it('409 VERSION_CONFLICT: сообщение и «Обновить данные»', async () => {
    const user = userEvent.setup()
    const onSaveSettings = vi.fn().mockRejectedValue(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 }))
    const { onReload } = renderCard({ onSaveSettings })
    await user.click(screen.getByRole('button', { name: 'Сохранить настройки' }))
    expect(await screen.findByText('Настройки уже изменены')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Обновить данные' }))
    expect(onReload).toHaveBeenCalled()
  })

  it('ошибка загрузки: retry', async () => {
    const user = userEvent.setup()
    const { onReload } = renderCard({ settings: undefined, loadError: new Error('boom') })
    expect(screen.getByText('Настройки терминала не загружены')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(onReload).toHaveBeenCalled()
  })
})

describe('TerminalSettingsCard: привязка и агенты', () => {
  it('создаёт код привязки, показывает один раз и копирует', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { onCreatePairing } = renderCard()
    await user.click(screen.getByRole('button', { name: 'Создать код привязки (10 минут)' }))
    await waitFor(() => expect(onCreatePairing).toHaveBeenCalled())
    expect(await screen.findByText('ab'.repeat(32))).toBeTruthy()
    expect(screen.getByText(/Действует ещё /)).toBeTruthy()
    expect(screen.getAllByText(/показывается один раз/).length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Копировать' }))
    expect(writeText).toHaveBeenCalledWith('ab'.repeat(32))
  })

  it('ошибка создания кода (настройки не сохранены) честна', async () => {
    const user = userEvent.setup()
    const onCreatePairing = vi.fn().mockRejectedValue(
      new ApiError({ code: 'TERMINAL_NOT_CONFIGURED', message: 'x', status: 409 }),
    )
    renderCard({ onCreatePairing })
    await user.click(screen.getByRole('button', { name: 'Создать код привязки (10 минут)' }))
    expect(await screen.findByText('Код не создан')).toBeTruthy()
    expect(screen.getByText(/Сначала сохраните настройки терминала/)).toBeTruthy()
  })

  it('отзыв агента с подтверждением', async () => {
    const user = userEvent.setup()
    const { onRevokeAgent } = renderCard()
    await user.click(screen.getByRole('button', { name: 'Отозвать агента PC-CASHIER-1' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/будет отозван/)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Отозвать' }))
    await waitFor(() => expect(onRevokeAgent).toHaveBeenCalledWith('agent-1'))
    expect(await screen.findByText(/отозван/)).toBeTruthy()
  })

  it('read-only без settings:manage: действия недоступны', () => {
    renderCard({ canManage: false })
    expect((screen.getByRole('button', { name: 'Сохранить настройки' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Создать код привязки (10 минут)' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: /Отозвать агента/ })).toBeNull()
  })
})

describe('TerminalSettingsCard: P8 контракт/возможности', () => {
  const AGENT_FULL: TerminalAgentDto = {
    ...AGENT,
    driver: { name: 'POSConnector', version: '0.1.24', architecture: 'x64', contractId: 'posconnector-win-x64-0.1.24-card-sbp-settlement-v2' },
    terminal: { transportState: 'ready', bankTerminalId: 'TID-4382', model: 'P8 Bio' },
    capabilities: ['purchase_card', 'purchase_sbp', 'refund'],
    capabilityDetails: [
      { kind: 'purchase_card', supported: true, reviewed: true, available: true, reason: null },
      { kind: 'purchase_sbp', supported: true, reviewed: true, available: true, reason: null },
      { kind: 'refund', supported: true, reviewed: true, available: false, reason: 'Возврат временно недоступен' },
    ],
    contractId: 'posconnector-win-x64-0.1.24-card-sbp-settlement-v2',
  }

  it('показывает агента/версию/драйвер/contractId/TID/capabilities, без токенов', () => {
    renderCard({ agents: [AGENT_FULL] })
    expect(screen.getByText(/POSConnector v0.1.24 \(x64\)/)).toBeTruthy()
    expect(screen.getByText(/posconnector-win-x64-0.1.24-card-sbp-settlement-v2/)).toBeTruthy()
    expect(screen.getByText(/TID-4382/)).toBeTruthy()
    expect(screen.getByText(/P8 Bio/)).toBeTruthy()
    expect(screen.getByText(/Оплата СБП: доступно/)).toBeTruthy()
    expect(screen.getByText(/Возврат: Возврат временно недоступен/)).toBeTruthy()
    expect(document.body.textContent ?? '').not.toMatch(/agentToken|token_hash|secret/i)
  })

  it('нет активного агента, но сервер отдал capabilities в settings — показывает их', () => {
    renderCard({
      agents: [],
      settings: {
        ...SETTINGS,
        capabilities: [{ kind: 'purchase_sbp', supported: true, reviewed: true, available: false, reason: 'Нет активного агента' }],
      },
    })
    expect(screen.getByText(/Оплата СБП: Нет активного агента/)).toBeTruthy()
    expect(screen.getByText(/Нет активного агента:/)).toBeTruthy()
  })

  it('нет агента и capabilities — честно «появятся после привязки»', () => {
    renderCard({ agents: [], settings: SETTINGS })
    expect(screen.getByText(/agent\/version\/driver\/contractId\/TID\/capabilities появятся после привязки/)).toBeTruthy()
  })
})
