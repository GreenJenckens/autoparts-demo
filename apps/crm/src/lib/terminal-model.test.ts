import { describe, expect, it } from 'vitest'

import type { TerminalAgentDto, TerminalCommandDto } from './terminal-api'
import {
  AGENT_STATE_LABELS,
  TERMINAL_STATUS_META,
  agentConnectionView,
  agentContractView,
  agentStateLabel,
  capabilityKindLabel,
  buildManualResolutionEvidence,
  canCancelCommand,
  canManageTerminal,
  canPayViaTerminal,
  canReadTerminalHistory,
  canResolveManually,
  commandKindLabel,
  terminalKindAvailability,
  commandStatusMeta,
  commandsNeedPolling,
  commandsTotalPages,
  formatCountdown,
  pairingRemainingSeconds,
  settingsToTerminalForm,
  terminalHasUnknown,
  terminalReadyState,
  validateManualResolutionForm,
  validateTerminalSettingsForm,
} from './terminal-model'

const command = (overrides: Partial<TerminalCommandDto> = {}): TerminalCommandDto => ({
  id: 'cmd-1',
  orderId: 'order-1',
  terminalId: 'term-1',
  agentId: null,
  kind: 'purchase_card',
  protocolKind: 'purchase_card',
  agentState: 'queued',
  status: 'pending',
  amountKopecks: 125000,
  currency: 'RUB',
  providerRef: null,
  errorCode: null,
  errorMessage: null,
  requestId: null,
  createdAt: '2026-11-08T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
  ...overrides,
})

const agent = (overrides: Partial<TerminalAgentDto> = {}): TerminalAgentDto => ({
  id: 'agent-1',
  terminalId: 'term-1',
  workstation: 'PC-CASHIER-1',
  agentVersion: '0.6.4',
  driver: null,
  terminal: { transportState: 'ready', bankTerminalId: 'TID-123' },
  capabilities: ['purchase_card'],
  lastSeenAt: '2026-11-08T10:00:00.000Z',
  revokedAt: null,
  createdAt: '2026-11-08T09:00:00.000Z',
  ...overrides,
})

describe('терминал: статусы и команды', () => {
  it('статусы имеют честные подписи и описания', () => {
    expect(commandStatusMeta('pending').label).toBe('ожидает агента')
    expect(commandStatusMeta('sent').description).toContain('не успех')
    expect(commandStatusMeta('succeeded').label).toBe('успех')
    expect(commandStatusMeta('unknown').description).toContain('заблокированы')
    expect(TERMINAL_STATUS_META.cancelled.tone).toBe('neutral')
    expect(agentStateLabel('claimed')).toBe(AGENT_STATE_LABELS.claimed)
    expect(agentStateLabel('some-new')).toBe('some-new')
    expect(agentStateLabel(null)).toContain('не получено')
    expect(commandKindLabel('refund')).toBe('Возврат на карту')
  })

  it('отмена только до выдачи агенту', () => {
    expect(canCancelCommand(command())).toBe(true)
    expect(canCancelCommand(command({ agentState: 'claimed' }))).toBe(false)
    expect(canCancelCommand(command({ startedAt: '2026-11-08T10:01:00Z' }))).toBe(false)
    expect(canCancelCommand(command({ status: 'sent' }))).toBe(false)
  })

  it('unknown блокирует новые команды, поллинг нужен для pending/sent', () => {
    expect(terminalHasUnknown([command({ status: 'unknown' })])).toBe(true)
    expect(terminalHasUnknown([command()])).toBe(false)
    expect(commandsNeedPolling([command()])).toBe(true)
    expect(commandsNeedPolling([command({ status: 'sent' })])).toBe(true)
    expect(commandsNeedPolling([command({ status: 'succeeded' })])).toBe(false)
  })

  it('пагинация', () => {
    expect(commandsTotalPages(0, 10)).toBe(0)
    expect(commandsTotalPages(10, 10)).toBe(1)
    expect(commandsTotalPages(21, 10)).toBe(3)
  })
})

describe('терминал: готовность и предпросмотр', () => {
  it('terminalReady только при ready=true и отсутствии причины', () => {
    expect(terminalReadyState(undefined).ready).toBe(false)
    const ready = terminalReadyState({
      preview: {
        orderId: 'o',
        orderNumber: '1',
        orderVersion: 1,
        kind: 'purchase_card',
        amountKopecks: 1,
        currency: 'RUB',
        terminalId: 't',
        contractId: 'c',
        sourceCommandId: null,
        sourceBankOperation: null,
      },
      previewHash: 'h',
      terminalReady: true,
      blockedReason: null,
    })
    expect(ready).toMatchObject({ ready: true, label: 'терминал готов' })
    const blocked = terminalReadyState({
      preview: {
        orderId: 'o',
        orderNumber: '1',
        orderVersion: 1,
        kind: 'purchase_card',
        amountKopecks: 1,
        currency: 'RUB',
        terminalId: null,
        contractId: 'c',
        sourceCommandId: null,
        sourceBankOperation: null,
      },
      previewHash: 'h',
      terminalReady: false,
      blockedReason: 'Нет активного агента терминала',
    })
    expect(blocked.ready).toBe(false)
    expect(blocked.reason).toContain('Нет активного агента')
  })
})

describe('терминал: агенты и привязка', () => {
  it('связь: на связи ≤2 мин, офлайн, revoked, без lastSeen', () => {
    const now = new Date('2026-11-08T10:01:00.000Z').getTime()
    expect(agentConnectionView(agent(), now)).toMatchObject({ online: true, label: 'на связи', transportLabel: 'транспорт готов' })
    const offline = agentConnectionView(agent({ lastSeenAt: '2026-11-08T09:00:00.000Z' }), now)
    expect(offline.online).toBe(false)
    expect(offline.label).toBe('нет связи')
    expect(agentConnectionView(agent({ revokedAt: '2026-11-08T10:00:00.000Z' }), now).label).toBe('отозван')
    expect(agentConnectionView(agent({ lastSeenAt: null }), now).label).toBe('не выходил на связь')
  })

  it('TTL кода привязки 10 минут и формат countdown', () => {
    const now = new Date('2026-11-08T10:00:00.000Z').getTime()
    const expires = '2026-11-08T10:10:00.000Z'
    expect(pairingRemainingSeconds(expires, now)).toBe(600)
    expect(formatCountdown(600)).toBe('10:00')
    expect(formatCountdown(9)).toBe('0:09')
    expect(pairingRemainingSeconds('not-a-date', now)).toBe(0)
  })
})

describe('терминал: формы и права', () => {
  it('валидация настроек', () => {
    const ok = validateTerminalSettingsForm({ name: 'Терминал', workstation: 'PC-1', comPort: 'COM3', bankTerminalId: 'TID' })
    expect(ok.ok).toBe(true)
    expect(validateTerminalSettingsForm({ name: '', workstation: '', comPort: '', bankTerminalId: '' }).errors.name).toBeTruthy()
    expect(
      validateTerminalSettingsForm({ name: 'x', workstation: 'w'.repeat(161), comPort: '', bankTerminalId: '' }).errors.workstation,
    ).toBeTruthy()
    expect(
      settingsToTerminalForm({ id: 't', name: 'T', workstation: 'PC', comPort: null, bankTerminalId: null, version: 3, updatedAt: null }),
    ).toEqual({ name: 'T', workstation: 'PC', comPort: '', bankTerminalId: '' })
  })

  it('валидация ручного решения: причина/ссылка/подтверждение', () => {
    const base = { decision: 'payment_confirmed' as const, method: 'card' as const, reason: 'подтверждено выпиской', evidenceSource: 'bank_statement' as const, reference: 'DOC-1', confirmed: true }
    expect(validateManualResolutionForm(base).ok).toBe(true)
    expect(validateManualResolutionForm({ ...base, reason: '' }).errors.reason).toBeTruthy()
    expect(validateManualResolutionForm({ ...base, reference: '' }).errors.reference).toBeTruthy()
    expect(validateManualResolutionForm({ ...base, confirmed: false }).errors.confirmed).toBeTruthy()
  })

  it('evidence собирается из UX-полей и ограничен 1000 символов', () => {
    const evidence = buildManualResolutionEvidence({
      decision: 'payment_confirmed',
      method: 'card',
      reason: '  подтверждено выпиской  ',
      evidenceSource: 'bank_statement',
      reference: 'DOC-1',
      confirmed: true,
    })
    expect(evidence).toBe('reason=подтверждено выпиской; reference=DOC-1; source=bank_statement; method=card')
    expect(evidence.length).toBeLessThanOrEqual(1_000)
    const cancel = buildManualResolutionEvidence({
      decision: 'cancel_confirmed',
      method: 'sbp',
      reason: 'отмена',
      evidenceSource: 'bank_hotline',
      reference: 'CALL-1',
      confirmed: true,
    })
    expect(cancel).toBe('reason=отмена; reference=CALL-1; source=bank_hotline')
    expect(cancel).not.toContain('method=')
    const long = buildManualResolutionEvidence({
      decision: 'payment_confirmed',
      method: 'card',
      reason: 'x'.repeat(2_000),
      evidenceSource: 'other',
      reference: 'REF',
      confirmed: true,
    })
    expect(long.length).toBe(1_000)
  })

  it('RBAC: настройки/решение — owner; оплата — orders:payment; история — finance:read', () => {
    expect(canManageTerminal('owner')).toBe(true)
    expect(canManageTerminal('manager')).toBe(false)
    expect(canResolveManually('owner', command({ status: 'unknown' }))).toBe(true)
    expect(canResolveManually('manager', command({ status: 'unknown' }))).toBe(false)
    expect(canResolveManually('owner', command())).toBe(false)
    expect(canPayViaTerminal('owner')).toBe(true)
    expect(canPayViaTerminal('manager')).toBe(true)
    expect(canPayViaTerminal('accountant')).toBe(false)
    expect(canReadTerminalHistory('owner')).toBe(true)
    expect(canReadTerminalHistory('accountant')).toBe(true)
    expect(canReadTerminalHistory('manager')).toBe(false)
  })
})

describe('терминал P8: СБП и возможности контракта', () => {
  it('kind labels включают purchase_sbp и capability labels', () => {
    expect(commandKindLabel('purchase_sbp')).toBe('Оплата СБП')
    expect(commandKindLabel('purchase_card')).toBe('Оплата картой')
    expect(capabilityKindLabel('purchase_sbp')).toBe('Оплата СБП')
  })

  it('capabilities отсутствуют: card разрешена для совместимости, SBP disabled с причиной', () => {
    expect(terminalKindAvailability(undefined, 'purchase_card')).toMatchObject({ known: false, available: true })
    const sbp = terminalKindAvailability(undefined, 'purchase_sbp')
    expect(sbp.known).toBe(false)
    expect(sbp.available).toBe(false)
    expect(sbp.reason).toContain('не подтверждены')
  })

  it('card-only контракт: SBP disabled; полный контракт — оба доступны', () => {
    const cardOnly = [{ kind: 'purchase_card', supported: true, reviewed: true, available: true, reason: null }]
    expect(terminalKindAvailability(cardOnly, 'purchase_card').available).toBe(true)
    const sbp = terminalKindAvailability(cardOnly, 'purchase_sbp')
    expect(sbp).toMatchObject({ known: true, available: false })
    expect(sbp.reason).toContain('не разрешает')

    const full = [
      { kind: 'purchase_card', supported: true, reviewed: true, available: true, reason: null },
      { kind: 'purchase_sbp', supported: true, reviewed: true, available: true, reason: null },
    ]
    expect(terminalKindAvailability(full, 'purchase_sbp').available).toBe(true)
  })

  it('непроверенный/недоступный capability даёт причину, а не фейковую доступность', () => {
    expect(terminalKindAvailability([{ kind: 'purchase_sbp', supported: true, reviewed: false, available: true, reason: null }], 'purchase_sbp')).toMatchObject({ available: false })
    expect(terminalKindAvailability([{ kind: 'purchase_sbp', supported: true, reviewed: true, available: false, reason: 'Банк недоступен' }], 'purchase_sbp').reason).toBe('Банк недоступен')
  })

  it('agentContractView: contractId/driver/TID/capabilities без секретов', () => {
    const view = agentContractView({
      id: 'a1', terminalId: 't1', workstation: 'PC-1', agentVersion: '0.6.4',
      driver: { name: 'POSConnector', version: '0.1.24', architecture: 'x64', contractId: 'card-sbp-v2' },
      terminal: { model: 'P8 Bio', bankTerminalId: 'TID-1' },
      capabilities: ['purchase_card', 'purchase_sbp'],
      capabilityDetails: [{ kind: 'purchase_sbp', supported: true, reviewed: true, available: true, reason: null }],
      lastSeenAt: '2026-11-09T10:00:00Z', revokedAt: null, createdAt: '',
    })
    expect(view).toMatchObject({
      contractId: 'card-sbp-v2', driverName: 'POSConnector', driverVersion: '0.1.24', driverArchitecture: 'x64',
      bankTerminalId: 'TID-1', terminalModel: 'P8 Bio', agentVersion: '0.6.4',
      capabilities: [{ kind: 'purchase_sbp' }],
    })
    expect(view.capabilitiesAvailable).toBe(true)
    expect(JSON.stringify(view)).not.toMatch(/token|secret/i)
  })
})
