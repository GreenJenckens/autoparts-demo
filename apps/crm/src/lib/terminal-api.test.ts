import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE_URL, ApiError, ApiUnavailableError, setUnauthorizedHandler } from './api'
import {
  cancelTerminalCommand,
  createTerminalCommand,
  createTerminalPairing,
  describeTerminalError,
  getTerminalSettings,
  listTerminalAgents,
  listTerminalCommands,
  previewTerminalCommand,
  resolveTerminalCommandManually,
  revokeTerminalAgent,
  saveTerminalSettings,
} from './terminal-api'

const mockFetch = (responder: (url: string, init: RequestInit) => Response | Promise<Response>) => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(responder(String(input), init ?? {})))
  vi.stubGlobal('fetch', mock)
  return mock
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const COMMAND = {
  id: '33333333-3333-4333-8333-333333333333',
  orderId: '11111111-1111-4111-8111-111111111111',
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
  requestId: '44444444-4444-4444-8444-444444444444',
  createdAt: '2026-11-08T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
}

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(null)
  document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('терминал: настройки, привязка, агенты', () => {
  it('GET/PUT настроек: expectedVersion и version conflict hint', async () => {
    document.cookie = 'csrf_token=csrf-term; path=/'
    const mock = mockFetch((url) =>
      json({ settings: url.endsWith('/terminal/settings') ? { id: 't1', name: 'Касса', workstation: 'PC-1', comPort: 'COM3', bankTerminalId: 'TID', version: 3, updatedAt: null } : {} }),
    )
    const settings = await getTerminalSettings()
    expect(settings).toMatchObject({ name: 'Касса', version: 3 })
    const saved = await saveTerminalSettings({ expectedVersion: 3, name: 'Касса 2', comPort: null })
    expect(saved.version).toBe(3)
    const [url, init] = mock.mock.calls[1] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/terminal/settings`)
    expect(init.method).toBe('PUT')
    expect((init.headers as Headers).get('x-csrf-token')).toBe('csrf-term')
    expect(JSON.parse(String(init.body))).toMatchObject({ expectedVersion: 3, name: 'Касса 2', comPort: null })
    expect(
      describeTerminalError(new ApiError({ code: 'VERSION_CONFLICT', message: 'x', status: 409 })),
    ).toContain('Обновите данные')
  })

  it('создание кода привязки: POST /terminal/pairings и TTL', async () => {
    const mock = mockFetch(() =>
      json({ pairing: { pairingId: 'p1', code: 'ab'.repeat(32), expiresAt: '2026-11-08T10:10:00.000Z' } }, 201),
    )
    const pairing = await createTerminalPairing({ workstation: 'PC-1' })
    expect(pairing).toMatchObject({ pairingId: 'p1', expiresAt: '2026-11-08T10:10:00.000Z' })
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/terminal/pairings`)
    expect(init.method).toBe('POST')
  })

  it('агенты: список и отзыв', async () => {
    const mock = mockFetch((url) =>
      url.endsWith('/revoke')
        ? json({ agent: { id: 'a1', terminalId: 't1', workstation: 'PC-1', agentVersion: '0.6.4', driver: null, terminal: null, capabilities: null, lastSeenAt: null, revokedAt: '2026-11-08T10:00:00Z', createdAt: '' } })
        : json({ items: [{ id: 'a1', terminalId: 't1', workstation: 'PC-1', agentVersion: '0.6.4', driver: null, terminal: { transportState: 'ready' }, capabilities: ['purchase_card'], lastSeenAt: null, revokedAt: null, createdAt: '' }] }),
    )
    const agents = await listTerminalAgents()
    expect(agents[0]).toMatchObject({ workstation: 'PC-1', terminal: { transportState: 'ready' } })
    const revoked = await revokeTerminalAgent('a1')
    expect(revoked.revokedAt).not.toBeNull()
    expect((mock.mock.calls[1] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/terminal/agents/a1/revoke`)
  })
})

describe('терминал: предпросмотр и команды', () => {
  const previewResult = {
    preview: {
      orderId: '11111111-1111-4111-8111-111111111111',
      orderNumber: '1',
      orderVersion: 4,
      kind: 'purchase_card',
      amountKopecks: 125000,
      currency: 'RUB',
      terminalId: 't1',
      contractId: 'TERM-1',
      sourceCommandId: null,
      sourceBankOperation: null,
    },
    previewHash: 'a'.repeat(64),
    terminalReady: false,
    blockedReason: 'Нет активного агента терминала',
  }

  it('preview: путь/тело, terminalReady/blockedReason', async () => {
    const mock = mockFetch(() => json(previewResult))
    const result = await previewTerminalCommand({ orderId: previewResult.preview.orderId, kind: 'purchase_card', amountKopecks: 125000 })
    expect(result).toMatchObject({ terminalReady: false, blockedReason: 'Нет активного агента терминала' })
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/terminal/commands/preview`)
    expect(JSON.parse(String(init.body))).toEqual({ orderId: previewResult.preview.orderId, kind: 'purchase_card', amountKopecks: 125000 })
  })

  it('preview purchase_sbp: выбранный способ уходит в kind, capability нормализуется', async () => {
    const mock = mockFetch(() =>
      json({
        ...previewResult,
        preview: { ...previewResult.preview, kind: 'purchase_sbp' },
        terminalReady: true,
        blockedReason: null,
        capability: { kind: 'purchase_sbp', supported: true, reviewed: true, available: true, reason: null },
      }),
    )
    const result = await previewTerminalCommand({ orderId: previewResult.preview.orderId, kind: 'purchase_sbp', amountKopecks: 125000 })
    expect(result.capability).toMatchObject({ kind: 'purchase_sbp', available: true })
    expect(JSON.parse(String((mock.mock.calls[0] as [string, RequestInit])[1].body))).toMatchObject({ kind: 'purchase_sbp' })
  })

  it('создание команды: requestId/previewHash, идемпотентный статус pending', async () => {
    const mock = mockFetch(() => json({ command: COMMAND }, 201))
    const command = await createTerminalCommand({
      requestId: COMMAND.requestId,
      previewHash: 'a'.repeat(64),
      orderId: COMMAND.orderId,
      kind: 'purchase_card',
      amountKopecks: 125000,
    })
    expect(command).toMatchObject({ status: 'pending', agentState: 'queued' })
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/terminal/commands`)
  })

  it('отмена: POST /:id/cancel', async () => {
    const mock = mockFetch(() => json({ command: { ...COMMAND, status: 'cancelled', agentState: 'cancelled' } }))
    const command = await cancelTerminalCommand(COMMAND.id)
    expect(command.status).toBe('cancelled')
    expect((mock.mock.calls[0] as [string, RequestInit])[0]).toBe(`${API_BASE_URL}/terminal/commands/${COMMAND.id}/cancel`)
  })

  it('история: orderId/status/limit/offset и total', async () => {
    const mock = mockFetch(() => json({ items: [COMMAND, { ...COMMAND, id: 'other', status: 'unknown' }], total: 17 }))
    const page = await listTerminalCommands({ orderId: COMMAND.orderId, status: 'pending', limit: 10, offset: 10 })
    expect(page.total).toBe(17)
    expect(page.items).toHaveLength(2)
    const url = (mock.mock.calls[0] as [string, RequestInit])[0]
    expect(url).toContain(`orderId=${COMMAND.orderId}`)
    expect(url).toContain('status=pending')
    expect(url).toContain('offset=10')
  })

  it('история T1: плоский {commands,agents,capabilities,terminalId} и purchase_sbp', async () => {
    const capabilities = [
      { kind: 'purchase_card', supported: true, reviewed: true, available: true, reason: null },
      { kind: 'purchase_sbp', supported: true, reviewed: true, available: true, reason: null },
      { kind: 'refund', supported: true, reviewed: true, available: false, reason: 'Возврат временно недоступен' },
    ]
    const sbpCommand = { ...COMMAND, id: 'sbp-command', kind: 'purchase_sbp', protocolKind: 'purchase_sbp' }
    mockFetch(() =>
      json({
        commands: [sbpCommand],
        agents: [{
          id: 'a1', terminalId: 't1', workstation: 'PC-1', agentVersion: '0.6.4',
          driver: { name: 'POSConnector', version: '0.1.24', architecture: 'x64', contractId: 'card-sbp-v2' },
          terminal: { transportState: 'ready', bankTerminalId: 'TID-1' },
          capabilities: ['purchase_card', 'purchase_sbp'],
          lastSeenAt: '2026-11-09T10:00:00Z', revokedAt: null, createdAt: '2026-11-09T09:00:00Z',
        }],
        capabilities,
        terminalId: 't1',
        total: 21,
      }),
    )
    const page = await listTerminalCommands({ orderId: COMMAND.orderId })
    expect(page.items[0]?.kind).toBe('purchase_sbp')
    expect(page.capabilities).toHaveLength(3)
    expect(page.capabilities?.[1]).toMatchObject({ kind: 'purchase_sbp', reviewed: true, available: true })
    expect(page.agents?.[0]).toMatchObject({ contractId: 'card-sbp-v2' })
    expect(page.terminalId).toBe('t1')
    expect(page.total).toBe(21)
  })

  it('настройки T1: capabilities/terminalId и agent capabilityDetails', async () => {
    mockFetch((url) =>
      url.endsWith('/terminal/settings')
        ? json({ settings: { id: 't1', name: 'Касса', workstation: 'PC-1', comPort: null, bankTerminalId: 'TID-1', version: 1, updatedAt: null, terminalId: 't1', capabilities: [{ kind: 'purchase_sbp', supported: true, reviewed: true, available: true, reason: null }] } })
        : json({ agents: [{ id: 'a1', terminalId: 't1', workstation: 'PC-1', agentVersion: '0.6.4', driver: { contractId: 'card-sbp-v2' }, terminal: { bankTerminalId: 'TID-1' }, capabilities: [{ kind: 'purchase_sbp', supported: true, reviewed: true, available: true, reason: null }], lastSeenAt: null, revokedAt: null, createdAt: '' }] }),
    )
    const settings = await getTerminalSettings()
    expect(settings.capabilities?.[0]?.kind).toBe('purchase_sbp')
    const agents = await listTerminalAgents()
    expect(agents[0]).toMatchObject({ contractId: 'card-sbp-v2', capabilityDetails: [{ kind: 'purchase_sbp', reviewed: true }] })
  })

  it('ручное решение: ровно {decision, evidence}, без лишних полей', async () => {
    const mock = mockFetch(() => json({ command: { ...COMMAND, status: 'succeeded', agentState: 'approved' }, operationId: 'pay-1', fiscalState: null }))
    const command = await resolveTerminalCommandManually(COMMAND.id, {
      decision: 'payment_confirmed',
      evidence: 'reason=подтверждено выпиской; reference=DOC-1; source=bank_statement; method=card',
    })
    expect(command.status).toBe('succeeded')
    const [url, init] = mock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE_URL}/terminal/commands/${COMMAND.id}/manual-resolution`)
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      decision: 'payment_confirmed',
      evidence: 'reason=подтверждено выпиской; reference=DOC-1; source=bank_statement; method=card',
    })
  })

  it('evidence необязателен: тело содержит только decision; 404 честный', async () => {
    const mock = mockFetch(() => json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404))
    let error: unknown
    try {
      await resolveTerminalCommandManually(COMMAND.id, { decision: 'cancel_confirmed' })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(ApiError)
    expect(describeTerminalError(error)).toContain('не найдены')
    expect(JSON.parse(String((mock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({
      decision: 'cancel_confirmed',
    })
  })

  it('400 VALIDATION_ERROR объясняется как отклонение схемы ручного решения', () => {
    expect(
      describeTerminalError(new ApiError({ code: 'VALIDATION_ERROR', message: 'x', status: 400 })),
    ).toContain('decision и evidence')
  })

  it('TERMINAL_NOT_READY/UNKNOWN_BLOCKED объясняются; сеть — честно', () => {
    expect(describeTerminalError(new ApiError({ code: 'TERMINAL_NOT_READY', message: 'x', status: 409 }))).toContain('Терминал не готов')
    expect(
      describeTerminalError(new ApiError({ code: 'TERMINAL_UNKNOWN_BLOCKED', message: 'x', status: 409 })),
    ).toContain('неизвестным исходом')
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    expect(describeTerminalError(new ApiUnavailableError())).toContain('Нет связи')
  })
})
