import { BarChart3, Clock3, Loader2, RotateCw, TrendingUp, TriangleAlert } from 'lucide-react'
import { useRef, type ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { handleTabKeyDown } from '../../components/tabs-nav'
import { ROLE_LABELS, type Role } from '../../lib/rbac'
import {
  PERIOD_PRESET_LABELS,
  formatReportDate,
  type PeriodPreset,
  type PeriodRange,
} from '../../lib/reports-model'

import './reports-v2.css'

// ── вкладки отчёта ───────────────────────────────────────────────────────────

export const REPORT_TABS = ['sales', 'profit'] as const
export type ReportTab = (typeof REPORT_TABS)[number]

export const REPORT_TAB_LABELS: Record<ReportTab, string> = {
  sales: 'Продажи',
  profit: 'Прибыль',
}

export function isReportTab(value: unknown): value is ReportTab {
  return value === 'sales' || value === 'profit'
}

/** Человекочитаемый диапазон: «15.12.2026» или «01.12.2026 — 16.12.2026». */
export function formatReportPeriodLabel(period: PeriodRange): string {
  const from = period.from ? formatReportDate(period.from) : ''
  const to = period.to ? formatReportDate(period.to) : ''
  if (from && to) {
    return from === to ? from : `${from} — ${to}`
  }
  if (from) {
    return `с ${from}`
  }
  if (to) {
    return `по ${to}`
  }
  return 'период не задан'
}

// ── hero ─────────────────────────────────────────────────────────────────────

export interface ReportsV2HeroProps {
  role: Role
  canSeeProfit: boolean
  preset: PeriodPreset
  period: PeriodRange
  periodError: string | null
  isRefreshing: boolean
  onRefresh: () => void
}

/**
 * Шапка станции «Отчёты»: H1, лид, реальные часы браузера и бейдж периода.
 * Часы те же, что в мачте оболочки: без выдуманных смен и номеров.
 */
export function ReportsV2Hero({
  role,
  canSeeProfit,
  preset,
  period,
  periodError,
  isRefreshing,
  onRefresh,
}: ReportsV2HeroProps) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)
  const periodLabel = formatReportPeriodLabel(period)

  return (
    <header className="rep2-hero">
      <div className="rep2-hero__main">
        <p className="rep2-hero__kicker">
          <span className="rep2-hero__tick" aria-hidden="true" />
          <span>Деньги</span>
          <span className="rep2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span>{ROLE_LABELS[role]}</span>
        </p>
        <div className="rep2-hero__title-row">
          <h1 className="rep2-hero__title">Отчёты</h1>
          <span className="rep2-chip rep2-chip--period">
            <span>{PERIOD_PRESET_LABELS[preset]}</span>
            <span aria-hidden="true">·</span>
            <span className="rep2-mono">{periodLabel}</span>
          </span>
        </div>
        <p className="rep2-hero__lede">
          Фактические продажи и возвраты за период и управленческий отчёт прибыли. Продажи считаются по дате выдачи, а
          не по статусу заказа.
        </p>
        <p className="rep2-hero__meta">
          <span className="rep2-hero__clock">
            <Clock3 aria-hidden="true" />
            <time dateTime={now.toISOString()}>
              сейчас {clock.period}, {clock.fullDate} · {clock.time}
            </time>
          </span>
          <span className="rep2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span>часовой пояс {clock.timeZone}</span>
          <span className="rep2-hero__dot" aria-hidden="true">
            ·
          </span>
          <span className="rep2-hero__access">
            {canSeeProfit ? 'доступ: продажи, CSV и прибыль' : 'доступ: продажи и CSV · прибыль только владельцу'}
          </span>
        </p>
      </div>
      <div className="rep2-hero__actions">
        <button
          type="button"
          className="rep2-btn rep2-btn--secondary"
          onClick={onRefresh}
          disabled={isRefreshing || periodError !== null}
          aria-busy={isRefreshing || undefined}
        >
          <RotateCw aria-hidden="true" className={isRefreshing ? 'rep2-spin' : undefined} />
          {isRefreshing ? 'Обновляем…' : 'Обновить'}
        </button>
      </div>
    </header>
  )
}

// ── вкладки: продажи всегда, прибыль — только при праве reports:profit ────────

export function ReportsV2Tabs({
  activeTab,
  canSeeProfit,
  onChange,
}: {
  activeTab: ReportTab
  canSeeProfit: boolean
  onChange: (tab: ReportTab) => void
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const visibleTabs: ReportTab[] = REPORT_TABS.filter((value) => value !== 'profit' || canSeeProfit)

  return (
    <div role="tablist" aria-label="Отчёты" className="rep2-tabs">
      {visibleTabs.map((value, index) => (
        <button
          key={value}
          ref={(node) => {
            tabRefs.current[index] = node
          }}
          type="button"
          role="tab"
          id={`reports-tab-${value}`}
          aria-selected={activeTab === value}
          aria-controls={`reports-panel-${value}`}
          tabIndex={activeTab === value ? 0 : -1}
          className="rep2-tab"
          onClick={() => onChange(value)}
          onKeyDown={(event) =>
            handleTabKeyDown(
              event,
              index,
              visibleTabs.length,
              (nextIndex) => {
                const next = visibleTabs[nextIndex]
                if (next) onChange(next)
              },
              tabRefs,
            )
          }
        >
          {value === 'profit' ? <TrendingUp aria-hidden="true" className="rep2-tab__icon" /> : null}
          <span>{REPORT_TAB_LABELS[value]}</span>
        </button>
      ))}
    </div>
  )
}

// ── честные состояния и уведомления ──────────────────────────────────────────

export type ReportsV2StateKind = 'empty' | 'error' | 'warning' | 'loading' | 'info'

const STATE_ICONS: Record<ReportsV2StateKind, typeof BarChart3> = {
  empty: BarChart3,
  error: TriangleAlert,
  warning: TriangleAlert,
  loading: Loader2,
  info: TriangleAlert,
}

export function ReportsV2State({
  kind,
  title,
  description,
  actions,
  meta,
}: {
  kind: ReportsV2StateKind
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  meta?: ReactNode
}) {
  const Icon = STATE_ICONS[kind]
  return (
    <div
      className={`rep2-state rep2-state--${kind}`}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-busy={kind === 'loading' ? true : undefined}
    >
      <span className="rep2-state__icon" aria-hidden="true">
        <Icon className={kind === 'loading' ? 'rep2-spin' : undefined} />
      </span>
      <div className="rep2-state__body">
        <p className="rep2-state__title">{title}</p>
        {description ? <p className="rep2-state__text">{description}</p> : null}
        {meta ? <p className="rep2-state__meta">{meta}</p> : null}
        {actions ? <div className="rep2-state__actions">{actions}</div> : null}
      </div>
    </div>
  )
}

export function ReportsV2Notice({
  tone = 'ok',
  children,
}: {
  tone?: 'ok' | 'info' | 'warning'
  children: ReactNode
}) {
  return (
    <p role="status" className={`rep2-notice rep2-notice--${tone}`}>
      {children}
    </p>
  )
}
