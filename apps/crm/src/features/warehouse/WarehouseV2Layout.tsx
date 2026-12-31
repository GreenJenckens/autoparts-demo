import { Boxes, Clock3, History, PackageCheck, PackageSearch, RefreshCw } from 'lucide-react'
import { useRef, type ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { handleTabKeyDown } from '../../components/tabs-nav'
import type { LotDto, MovementDto, ReceiptSummaryDto } from '../../lib/orders-api'
import { roleLabel, type Role } from '../../lib/rbac'
import type { WarehouseTab } from '../orders/registry-search'
import {
  movementsWord,
  summarizeLots,
  summarizeMovements,
  summarizeReceipts,
  warehouseSnapshotLabel,
  type WarehouseTone,
} from './WarehouseV2Model'

import './warehouse-v2.css'

/** Минимальный срез результата TanStack Query, нужный презентации v2. */
export interface WarehouseQuerySlice<T> {
  data: T | undefined
  isPending: boolean
  isError: boolean
}

type BoardTone = 'signal' | 'warn' | 'ok'

function classNames(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ')
}

// ── Hero ─────────────────────────────────────────────────────────────────────

export interface WarehouseV2HeroProps {
  role: Role
  receipts: WarehouseQuerySlice<ReceiptSummaryDto[]>
  lots: WarehouseQuerySlice<LotDto[]>
  movements: WarehouseQuerySlice<MovementDto[]>
  isRefreshing: boolean
  onRefresh: () => void
  /** Первая открытая приёмка для быстрого действия; null — очереди нет или она не загрузилась. */
  nextReceipt: ReceiptSummaryDto | null
  onAcceptNext: (receipt: ReceiptSummaryDto) => void
}

/**
 * Hero склада v2: надзаголовок «Поставки», крупное «Склад», живое местное время,
 * роль и честный чип загруженных объёмов. Числа — только из реальных ответов API.
 */
export function WarehouseV2Hero({
  role,
  receipts,
  lots,
  movements,
  isRefreshing,
  onRefresh,
  nextReceipt,
  onAcceptNext,
}: WarehouseV2HeroProps) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)

  const receiptsData = receipts.isError ? undefined : receipts.data
  const lotsData = lots.isError ? undefined : lots.data
  const movementsData = movements.isError ? undefined : movements.data
  const allReady = receiptsData !== undefined && lotsData !== undefined && movementsData !== undefined
  const errorsCount = [receipts, lots, movements].filter((slice) => slice.isError).length

  let chipState: 'ready' | 'pending' | 'error' = 'pending'
  let chipLabel = 'загружаем склад…'
  if (errorsCount === 3) {
    chipState = 'error'
    chipLabel = 'данные склада недоступны'
  } else if (errorsCount > 0) {
    chipState = 'error'
    chipLabel = 'часть данных склада недоступна'
  } else if (allReady) {
    chipState = 'ready'
    chipLabel = `загружено: ${warehouseSnapshotLabel({
      receipts: receiptsData.length,
      lots: lotsData.length,
      movements: movementsData.length,
    })}`
  }

  return (
    <header className="wh2-hero">
      <div className="wh2-hero__main">
        <div className="wh2-hero__title-row">
          <h1 className="wh2-hero__title">
            <span className="wh2-hero__kicker">Поставки</span>
            <span className="wh2-hero__name">Склад</span>
          </h1>
          <span className="wh2-hero__chip" data-state={chipState} role="status">
            {chipLabel}
          </span>
        </div>
        <p className="wh2-hero__lede">
          Рабочее место склада: очередь приёмки с частичной приёмкой, остатки по партиям и журнал движений.
          Транзитная модель — товар принимается в партии и резервируется под заказ.
        </p>
        <p className="wh2-hero__meta">
          <Clock3 aria-hidden="true" className="wh2-ico" />
          <time className="wh2-mono" dateTime={now.toISOString()}>
            {clock.time}, {clock.fullDate}
          </time>
          <span aria-hidden="true" className="wh2-hero__dot">
            ·
          </span>
          <span>местное время, {clock.timeZone}</span>
          <span aria-hidden="true" className="wh2-hero__dot">
            ·
          </span>
          <span>роль: {roleLabel(role)}</span>
        </p>
      </div>
      <div className="wh2-hero__actions">
        <button
          type="button"
          className="wh2-btn wh2-btn--secondary"
          onClick={onRefresh}
          disabled={isRefreshing}
          aria-busy={isRefreshing || undefined}
        >
          <RefreshCw aria-hidden="true" className={isRefreshing ? 'wh2-spin' : undefined} />
          Обновить
        </button>
        {nextReceipt ? (
          <button
            type="button"
            className="wh2-btn wh2-btn--primary"
            onClick={() => onAcceptNext(nextReceipt)}
          >
            <PackageCheck aria-hidden="true" />
            Принять № {nextReceipt.orderNumber}
          </button>
        ) : null}
      </div>
    </header>
  )
}

// ── Тёмное табло ──────────────────────────────────────────────────────────────

interface BoardCell {
  key: string
  label: string
  icon: ReactNode
  tone?: BoardTone
  /** undefined — значения нет (загрузка или ошибка), подменять нулём нельзя. */
  value: number | undefined
  unit?: string
  note: string
  loading: boolean
}

function sourceNote<T>(slice: WarehouseQuerySlice<T>): string {
  return slice.isError ? 'ошибка загрузки' : 'нет данных'
}

export interface WarehouseV2BoardProps {
  receipts: WarehouseQuerySlice<ReceiptSummaryDto[]>
  lots: WarehouseQuerySlice<LotDto[]>
  movements: WarehouseQuerySlice<MovementDto[]>
}

/**
 * Тёмное табло из реальных счётчиков загруженных списков:
 * очередь приёмки, остаток к приёмке, остаток в партиях и движения.
 * Ошибка одного запроса не обнуляет и не прячет остальные ячейки.
 */
export function WarehouseV2Board({ receipts, lots, movements }: WarehouseV2BoardProps) {
  const receiptsData = receipts.isError ? undefined : receipts.data
  const lotsData = lots.isError ? undefined : lots.data
  const movementsData = movements.isError ? undefined : movements.data
  const receiptsSummary = receiptsData !== undefined ? summarizeReceipts(receiptsData) : null
  const lotsSummary = lotsData !== undefined ? summarizeLots(lotsData) : null
  const movementsSummary = movementsData !== undefined ? summarizeMovements(movementsData) : null

  const cells: BoardCell[] = [
    receiptsSummary
      ? {
          key: 'queue',
          label: 'Очередь приёмки',
          icon: <PackageCheck aria-hidden="true" className="wh2-board__icon" />,
          tone: receiptsSummary.open > 0 ? 'signal' : 'ok',
          value: receiptsSummary.open,
          note:
            receiptsSummary.open === 0
              ? 'открытых приёмок нет'
              : `черновиков: ${receiptsSummary.draft} · частично: ${receiptsSummary.partiallyReceived}`,
          loading: false,
        }
      : {
          key: 'queue',
          label: 'Очередь приёмки',
          icon: <PackageCheck aria-hidden="true" className="wh2-board__icon" />,
          value: undefined,
          note: receipts.isPending ? '' : sourceNote(receipts),
          loading: receipts.isPending,
        },
    receiptsSummary
      ? {
          key: 'remaining',
          label: 'Осталось принять',
          icon: <PackageSearch aria-hidden="true" className="wh2-board__icon" />,
          value: receiptsSummary.openRemaining,
          unit: 'шт.',
          note:
            receiptsSummary.open === 0
              ? 'открытых приёмок нет'
              : `принято ${receiptsSummary.openReceived} из ${receiptsSummary.openExpected} шт. · открытых: ${receiptsSummary.open}`,
          loading: false,
        }
      : {
          key: 'remaining',
          label: 'Осталось принять',
          icon: <PackageSearch aria-hidden="true" className="wh2-board__icon" />,
          value: undefined,
          note: receipts.isPending ? '' : sourceNote(receipts),
          loading: receipts.isPending,
        },
    lotsSummary
      ? {
          key: 'lots',
          label: 'Остаток в партиях',
          icon: <Boxes aria-hidden="true" className="wh2-board__icon" />,
          tone: lotsSummary.qtyRemaining > 0 ? 'ok' : undefined,
          value: lotsSummary.qtyRemaining,
          unit: 'шт.',
          note:
            lotsSummary.count === 0
              ? 'партий с остатком нет'
              : `партий с остатком: ${lotsSummary.count} · принято в них ${lotsSummary.qtyReceived} шт.`,
          loading: false,
        }
      : {
          key: 'lots',
          label: 'Остаток в партиях',
          icon: <Boxes aria-hidden="true" className="wh2-board__icon" />,
          value: undefined,
          note: lots.isPending ? '' : sourceNote(lots),
          loading: lots.isPending,
        },
    movementsSummary
      ? {
          key: 'movements',
          label: 'Движения склада',
          icon: <History aria-hidden="true" className="wh2-board__icon" />,
          value: movementsSummary.count,
          unit: movementsWord(movementsSummary.count),
          note:
            movementsSummary.count === 0
              ? 'движений пока нет'
              : `приход +${movementsSummary.incomingQty} · расход −${movementsSummary.outgoingQty} шт.`,
          loading: false,
        }
      : {
          key: 'movements',
          label: 'Движения склада',
          icon: <History aria-hidden="true" className="wh2-board__icon" />,
          value: undefined,
          note: movements.isPending ? '' : sourceNote(movements),
          loading: movements.isPending,
        },
  ]

  const loadingAny = cells.some((cell) => cell.loading)

  return (
    <section className="wh2-board-wrap" aria-label="Сводка склада по загруженным данным">
      <dl className="wh2-board" aria-busy={loadingAny || undefined}>
        {cells.map((cell) => (
          <div
            key={cell.key}
            className={classNames('wh2-board__cell', cell.tone ? `wh2-board__cell--${cell.tone}` : null)}
          >
            <dt className="wh2-board__term">
              <span className="wh2-board__label">{cell.label}</span>
              {cell.icon}
            </dt>
            {cell.loading ? (
              <dd className="wh2-board__value wh2-board__value--loading" aria-hidden="true">
                <span className="wh2-board__skel" />
              </dd>
            ) : (
              <dd
                className={classNames(
                  'wh2-board__value',
                  cell.value === undefined ? 'wh2-board__value--empty' : null,
                )}
              >
                {cell.value === undefined ? '—' : cell.value}
                {cell.value !== undefined && cell.unit ? (
                  <span className="wh2-board__unit">{cell.unit}</span>
                ) : null}
              </dd>
            )}
            <dd className="wh2-board__note">{cell.loading ? '' : cell.note}</dd>
          </div>
        ))}
      </dl>
      <p className="wh2-board-caption">
        По загруженным данным API: до 50 приёмок, до 100 партий с остатком и последние 50 движений. Это складской
        срез, а не итоги по всей базе и не бухгалтерский учёт.
      </p>
    </section>
  )
}

// ── Вкладки ───────────────────────────────────────────────────────────────────

const TABS: readonly { id: WarehouseTab; label: string }[] = [
  { id: 'receipts', label: 'Приёмка' },
  { id: 'lots', label: 'Остатки' },
  { id: 'movements', label: 'Движения' },
]

export function WarehouseV2Tabs({
  activeTab,
  counts,
  onChange,
}: {
  activeTab: WarehouseTab
  counts: Partial<Record<WarehouseTab, number>>
  onChange: (tab: WarehouseTab) => void
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  return (
    <div role="tablist" aria-label="Разделы склада" className="wh2-tabs">
      {TABS.map((tab, index) => {
        const count = counts[tab.id]
        const active = activeTab === tab.id
        return (
          <button
            key={tab.id}
            ref={(node) => {
              tabRefs.current[index] = node
            }}
            type="button"
            role="tab"
            id={`warehouse-tab-${tab.id}`}
            aria-controls={`warehouse-panel-${tab.id}`}
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className="wh2-tab"
            onClick={() => onChange(tab.id)}
            onKeyDown={(event) =>
              handleTabKeyDown(
                event,
                index,
                TABS.length,
                (nextIndex) => {
                  const next = TABS[nextIndex]
                  if (next) onChange(next.id)
                },
                tabRefs,
              )
            }
          >
            {tab.label}
            {typeof count === 'number' ? (
              <span className="wh2-tab__count" aria-hidden="true">
                {count}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

// ── Чипы, состояния, скелет ───────────────────────────────────────────────────

export function WarehouseV2Chip({ tone = 'neutral', children }: { tone?: WarehouseTone; children: ReactNode }) {
  return <span className={`wh2-chip wh2-chip--${tone}`}>{children}</span>
}

export function WarehouseV2State({
  kind,
  icon,
  title,
  description,
  meta,
  actions,
  className,
}: {
  kind: 'error' | 'empty' | 'info'
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <div
      className={classNames('wh2-state', `wh2-state--${kind}`, className)}
      role={kind === 'error' ? 'alert' : 'status'}
    >
      {icon ? (
        <span className="wh2-state__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <div className="wh2-state__body">
        <p className="wh2-state__title">{title}</p>
        {description ? <p className="wh2-state__text">{description}</p> : null}
        {meta ? <p className="wh2-state__meta">{meta}</p> : null}
        {actions ? <div className="wh2-state__actions">{actions}</div> : null}
      </div>
    </div>
  )
}

/** Скелет загрузки в форме строк: те же габариты, без выдуманных значений. */
export function WarehouseV2Skeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div className="wh2-skeleton" role="status" aria-live="polite">
      <span className="wh2-sr-only">{label}</span>
      <div aria-hidden="true" className="wh2-skeleton__rows">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="wh2-skeleton__row">
            <span className="wh2-skeleton__bar wh2-skeleton__bar--icon" />
            <span className="wh2-skeleton__lines">
              <span className="wh2-skeleton__bar wh2-skeleton__bar--title" />
              <span className="wh2-skeleton__bar wh2-skeleton__bar--text" />
            </span>
            <span className="wh2-skeleton__bar wh2-skeleton__bar--pill" />
          </div>
        ))}
      </div>
    </div>
  )
}
