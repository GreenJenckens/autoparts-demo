/**
 * Клиент терминала Альфа-Банка (10C1 owner API).
 *
 * Настройки/привязка/агенты/ручное решение — только владелец (settings:manage).
 * Предпросмотр/создание/отмена команд — orders:payment. История — finance:read.
 * Живой терминал не эмулируется: статусы только из API, blocked-состояния честные.
 */

import { ApiError, ApiUnavailableError, apiFetch, describeApiError } from './api'
import { asArray, asBool, asInt, asRecord, asString, readItems, readNested } from './parse'

export const TERMINAL_COMMAND_STATUSES = [
  'pending',
  'sent',
  'succeeded',
  'failed',
  'unknown',
  'cancelled',
  'blocked_external',
] as const
export type TerminalCommandStatus = (typeof TERMINAL_COMMAND_STATUSES)[number]

export const TERMINAL_COMMAND_KINDS = ['purchase_card', 'purchase_sbp', 'refund'] as const
export type TerminalCommandKind = (typeof TERMINAL_COMMAND_KINDS)[number]

export const TERMINAL_MANUAL_DECISIONS = ['payment_confirmed', 'cancel_confirmed'] as const
export type TerminalManualDecision = (typeof TERMINAL_MANUAL_DECISIONS)[number]

export const TERMINAL_MANUAL_EVIDENCE = ['bank_statement', 'bank_hotline', 'terminal_receipt', 'other'] as const
export type TerminalManualEvidence = (typeof TERMINAL_MANUAL_EVIDENCE)[number]

export interface TerminalCapabilityDto {
  kind: string
  supported: boolean
  reviewed: boolean
  available: boolean
  reason: string | null
}

export interface TerminalSettingsDto {
  id: string | null
  name: string
  workstation: string
  comPort: string | null
  bankTerminalId: string | null
  version: number
  updatedAt: string | null
  /** T1: возможности проверенного контракта, если сервер отдаёт их в settings. */
  capabilities?: TerminalCapabilityDto[]
  terminalId?: string | null
}

export interface SaveTerminalSettingsInput {
  expectedVersion: number
  name?: string
  workstation?: string
  comPort?: string | null
  bankTerminalId?: string | null
}

export interface TerminalPairingDto {
  pairingId: string
  /** Код показывается один раз: в БД хранится только sha256. */
  code: string
  expiresAt: string
}

export interface TerminalAgentDto {
  id: string
  terminalId: string
  workstation: string | null
  agentVersion: string | null
  driver: Record<string, unknown> | null
  terminal: Record<string, unknown> | null
  capabilities: string[] | null
  /** T1: проверенный контракт драйвера и его возможности (опционально). */
  contractId?: string | null
  capabilityDetails?: TerminalCapabilityDto[]
  lastSeenAt: string | null
  revokedAt: string | null
  createdAt: string
}

export interface TerminalCommandDto {
  id: string
  orderId: string | null
  terminalId: string | null
  agentId: string | null
  kind: TerminalCommandKind | null
  protocolKind: string | null
  agentState: string | null
  status: TerminalCommandStatus
  amountKopecks: number
  currency: string
  providerRef: string | null
  errorCode: string | null
  errorMessage: string | null
  requestId: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface TerminalCommandPreviewDto {
  orderId: string
  orderNumber: string
  orderVersion: number
  kind: TerminalCommandKind
  amountKopecks: number
  currency: string
  terminalId: string | null
  contractId: string
  sourceCommandId: string | null
  sourceBankOperation: Record<string, unknown> | null
}

export interface TerminalCommandPreviewResult {
  preview: TerminalCommandPreviewDto
  previewHash: string
  terminalReady: boolean
  blockedReason: string | null
  /** T1: capability проверенного контракта для выбранного kind. */
  capability?: TerminalCapabilityDto | null
  capabilities?: TerminalCapabilityDto[]
}

export interface TerminalCommandsPageDto {
  items: TerminalCommandDto[]
  total: number
  /** T1: flat-ответ /terminal/commands может нести агентов/контракт и terminalId. */
  agents?: TerminalAgentDto[]
  capabilities?: TerminalCapabilityDto[]
  terminalId?: string | null
}

export interface TerminalCommandsParams {
  orderId?: string
  status?: TerminalCommandStatus
  limit?: number
  offset?: number
}

export interface PreviewTerminalCommandInput {
  orderId: string
  kind: TerminalCommandKind
  amountKopecks: number
  sourceCommandId?: string
}

export interface CreateTerminalCommandInput extends PreviewTerminalCommandInput {
  requestId: string
  previewHash: string
}

/**
 * Тело owner-API ручного решения — ровно `{decision, evidence?}`.
 * UX-поля (reason/reference/source/method/confirm) остаются в форме, но
 * сервер принимает только decision и строку evidence ≤1000 символов.
 */
export interface ManualResolutionInput {
  decision: TerminalManualDecision
  evidence?: string
}

/** Owner-API ручного решения реализован в 10C2 и работает для unknown-команд. */
export const TERMINAL_MANUAL_RESOLUTION_ENDPOINT_AVAILABLE = true

function isCommandStatus(value: unknown): value is TerminalCommandStatus {
  return typeof value === 'string' && (TERMINAL_COMMAND_STATUSES as readonly string[]).includes(value)
}

function isCommandKind(value: unknown): value is TerminalCommandKind {
  return typeof value === 'string' && (TERMINAL_COMMAND_KINDS as readonly string[]).includes(value)
}

/**
 * T1: capability может быть строкой (агент объявил) или объектом проверенного
 * контракта {kind,supported,reviewed,available,reason}. Строка — не reviewed.
 */
export function normalizeTerminalCapability(value: unknown): TerminalCapabilityDto | null {
  if (typeof value === 'string') {
    const kind = value.trim()
    return kind.length > 0 ? { kind, supported: true, reviewed: false, available: true, reason: null } : null
  }
  const record = asRecord(value)
  const kind = record ? asString(record['kind']) : null
  if (!record || !kind) return null
  return {
    kind,
    supported: asBool(record['supported']),
    reviewed: asBool(record['reviewed']),
    available: asBool(record['available']),
    reason: asString(record['reason']),
  }
}

export function normalizeCapabilities(value: unknown): TerminalCapabilityDto[] {
  return asArray(value)
    .map(normalizeTerminalCapability)
    .filter((capability): capability is TerminalCapabilityDto => capability !== null)
}

function driverContractId(driver: Record<string, unknown> | null): string | null {
  if (!driver) return null
  const direct = asString(driver['contractId'])
  if (direct) return direct
  const contract = asRecord(driver['contract'])
  return contract ? asString(contract['contractId']) ?? asString(contract['id']) : null
}

export function normalizeTerminalSettings(value: unknown): TerminalSettingsDto {
  const record = asRecord(value)
  if (!record) {
    throw new ApiError({ code: 'INVALID_RESPONSE', message: 'Сервер вернул неожиданный ответ настроек терминала.', status: 200 })
  }
  return {
    id: asString(record['id']),
    name: asString(record['name']) ?? 'Терминал',
    workstation: asString(record['workstation']) ?? '',
    comPort: asString(record['comPort']),
    bankTerminalId: asString(record['bankTerminalId']),
    version: asInt(record['version']) ?? 0,
    updatedAt: asString(record['updatedAt']),
    capabilities: normalizeCapabilities(record['capabilities'] ?? record['contractCapabilities']),
    terminalId: asString(record['terminalId']),
  }
}

export function normalizeTerminalAgent(value: unknown): TerminalAgentDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) return null
  return {
    id,
    terminalId: asString(record['terminalId']) ?? '',
    workstation: asString(record['workstation']),
    agentVersion: asString(record['agentVersion']),
    driver: asRecord(record['driver']),
    terminal: asRecord(record['terminal']),
    capabilities: asArray(record['capabilities']).filter((item): item is string => typeof item === 'string'),
    contractId: asString(record['contractId']) ?? driverContractId(asRecord(record['driver'])),
    capabilityDetails: normalizeCapabilities(record['capabilities']),
    lastSeenAt: asString(record['lastSeenAt']),
    revokedAt: asString(record['revokedAt']),
    createdAt: asString(record['createdAt']) ?? '',
  }
}

export function normalizeTerminalCommand(value: unknown): TerminalCommandDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const amount = record ? asInt(record['amountKopecks']) : null
  if (!record || !id || amount === null) return null
  return {
    id,
    orderId: asString(record['orderId']),
    terminalId: asString(record['terminalId']),
    agentId: asString(record['agentId']),
    kind: isCommandKind(record['kind']) ? record['kind'] : null,
    protocolKind: asString(record['protocolKind']),
    agentState: asString(record['agentState']),
    status: isCommandStatus(record['status']) ? record['status'] : 'unknown',
    amountKopecks: amount,
    currency: asString(record['currency']) ?? 'RUB',
    providerRef: asString(record['providerRef']),
    errorCode: asString(record['errorCode']),
    errorMessage: asString(record['errorMessage']),
    requestId: asString(record['requestId']),
    createdAt: asString(record['createdAt']) ?? '',
    startedAt: asString(record['startedAt']),
    finishedAt: asString(record['finishedAt']),
  }
}

function normalizePreview(value: unknown): TerminalCommandPreviewDto {
  const record = asRecord(value)
  if (!record) {
    throw new ApiError({ code: 'INVALID_RESPONSE', message: 'Сервер вернул неожиданный ответ предпросмотра терминала.', status: 200 })
  }
  return {
    orderId: asString(record['orderId']) ?? '',
    orderNumber: asString(record['orderNumber']) ?? String(asInt(record['orderNumber']) ?? ''),
    orderVersion: asInt(record['orderVersion']) ?? 0,
    kind: isCommandKind(record['kind']) ? record['kind'] : 'purchase_card',
    amountKopecks: asInt(record['amountKopecks']) ?? 0,
    currency: asString(record['currency']) ?? 'RUB',
    terminalId: asString(record['terminalId']),
    contractId: asString(record['contractId']) ?? '',
    sourceCommandId: asString(record['sourceCommandId']),
    sourceBankOperation: asRecord(record['sourceBankOperation']),
  }
}

function readCommand(payload: unknown): TerminalCommandDto {
  const command = normalizeTerminalCommand(readNested(payload, 'command'))
  if (!command) {
    throw new ApiError({ code: 'INVALID_RESPONSE', message: 'Сервер вернул неожиданный ответ по команде терминала.', status: 200 })
  }
  return command
}

// ── настройки / привязка / агенты (владелец) ───────────────────────────────

export async function getTerminalSettings(): Promise<TerminalSettingsDto> {
  const payload = await apiFetch<unknown>('/terminal/settings')
  return normalizeTerminalSettings(readNested(payload, 'settings'))
}

export async function saveTerminalSettings(input: SaveTerminalSettingsInput): Promise<TerminalSettingsDto> {
  const payload = await apiFetch<unknown>('/terminal/settings', {
    method: 'PUT',
    json: {
      expectedVersion: input.expectedVersion,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.workstation !== undefined ? { workstation: input.workstation } : {}),
      ...(input.comPort !== undefined ? { comPort: input.comPort } : {}),
      ...(input.bankTerminalId !== undefined ? { bankTerminalId: input.bankTerminalId } : {}),
    },
  })
  return normalizeTerminalSettings(readNested(payload, 'settings'))
}

export async function createTerminalPairing(input: { installationNonce?: string; workstation?: string } = {}): Promise<TerminalPairingDto> {
  const payload = await apiFetch<unknown>('/terminal/pairings', { method: 'POST', json: { ...input } })
  const record = asRecord(readNested(payload, 'pairing'))
  const pairingId = record ? asString(record['pairingId']) : null
  const code = record ? asString(record['code']) : null
  const expiresAt = record ? asString(record['expiresAt']) : null
  if (!pairingId || !code || !expiresAt) {
    throw new ApiError({ code: 'INVALID_RESPONSE', message: 'Сервер не вернул код привязки терминала.', status: 200 })
  }
  return { pairingId, code, expiresAt }
}

export async function listTerminalAgents(): Promise<TerminalAgentDto[]> {
  const payload = await apiFetch<unknown>('/terminal/agents')
  const record = asRecord(payload)
  const raw = record && Array.isArray(record['agents']) ? asArray(record['agents']) : readItems(payload)
  return raw
    .map(normalizeTerminalAgent)
    .filter((agent): agent is TerminalAgentDto => agent !== null)
}

export async function revokeTerminalAgent(agentId: string): Promise<TerminalAgentDto> {
  const payload = await apiFetch<unknown>(`/terminal/agents/${encodeURIComponent(agentId)}/revoke`, { method: 'POST' })
  const agent = normalizeTerminalAgent(readNested(payload, 'agent'))
  if (!agent) {
    throw new ApiError({ code: 'INVALID_RESPONSE', message: 'Сервер вернул неожиданный ответ по агенту терминала.', status: 200 })
  }
  return agent
}

// ── команды (orders:payment / finance:read) ────────────────────────────────

export async function previewTerminalCommand(input: PreviewTerminalCommandInput): Promise<TerminalCommandPreviewResult> {
  const payload = await apiFetch<unknown>('/terminal/commands/preview', {
    method: 'POST',
    json: {
      orderId: input.orderId,
      kind: input.kind,
      amountKopecks: input.amountKopecks,
      ...(input.sourceCommandId ? { sourceCommandId: input.sourceCommandId } : {}),
    },
  })
  const record = asRecord(payload)
  return {
    preview: normalizePreview(record?.['preview']),
    previewHash: asString(record?.['previewHash']) ?? '',
    terminalReady: asBool(record?.['terminalReady']),
    blockedReason: asString(record?.['blockedReason']),
    capability: normalizeTerminalCapability(record?.['capability']),
    capabilities: normalizeCapabilities(record?.['capabilities']),
  }
}

export async function createTerminalCommand(input: CreateTerminalCommandInput): Promise<TerminalCommandDto> {
  const payload = await apiFetch<unknown>('/terminal/commands', {
    method: 'POST',
    json: {
      requestId: input.requestId,
      previewHash: input.previewHash,
      orderId: input.orderId,
      kind: input.kind,
      amountKopecks: input.amountKopecks,
      ...(input.sourceCommandId ? { sourceCommandId: input.sourceCommandId } : {}),
    },
  })
  return readCommand(payload)
}

export async function cancelTerminalCommand(commandId: string): Promise<TerminalCommandDto> {
  return readCommand(await apiFetch<unknown>(`/terminal/commands/${encodeURIComponent(commandId)}/cancel`, { method: 'POST' }))
}

export async function listTerminalCommands(params: TerminalCommandsParams = {}): Promise<TerminalCommandsPageDto> {
  const query = new URLSearchParams()
  if (params.orderId) query.set('orderId', params.orderId)
  if (params.status) query.set('status', params.status)
  query.set('limit', String(Math.min(100, Math.max(1, Math.trunc(params.limit ?? 20)))))
  query.set('offset', String(Math.max(0, Math.trunc(params.offset ?? 0))))
  const payload = await apiFetch<unknown>(`/terminal/commands?${query.toString()}`)
  const record = asRecord(payload)
  const rawCommands = record && Array.isArray(record['commands']) ? asArray(record['commands']) : asArray(record?.['items'])
  const items = rawCommands
    .map(normalizeTerminalCommand)
    .filter((command): command is TerminalCommandDto => command !== null)
  const agents = asArray(record?.['agents'])
    .map(normalizeTerminalAgent)
    .filter((agent): agent is TerminalAgentDto => agent !== null)
  const topLevelCapabilities = normalizeCapabilities(record?.['capabilities'])
  // Fallback: если capabilities пришли только внутри агента, берём их оттуда.
  const agentCapabilities =
    agents[0]?.capabilityDetails && agents[0].capabilityDetails.length > 0
      ? agents[0].capabilityDetails
      : normalizeCapabilities(agents[0]?.capabilities)
  return {
    items,
    total: asInt(record?.['total']) ?? items.length,
    agents,
    capabilities: topLevelCapabilities.length > 0 ? topLevelCapabilities : agentCapabilities,
    terminalId: asString(record?.['terminalId']),
  }
}

export async function getTerminalCommand(commandId: string): Promise<TerminalCommandDto> {
  return readCommand(await apiFetch<unknown>(`/terminal/commands/${encodeURIComponent(commandId)}`))
}

/** Owner-only ручное решение по unknown (10C2 endpoint; в 10C1 вернёт 404). */
export async function resolveTerminalCommandManually(
  commandId: string,
  input: ManualResolutionInput,
): Promise<TerminalCommandDto> {
  const evidence = input.evidence?.trim()
  const payload = await apiFetch<unknown>(`/terminal/commands/${encodeURIComponent(commandId)}/manual-resolution`, {
    method: 'POST',
    json: {
      decision: input.decision,
      ...(evidence && evidence.length > 0 ? { evidence } : {}),
    },
  })
  return readCommand(payload)
}

// ── ошибки ─────────────────────────────────────────────────────────────────

const TERMINAL_ERROR_HINTS: Record<string, string> = {
  VERSION_CONFLICT: 'Настройки терминала уже изменены. Обновите данные и повторите.',
  TERMINAL_NOT_CONFIGURED: 'Сначала сохраните настройки терминала (имя/рабочее место).',
  TERMINAL_NOT_READY: 'Терминал не готов: нет активного агента или подтверждённой связи.',
  TERMINAL_UNKNOWN_BLOCKED:
    'Есть операция с неизвестным исходом: новые команды заблокированы до ручной сверки/решения владельца.',
  PREVIEW_CHANGED: 'Данные команды изменились после предпросмотра: обновите предпросмотр.',
  VALIDATION_ERROR:
    'Сервер отклонил ручное решение (VALIDATION_ERROR): отправляются только decision и evidence ≤1000 символов. Проверьте форму.',
  FORBIDDEN: 'Недостаточно прав: настройки/привязка/ручное решение доступны владельцу.',
  UNAUTHORIZED: 'Сессия истекла — войдите снова.',
  NOT_FOUND: 'Команда, агент или ручное решение не найдены.',
}

export function describeTerminalError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && TERMINAL_ERROR_HINTS[error.code]) return TERMINAL_ERROR_HINTS[error.code] ?? error.message
    if (error.status === 403) return TERMINAL_ERROR_HINTS['FORBIDDEN'] ?? describeApiError(error)
    if (error.status === 401) return TERMINAL_ERROR_HINTS['UNAUTHORIZED'] ?? describeApiError(error)
    if (error.status === 503) {
      return 'Сервер терминала временно недоступен (503). Команда не создана/не изменена — повторите позже.'
    }
    return error.message
  }
  if (error instanceof ApiUnavailableError) {
    return 'Нет связи с сервером: действие не выполнено. Проверьте, что API запущен, и повторите.'
  }
  return describeApiError(error)
}
