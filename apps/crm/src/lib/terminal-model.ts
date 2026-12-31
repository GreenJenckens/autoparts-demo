/**
 * Модель терминала Альфа-Банка: статусы команд/агентов, действия, ручное
 * решение unknown, права. Живой банк не эмулируется — UI показывает только
 * подтверждённые API статусы и честные blocked-состояния.
 */

import type {
  TerminalAgentDto,
  TerminalCapabilityDto,
  TerminalCommandDto,
  TerminalCommandKind,
  TerminalCommandPreviewResult,
  TerminalCommandStatus,
  TerminalManualDecision,
  TerminalManualEvidence,
  TerminalSettingsDto,
} from './terminal-api'
import { can, type Role } from './rbac'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'

export const TERMINAL_STATUS_META: Record<
  TerminalCommandStatus,
  { label: string; tone: BadgeTone; description: string }
> = {
  pending: {
    label: 'ожидает агента',
    tone: 'warning',
    description: 'Команда в очереди агента терминала. Оплата ещё не подтверждена.',
  },
  sent: {
    label: 'получена рабочим местом',
    tone: 'warning',
    description: 'Агент забрал команду и передаёт её в терминал/СБП. Это не успех оплаты.',
  },
  succeeded: {
    label: 'успех',
    tone: 'success',
    description: 'Банк подтвердил результат. Только это состояние считается оплатой.',
  },
  failed: {
    label: 'ошибка',
    tone: 'danger',
    description: 'Банк/терминал вернул ошибку: оплата не подтверждена.',
  },
  unknown: {
    label: 'неизвестный исход',
    tone: 'warning',
    description: 'Исход неизвестен: новые денежные команды заблокированы до сверки/решения владельца.',
  },
  cancelled: {
    label: 'отменена',
    tone: 'neutral',
    description: 'Команда отменена до выдачи агенту.',
  },
  blocked_external: {
    label: 'нет доступа',
    tone: 'warning',
    description: 'Внешний контур терминала недоступен: команда не выполнена.',
  },
}

export const AGENT_STATE_LABELS: Record<string, string> = {
  queued: 'в очереди',
  claimed: 'получена агентом',
  started: 'выполняется',
  approved: 'одобрено банком',
  declined: 'отклонено',
  unknown: 'неизвестно',
  cancelled: 'отменена',
  expired: 'истекла',
}

export const TERMINAL_KIND_LABELS: Record<string, string> = {
  purchase_card: 'Оплата картой',
  purchase_sbp: 'Оплата СБП',
  refund: 'Возврат на карту',
}

/** Методы оплаты из карточки заказа (P8): выбор только по контракту агента. */
export const TERMINAL_ORDER_METHODS = ['purchase_card', 'purchase_sbp'] as const
export type TerminalOrderMethod = (typeof TERMINAL_ORDER_METHODS)[number]

export const TERMINAL_CAPABILITY_KIND_LABELS: Record<string, string> = {
  diagnostics: 'Диагностика',
  purchase_card: 'Оплата картой',
  purchase_sbp: 'Оплата СБП',
  refund: 'Возврат',
  void: 'Отмена (void)',
  cancel: 'Отмена',
  reconcile: 'Сверка',
  report: 'Отчёт',
}

export const TERMINAL_MANUAL_DECISION_LABELS: Record<TerminalManualDecision, string> = {
  payment_confirmed: 'Оплата подтверждена',
  cancel_confirmed: 'Отмена подтверждена',
}

export const TERMINAL_MANUAL_EVIDENCE_LABELS: Record<TerminalManualEvidence, string> = {
  bank_statement: 'Выписка банка',
  bank_hotline: 'Звонок в банк',
  terminal_receipt: 'Чек терминала',
  other: 'Другое',
}

export function commandStatusMeta(status: TerminalCommandStatus): {
  label: string
  tone: BadgeTone
  description: string
} {
  return TERMINAL_STATUS_META[status]
}

export function agentStateLabel(agentState: string | null | undefined): string {
  if (!agentState) return 'состояние агента не получено'
  return AGENT_STATE_LABELS[agentState] ?? agentState
}

export function commandKindLabel(kind: string | null | undefined): string {
  if (!kind) return 'команда'
  return TERMINAL_KIND_LABELS[kind] ?? kind
}

export function capabilityKindLabel(kind: string): string {
  return TERMINAL_CAPABILITY_KIND_LABELS[kind] ?? kind
}

export interface TerminalKindAvailability {
  /** Сервер отдал проверенный контракт/возможности. */
  known: boolean
  available: boolean
  reason: string | null
}

export function findTerminalCapability(
  capabilities: readonly TerminalCapabilityDto[] | null | undefined,
  kind: string,
): TerminalCapabilityDto | null {
  return capabilities?.find((capability) => capability.kind === kind) ?? null
}

/**
 * Доступность денежного метода из карточки заказа.
 *
 * Если сервер не отдал возможности (старый API/нет агента) — card остаётся
 * доступной для совместимости (предпросмотр всё равно проверит готовность),
 * SBP честно недоступен до подтверждения purchase_sbp проверенным контрактом.
 */
export function terminalKindAvailability(
  capabilities: readonly TerminalCapabilityDto[] | null | undefined,
  kind: TerminalOrderMethod,
): TerminalKindAvailability {
  if (!capabilities || capabilities.length === 0) {
    return kind === 'purchase_card'
      ? { known: false, available: true, reason: null }
      : {
          known: false,
          available: false,
          reason: 'Возможности СБП не подтверждены сервером: нужен активный агент с проверенным контрактом.',
        }
  }
  const capability = findTerminalCapability(capabilities, kind)
  if (!capability) {
    return {
      known: true,
      available: false,
      reason: `Проверенный контракт агента не разрешает ${commandKindLabel(kind)}.`,
    }
  }
  if (capability.supported && capability.reviewed && capability.available && capability.reason === null) {
    return { known: true, available: true, reason: null }
  }
  return {
    known: true,
    available: false,
    reason:
      capability.reason ??
      (!capability.supported
        ? 'Операция не поддерживается контрактом агента.'
        : !capability.reviewed
          ? 'Контракт агента не проверен; денежная операция недоступна.'
          : 'Операция сейчас недоступна по данным агента.'),
  }
}

export interface AgentContractView {
  agentId: string
  agentVersion: string | null
  contractId: string | null
  driverName: string | null
  driverVersion: string | null
  driverArchitecture: string | null
  bankTerminalId: string | null
  terminalModel: string | null
  lastSeenAt: string | null
  capabilities: TerminalCapabilityDto[]
  capabilitiesAvailable: boolean
}

/** Данные контракта/драйвера/TID для настроек; секреты/токены сюда не входят. */
export function agentContractView(agent: TerminalAgentDto): AgentContractView {
  const driver = agent.driver ?? {}
  const terminal = agent.terminal ?? {}
  const capabilities =
    agent.capabilityDetails && agent.capabilityDetails.length > 0
      ? agent.capabilityDetails
      : (agent.capabilities ?? []).map((kind) => ({ kind, supported: true, reviewed: false, available: true, reason: null }))
  const tid = asStringValue(terminal['bankTerminalId'])
  return {
    agentId: agent.id,
    agentVersion: agent.agentVersion,
    contractId: agent.contractId ?? asStringValue(driver['contractId']) ?? null,
    driverName: asStringValue(driver['name']),
    driverVersion: asStringValue(driver['version']),
    driverArchitecture: asStringValue(driver['architecture']),
    bankTerminalId: tid,
    terminalModel: asStringValue(terminal['model']),
    lastSeenAt: agent.lastSeenAt,
    capabilities,
    capabilitiesAvailable: capabilities.length > 0,
  }
}

function asStringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/** Отмена безопасна только до выдачи агенту (agentState=queued, startedAt=null). */
export function canCancelCommand(command: Pick<TerminalCommandDto, 'status' | 'agentState' | 'startedAt' | 'finishedAt'>): boolean {
  return command.status === 'pending' && command.agentState === 'queued' && command.startedAt === null && command.finishedAt === null
}

/** Ручное решение доступно только для unknown и только владельцу. */
export function canResolveManually(role: Role, command: Pick<TerminalCommandDto, 'status'>): boolean {
  return role === 'owner' && command.status === 'unknown'
}

export function terminalHasUnknown(commands: readonly Pick<TerminalCommandDto, 'status'>[]): boolean {
  return commands.some((command) => command.status === 'unknown')
}

/** Поллинг истории нужен, пока команда не пришла в терминальное состояние. */
export function commandsNeedPolling(commands: readonly Pick<TerminalCommandDto, 'status'>[]): boolean {
  return commands.some((command) => command.status === 'pending' || command.status === 'sent')
}

export function commandsTotalPages(total: number, limit: number): number {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(limit) || limit <= 0) return 0
  return Math.ceil(total / limit)
}

export function getAgentTransportState(agent: TerminalAgentDto): string | null {
  const terminal = agent.terminal
  const state = terminal?.['transportState']
  return typeof state === 'string' ? state : null
}

export function getAgentBankTerminalId(agent: TerminalAgentDto): string | null {
  const terminal = agent.terminal
  const value = terminal?.['bankTerminalId']
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

export interface AgentConnectionView {
  label: string
  tone: BadgeTone
  transportLabel: string
  lastSeenLabel: string
  online: boolean
}

/** Связь агента: revoked → отозван; нет lastSeenAt → не выходил; <2 мин → на связи. */
export function agentConnectionView(agent: TerminalAgentDto, now = Date.now()): AgentConnectionView {
  if (agent.revokedAt) {
    return {
      label: 'отозван',
      tone: 'neutral',
      transportLabel: 'транспорт недоступен',
      lastSeenLabel: 'отозван',
      online: false,
    }
  }
  const lastSeen = agent.lastSeenAt ? new Date(agent.lastSeenAt).getTime() : null
  if (lastSeen === null || Number.isNaN(lastSeen)) {
    return {
      label: 'не выходил на связь',
      tone: 'neutral',
      transportLabel: 'статус транспорта неизвестен',
      lastSeenLabel: 'ещё не подключался',
      online: false,
    }
  }
  const ageSeconds = Math.max(0, Math.round((now - lastSeen) / 1000))
  const online = ageSeconds <= 120
  const transport = getAgentTransportState(agent)
  return {
    label: online ? 'на связи' : 'нет связи',
    tone: online ? 'success' : 'warning',
    transportLabel:
      transport === 'ready'
        ? 'транспорт готов'
        : transport
          ? `транспорт: ${transport}`
          : 'статус транспорта неизвестен',
    lastSeenLabel: online ? `последняя связь ${ageSeconds} с назад` : `последняя связь ${Math.round(ageSeconds / 60)} мин назад`,
    online,
  }
}

/** Статус готовности терминала из предпросмотра: только terminalReady=true + нет blockReason. */
export function terminalReadyState(preview: TerminalCommandPreviewResult | undefined): {
  ready: boolean
  label: string
  tone: BadgeTone
  reason: string | null
} {
  if (!preview) return { ready: false, label: 'предпросмотр не выполнялся', tone: 'neutral', reason: null }
  if (preview.terminalReady && preview.blockedReason === null) {
    return { ready: true, label: 'терминал готов', tone: 'success', reason: null }
  }
  return {
    ready: false,
    label: 'терминал не готов',
    tone: 'warning',
    reason: preview.blockedReason ?? 'Причина не указана сервером',
  }
}

export function pairingRemainingSeconds(expiresAt: string, now = Date.now()): number {
  const expires = new Date(expiresAt).getTime()
  if (Number.isNaN(expires)) return 0
  return Math.max(0, Math.round((expires - now) / 1000))
}

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds))
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export interface TerminalSettingsForm {
  name: string
  workstation: string
  comPort: string
  bankTerminalId: string
}

export function settingsToTerminalForm(settings: TerminalSettingsDto): TerminalSettingsForm {
  return {
    name: settings.name,
    workstation: settings.workstation,
    comPort: settings.comPort ?? '',
    bankTerminalId: settings.bankTerminalId ?? '',
  }
}

export function validateTerminalSettingsForm(form: TerminalSettingsForm): {
  ok: boolean
  errors: Partial<Record<keyof TerminalSettingsForm, string>>
} {
  const errors: Partial<Record<keyof TerminalSettingsForm, string>> = {}
  if (form.name.trim().length < 1 || form.name.trim().length > 120) errors.name = 'Название: 1–120 символов'
  if (form.workstation.trim().length > 160) errors.workstation = 'Рабочее место: не более 160 символов'
  if (form.comPort.trim().length > 32) errors.comPort = 'COM-порт: не более 32 символов'
  if (form.bankTerminalId.trim().length > 64) errors.bankTerminalId = 'TID: не более 64 символов'
  return { ok: Object.keys(errors).length === 0, errors }
}

export interface ManualResolutionForm {
  decision: TerminalManualDecision
  method: 'card' | 'sbp'
  reason: string
  evidenceSource: TerminalManualEvidence
  reference: string
  confirmed: boolean
}

export const EMPTY_MANUAL_RESOLUTION: ManualResolutionForm = {
  decision: 'payment_confirmed',
  method: 'card',
  reason: '',
  evidenceSource: 'bank_statement',
  reference: '',
  confirmed: false,
}

/**
 * Собирает human-readable evidence для owner-API (сервер принимает ровно
 * `{decision, evidence?}`): reason/reference/source (+method для оплаты).
 * Обрезается до 1000 символов — как серверный лимит.
 */
export function buildManualResolutionEvidence(form: ManualResolutionForm): string {
  const parts = [
    `reason=${form.reason.trim()}`,
    `reference=${form.reference.trim()}`,
    `source=${form.evidenceSource}`,
  ]
  if (form.decision === 'payment_confirmed') {
    parts.push(`method=${form.method}`)
  }
  return parts.join('; ').slice(0, 1_000).trim()
}

export function validateManualResolutionForm(form: ManualResolutionForm): {
  ok: boolean
  errors: Partial<Record<keyof ManualResolutionForm, string>>
} {
  const errors: Partial<Record<keyof ManualResolutionForm, string>> = {}
  if (form.reason.trim().length < 5) errors.reason = 'Причина решения — минимум 5 символов'
  if (form.reference.trim().length < 3) errors.reference = 'Укажите ссылку/номер документа (минимум 3 символа)'
  if (!form.confirmed) errors.confirmed = 'Подтвердите, что это ручное решение, а не ответ банка'
  return { ok: Object.keys(errors).length === 0, errors }
}

/** Настройки/привязка/отзыв/ручное решение — только владелец. */
export function canManageTerminal(role: Role): boolean {
  return role === 'owner' && can(role, 'settings:manage')
}

/** Оплата картой/возврат из заказа, отмена команды — orders:payment (owner+manager). */
export function canPayViaTerminal(role: Role): boolean {
  return can(role, 'orders:payment')
}

/** История команд — finance:read (владелец/бухгалтер; у менеджера в текущем RBAC права нет). */
export function canReadTerminalHistory(role: Role): boolean {
  return can(role, 'finance:read')
}
