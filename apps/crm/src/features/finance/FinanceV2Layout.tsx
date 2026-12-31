import { Button } from '@autopartsdemo/ui'
import { Plus, RefreshCw } from 'lucide-react'
import { useRef, type ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { handleTabKeyDown } from '../../components/tabs-nav'
import type { FinanceSummaryDto } from '../../lib/finance-api'
import { safeFormatRub } from '../../lib/money'

import './finance-v2.css'

export type FinanceV2Tab = 'journal' | 'fees' | 'purchases'

// ── общие форматтеры презентации ─────────────────────────────────────────────

/** Дата журнала: ISO-дата → ДД.ММ.ГГГГ; нераспознанная строка остаётся как есть. */
export function formatDisplayDate(value: string | null | undefined): string {
  if (!value) return '—'
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value
}

/** Сумма со знаком: «+1 234,00 ₽», «−1 234,00 ₽», «0,00 ₽». */
export function formatSignedRub(kopecks: number): string {
  if (kopecks > 0) return `+${safeFormatRub(kopecks)}`
  if (kopecks < 0) return `−${safeFormatRub(Math.abs(kopecks))}`
  return safeFormatRub(0)
}

/** Неразрывные пробелы в разрядах, чтобы сумма на табло не рвалась по группам. */
function formatBoardRub(kopecks: number): string {
  return safeFormatRub(kopecks).replace(/ /g, '\u00A0')
}

function formatBoardNet(kopecks: number): string {
  if (kopecks > 0) return `+${formatBoardRub(kopecks)}`
  if (kopecks < 0) return `−${formatBoardRub(Math.abs(kopecks))}`
  return formatBoardRub(0)
}

export function formatPeriodLabel(from: string | undefined, to: string | undefined): string {
  if (from && to) return `${formatDisplayDate(from)} — ${formatDisplayDate(to)}`
  if (from) return `с ${formatDisplayDate(from)}`
  if (to) return `по ${formatDisplayDate(to)}`
  return 'за всё время'
}

// ── hero ─────────────────────────────────────────────────────────────────────

export function FinanceV2Hero({
  canEdit,
  isRefreshing,
  onRefresh,
  onManualEntry,
}: {
  canEdit: boolean
  isRefreshing: boolean
  onRefresh: () => void
  onManualEntry: () => void
}) {
  const clock = formatShellClock(useMinuteClock())

  return (
    <header className="fv2-hero">
      <div className="fv2-hero__main">
        <h1 className="fv2-hero__title">
          <span className="fv2-hero__kicker">Финансы</span>
          <span className="fv2-hero__name">Деньги</span>
        </h1>
        <p className="fv2-hero__lede">
          Журнал операций, комиссии и закупочный учёт: ручные записи, платежи, возвраты и сторно. Суммы — в рублях.
        </p>
        <p className="fv2-hero__meta">
          <span>Сегодня</span>
          <span aria-hidden="true">·</span>
          <span className="fv2-mono">{clock.fullDate}</span>
          <span aria-hidden="true">·</span>
          <span className="fv2-mono">{clock.time}</span>
          <span aria-hidden="true">·</span>
          <span>{clock.timeZone}</span>
          {canEdit ? null : (
            <>
              <span aria-hidden="true">·</span>
              <span className="fv2-hero__ro">только чтение</span>
            </>
          )}
        </p>
      </div>
      <div className="fv2-hero__actions">
        <Button variant="secondary" size="md" onClick={onRefresh} loading={isRefreshing} loadingLabel="Обновляем">
          <RefreshCw aria-hidden="true" />
          Обновить
        </Button>
        {canEdit ? (
          <Button size="md" onClick={onManualEntry}>
            <Plus aria-hidden="true" />
            Ручная запись
          </Button>
        ) : null}
      </div>
    </header>
  )
}

// ── табло итогов ─────────────────────────────────────────────────────────────

interface BoardCell {
  key: string
  label: string
  value: number | undefined
  display: (value: number) => string
  note: string
  modifier?: 'ok' | 'risk'
}

export function FinanceV2Board({
  summary,
  isPending,
  error,
  from,
  to,
  onRetry,
}: {
  summary: FinanceSummaryDto | undefined
  isPending: boolean
  error: unknown
  from: string | undefined
  to: string | undefined
  onRetry: () => void
}) {
  if (error) {
    return (
      <FinanceV2State
        kind="error"
        title="Не удалось загрузить итоги"
        description="Журнал доступен, но сводные суммы не получены. Проверьте соединение и повторите."
        actions={
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Повторить
          </Button>
        }
      />
    )
  }

  const loading = isPending || summary === undefined
  const net = summary?.netKopecks
  const cells: BoardCell[] = [
    {
      key: 'income',
      label: 'Доходы',
      value: summary?.incomeKopecks,
      display: formatBoardRub,
      note: 'поступления по журналу за период',
    },
    {
      key: 'expense',
      label: 'Расходы',
      value: summary?.expenseKopecks,
      display: formatBoardRub,
      note: 'списания по журналу за период',
    },
    {
      key: 'refunds',
      label: 'Возвраты',
      value: summary?.refundsKopecks,
      display: formatBoardRub,
      note: 'возвраты по заказам',
    },
    {
      key: 'net',
      label: 'Итог',
      value: net,
      display: formatBoardNet,
      // net — серверный summary.netKopecks: он уже включает знаковое сторно.
      note: 'доходы − расходы − возвраты + сторно',
      ...(net !== undefined && net > 0 ? { modifier: 'ok' as const } : {}),
      ...(net !== undefined && net < 0 ? { modifier: 'risk' as const } : {}),
    },
  ]
  const period = formatPeriodLabel(from, to)

  return (
    <section className="fv2-board-wrap" aria-label="Сводка по журналу">
      <div className="fv2-board" role="group" aria-label={`Движение денег: ${period}`} aria-busy={loading || undefined}>
        {cells.map((cell) => (
          <div
            key={cell.key}
            className={`fv2-board__cell${cell.modifier ? ` fv2-board__cell--${cell.modifier}` : ''}`}
          >
            <span className="fv2-board__label">{cell.label}</span>
            <span className="fv2-board__value">
              {loading || cell.value === undefined ? (
                <span className="fv2-skeleton fv2-skeleton--board" aria-hidden="true" />
              ) : (
                cell.display(cell.value)
              )}
            </span>
            <span className="fv2-board__note">{cell.note}</span>
          </div>
        ))}
      </div>
      <p className="fv2-board-caption">
        Сводка по журналу · {period}. Итог = доходы − расходы − возвраты + сторно: сторно дохода уменьшает
        итог, сторно расхода или возврата увеличивает. Это движение денег по операциям, а не выручка.
      </p>
    </section>
  )
}

// ── вкладки разделов ─────────────────────────────────────────────────────────

export function FinanceV2Tabs({
  activeTab,
  canSeePurchasesTab,
  journalCount,
  onChange,
}: {
  activeTab: FinanceV2Tab
  canSeePurchasesTab: boolean
  journalCount: number | null
  onChange: (tab: FinanceV2Tab) => void
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const tabs: Array<{ id: FinanceV2Tab; label: string; count?: number | null }> = [
    { id: 'journal', label: 'Журнал', count: journalCount },
    { id: 'fees', label: 'Комиссии' },
    ...(canSeePurchasesTab ? [{ id: 'purchases' as const, label: 'Закупки' }] : []),
  ]

  return (
    <div role="tablist" aria-label="Разделы денег" className="fv2-tabs">
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          ref={(node) => {
            tabRefs.current[index] = node
          }}
          id={`finance-tab-${tab.id}`}
          aria-controls={`finance-panel-${tab.id}`}
          aria-selected={activeTab === tab.id}
          tabIndex={activeTab === tab.id ? 0 : -1}
          className="fv2-tab"
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) =>
            handleTabKeyDown(
              event,
              index,
              tabs.length,
              (nextIndex) => {
                const next = tabs[nextIndex]
                if (next) onChange(next.id)
              },
              tabRefs,
            )
          }
        >
          {tab.label}
          {typeof tab.count === 'number' ? <span className="fv2-tab__count">{tab.count}</span> : null}
        </button>
      ))}
    </div>
  )
}

// ── честные состояния и уведомления ──────────────────────────────────────────

export type FinanceV2StateKind = 'empty' | 'error' | 'info' | 'warning'

export function FinanceV2State({
  kind,
  title,
  description,
  actions,
  meta,
}: {
  kind: FinanceV2StateKind
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  meta?: ReactNode
}) {
  return (
    <div className={`fv2-state fv2-state--${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <p className="fv2-state__title">{title}</p>
      {description ? <p className="fv2-state__text">{description}</p> : null}
      {meta ? <p className="fv2-state__meta">{meta}</p> : null}
      {actions ? <div className="fv2-state__actions">{actions}</div> : null}
    </div>
  )
}

export function FinanceV2Notice({ tone = 'ok', children }: { tone?: 'ok' | 'info' | 'warning'; children: ReactNode }) {
  return (
    <p role="status" className={`fv2-notice fv2-notice--${tone}`}>
      {children}
    </p>
  )
}
