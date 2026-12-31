import {
  CircleAlert,
  Clock3,
  Inbox,
  Info,
  Loader2,
  ShieldCheck,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { ROLE_LABELS, type Role } from '../../lib/rbac'
import { formatSessionDateTime, type IntegrationSummary } from '../../lib/settings-model'

import './settings-v2.css'

// ── сводка для тёмного табло (только реальные данные запросов) ───────────────

export interface SettingsCompanySummary {
  version: number
  updatedAt: string | null
  timezone: string
}

export interface SettingsSessionsSummary {
  total: number
  current: number
}

export interface SettingsApiKeysSummary {
  active: number
  revoked: number
}

export interface SettingsBoardInput {
  role: Role
  canManage: boolean
  isOwner: boolean
  tabsCount: number
  tabsTotal: number
  company: SettingsCompanySummary | null
  companyFailed: boolean
  integrations: IntegrationSummary | null
  integrationsPending: boolean
  integrationsFailed: boolean
  sessions: SettingsSessionsSummary | null
  sessionsFailed: boolean
  apiKeys: SettingsApiKeysSummary | null
  apiKeysFailed: boolean
}

export interface SettingsBoardCell {
  id: 'integrations' | 'company' | 'sessions' | 'api-keys' | 'access'
  label: string
  value: string
  unit?: string
  note: string
  tone?: 'ok' | 'danger'
}

/**
 * Ячейки тёмного табло «Настройки». Каждая цифра — из ответа сервера или из прав
 * роли; пока ответа нет, показываем «…»/«—» и честную причину, без демо-значений.
 */
export function buildSettingsBoardCells(input: SettingsBoardInput): SettingsBoardCell[] {
  const cells: SettingsBoardCell[] = []

  if (input.canManage) {
    if (input.integrations) {
      const { ready, blocked, error, total } = input.integrations
      const parts = [`blocked_external ${blocked}`]
      if (error > 0) parts.push(`ошибок ${error}`)
      cells.push({
        id: 'integrations',
        label: 'Подключения',
        value: `${ready} / ${total}`,
        note: `подключено · ${parts.join(' · ')}`,
        tone: ready > 0 ? 'ok' : error > 0 ? 'danger' : undefined,
      })
    } else if (input.integrationsFailed) {
      cells.push({
        id: 'integrations',
        label: 'Подключения',
        value: '—',
        note: 'статусы не загружены · повторите на вкладке «Интеграции»',
      })
    } else {
      cells.push({
        id: 'integrations',
        label: 'Подключения',
        value: '…',
        note: input.integrationsPending ? 'загружаем статусы…' : 'статусы ещё не запрошены',
      })
    }

    if (input.company) {
      cells.push({
        id: 'company',
        label: 'Реквизиты',
        value: `v${input.company.version}`,
        note: `обновлено ${formatSessionDateTime(input.company.updatedAt)} · ${input.company.timezone}`,
      })
    } else if (input.companyFailed) {
      cells.push({
        id: 'company',
        label: 'Реквизиты',
        value: '—',
        note: 'не загружены · повторите на вкладке «Компания»',
      })
    } else {
      cells.push({ id: 'company', label: 'Реквизиты', value: '…', note: 'загружаем реквизиты…' })
    }
  }

  if (input.sessions) {
    cells.push({
      id: 'sessions',
      label: 'Сессии',
      value: String(input.sessions.total),
      unit: 'активных',
      note: `текущая в списке: ${input.sessions.current > 0 ? 'да' : 'нет'}`,
    })
  } else if (input.sessionsFailed) {
    cells.push({
      id: 'sessions',
      label: 'Сессии',
      value: '—',
      note: 'список не загружен · повторите на вкладке «Сессии»',
    })
  } else {
    cells.push({ id: 'sessions', label: 'Сессии', value: '…', note: 'загружаем сессии…' })
  }

  if (input.isOwner) {
    if (input.apiKeys) {
      cells.push({
        id: 'api-keys',
        label: 'API-ключи',
        value: String(input.apiKeys.active),
        unit: 'активных',
        note: `отозвано ${input.apiKeys.revoked} · всего ${input.apiKeys.active + input.apiKeys.revoked}`,
      })
    } else if (input.apiKeysFailed) {
      cells.push({
        id: 'api-keys',
        label: 'API-ключи',
        value: '—',
        note: 'ключи не загружены · повторите на вкладке «API-ключи»',
      })
    } else {
      cells.push({ id: 'api-keys', label: 'API-ключи', value: '…', note: 'загружаем ключи…' })
    }
  }

  cells.push({
    id: 'access',
    label: 'Доступ',
    value: `${input.tabsCount} / ${input.tabsTotal}`,
    note: `разделов · роль «${ROLE_LABELS[input.role]}»${input.canManage ? '' : ' · только личные настройки'}`,
  })

  return cells
}

// ── hero ─────────────────────────────────────────────────────────────────────

export interface SettingsV2HeroProps {
  role: Role
  userName: string
  companyName: string
  canManage: boolean
  activeTabLabel: string
  tabsCount: number
  tabsTotal: number
}

/**
 * Шапка «Системы»: H1, роль, название компании из сессии, реальные часы браузера
 * и текущий раздел. Никаких выдуманных дат, смен или счётчиков.
 */
export function SettingsV2Hero({
  role,
  userName,
  companyName,
  canManage,
  activeTabLabel,
  tabsCount,
  tabsTotal,
}: SettingsV2HeroProps) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)

  return (
    <header className="set2-hero">
      <div className="set2-hero__main">
        <p className="set2-hero__kicker">
          <span className="set2-hero__tick" aria-hidden="true" />
          <span>Система</span>
          <span className="set2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span>{ROLE_LABELS[role]}</span>
        </p>
        <div className="set2-hero__title-row">
          <h1 className="set2-hero__title">Настройки</h1>
          <span className="set2-chip set2-chip--owner">{companyName}</span>
        </div>
        <p className="set2-hero__lede">
          Реквизиты компании, профиль, сессии, API-ключи и статусы интеграций. Секреты показываются один раз, состояние
          берётся из ответа сервера.
        </p>
        <p className="set2-hero__meta">
          <span className="set2-hero__clock">
            <Clock3 aria-hidden="true" />
            <time dateTime={now.toISOString()}>
              сейчас {clock.period}, {clock.fullDate} · {clock.time}
            </time>
          </span>
          <span className="set2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span>часовой пояс {clock.timeZone}</span>
          <span className="set2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span>{userName}</span>
          <span className="set2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span>раздел: {activeTabLabel}</span>
        </p>
      </div>
      <div className="set2-hero__aside">
        <span className={`set2-chip${canManage ? ' set2-chip--signal' : ''}`}>
          {canManage ? 'управление настройками' : 'только личные настройки'}
        </span>
        <span className="set2-hero__count">
          <span className="set2-mono">{tabsCount}</span> из <span className="set2-mono">{tabsTotal}</span> разделов доступно
        </span>
      </div>
    </header>
  )
}

// ── тёмное табло ─────────────────────────────────────────────────────────────

export function SettingsV2Board({ input }: { input: SettingsBoardInput }) {
  const cells = buildSettingsBoardCells(input)

  return (
    <>
      <section className="set2-board" aria-label="Сводка настроек и статусов">
        {cells.map((cell) => (
          <div
            key={cell.id}
            className={`set2-board__cell${cell.tone ? ` set2-board__cell--${cell.tone}` : ''}`}
            data-metric={cell.id}
          >
            <span className="set2-board__label">{cell.label}</span>
            <span className="set2-board__value">
              {cell.value}
              {cell.unit ? <span className="set2-board__unit">{cell.unit}</span> : null}
            </span>
            <span className="set2-board__note">{cell.note}</span>
          </div>
        ))}
      </section>
      <p className="set2-board__caption">
        Табло собрано из ответов сервера: подключения — статусы адаптеров, реквизиты — версия записи, сессии и ключи — ваши
        собственные. Секреты в интерфейсе не показываются.
      </p>
    </>
  )
}

// ── честные состояния ────────────────────────────────────────────────────────

export type Set2StateKind = 'loading' | 'empty' | 'error' | 'warning' | 'info' | 'success'

const SET2_STATE_ICONS: Record<Set2StateKind, LucideIcon> = {
  loading: Loader2,
  empty: Inbox,
  error: CircleAlert,
  warning: TriangleAlert,
  info: Info,
  success: ShieldCheck,
}

export interface Set2StateProps {
  kind: Set2StateKind
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  compact?: boolean
}

/** Состояние панели в языке v2: иконка, заголовок, объяснение и действия. */
export function Set2State({ kind, title, description, actions, compact = false }: Set2StateProps) {
  const Icon = SET2_STATE_ICONS[kind]
  return (
    <div
      className={`set2-state set2-state--${kind}${compact ? ' set2-state--compact' : ''}`}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-busy={kind === 'loading' ? true : undefined}
    >
      <span className="set2-state__icon" aria-hidden="true">
        <Icon className={kind === 'loading' ? 'set2-spin' : undefined} />
      </span>
      <div className="set2-state__body">
        <p className="set2-state__title">{title}</p>
        {description ? <p className="set2-state__text">{description}</p> : null}
        {actions ? <div className="set2-state__actions">{actions}</div> : null}
      </div>
    </div>
  )
}
