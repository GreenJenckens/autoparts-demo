import { Status } from '@autopartsdemo/ui'
import { Link } from '@tanstack/react-router'
import {
  ArrowRight,
  BarChart3,
  Clock3,
  FileText,
  HelpCircle,
  PackageCheck,
  Plus,
  Receipt,
  RotateCw,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBasket,
  ShoppingCart,
  Users,
  Wallet,
  Warehouse,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { formatTime } from '../../lib/format'
import { useHealth } from '../../lib/health'
import { safeFormatRub } from '../../lib/money'
import type { AppPath } from '../../lib/nav'
import { describeOverviewError, type OverviewDto } from '../../lib/overview-api'
import {
  formatSignedKopecks,
  overviewGeneratedLabel,
  overviewQueues,
  overviewStatusRows,
  TODAY_NET_FORMULA,
  todayNetKopecks,
  type OverviewQueueKey,
  type OverviewStatusRow,
} from '../../lib/overview-model'
import { ROLE_LABELS, can, type Role } from '../../lib/rbac'
import { useSession } from '../../lib/session'
import { useOverviewQuery } from './queries'

import './shift-v2.css'

/** Иконка очереди для карточки «Очереди». Источник числа — только `GET /overview`. */
const QUEUE_ICONS: Record<OverviewQueueKey, LucideIcon> = {
  orders: FileText,
  receipts: Receipt,
  issue: PackageCheck,
}

/** День недели по реальным местным часам браузера; при сбое Intl — без дня недели. */
function weekdayLabel(date: Date): string {
  try {
    return new Intl.DateTimeFormat('ru-RU', { weekday: 'long' }).format(date)
  } catch {
    return ''
  }
}

function Stat({
  label,
  icon: Icon,
  value,
  unit,
  hint,
  link,
}: {
  label: string
  icon: LucideIcon
  value: ReactNode
  unit?: string
  hint: string
  link?: ReactNode
}) {
  return (
    <div className="shift-v2-stat">
      <p className="shift-v2-stat__label">
        <Icon aria-hidden="true" />
        <span>{label}</span>
      </p>
      <p className="shift-v2-stat__value">
        <span className="shift-v2-stat__number">{value}</span>
        {unit ? <span className="shift-v2-stat__unit">{unit}</span> : null}
      </p>
      <p className="shift-v2-stat__hint">{hint}</p>
      {link ? <div className="shift-v2-stat__footer">{link}</div> : null}
    </div>
  )
}

function StatusChip({ row }: { row: OverviewStatusRow }) {
  return (
    <li className={`shift-v2-chip shift-v2-chip--${row.tone}`}>
      <span>{row.label}</span>
      <span className="shift-v2-chip__count">{row.count}</span>
    </li>
  )
}

/** Деньги за сегодня. `finance = null` — честное «нет доступа/данных», не нули. */
function MoneySheet({ finance, role }: { finance: OverviewDto['finance']; role: Role }) {
  const net = todayNetKopecks(finance)
  const canReadFinance = can(role, 'finance:read')
  const canReadReports = can(role, 'reports:read')
  const canProfit = can(role, 'reports:profit')

  const links = (
    <div className="shift-v2-sheet__links">
      {canReadFinance ? (
        <Link to="/finance" className="shift-v2-link">
          Финансовый журнал
          <ArrowRight aria-hidden="true" />
        </Link>
      ) : null}
      {canProfit ? (
        <Link to="/reports" search={{ tab: 'profit' }} className="shift-v2-link">
          Прибыль за месяц
          <ArrowRight aria-hidden="true" />
        </Link>
      ) : canReadReports ? (
        <Link to="/reports" className="shift-v2-link">
          Отчёты
          <ArrowRight aria-hidden="true" />
        </Link>
      ) : null}
    </div>
  )

  if (!finance || net === null) {
    return (
      <section className="shift-v2-sheet" aria-labelledby="shift-money-title">
        <div className="shift-v2-sheet__head">
          <h2 id="shift-money-title" className="shift-v2-sheet__title">
            Деньги сегодня
          </h2>
        </div>
        <p className="shift-v2-quiet">
          {canReadFinance
            ? 'Сервер не передал финансовые показатели за сегодня.'
            : 'Финансовые показатели недоступны вашей роли.'}
        </p>
        {links}
      </section>
    )
  }

  return (
    <section className="shift-v2-sheet" aria-labelledby="shift-money-title">
      <div className="shift-v2-sheet__head">
        <h2 id="shift-money-title" className="shift-v2-sheet__title">
          Деньги сегодня
        </h2>
        <span className="shift-v2-sheet__meta">за текущий день</span>
      </div>

      <p className="shift-v2-money__caption">Итог за сегодня</p>
      <p className="shift-v2-money__net" data-tone={net < 0 ? 'negative' : 'positive'}>
        {safeFormatRub(net)}
      </p>
      <p className="shift-v2-money__caption">{TODAY_NET_FORMULA}</p>

      <dl className="shift-v2-kv shift-v2-kv--ruled shift-v2-money__rows">
        <div className="shift-v2-kv__row">
          <dt>Поступления</dt>
          <dd>{safeFormatRub(finance.todayIncomeKopecks)}</dd>
        </div>
        <div className="shift-v2-kv__row">
          <dt>Расходы</dt>
          <dd>{safeFormatRub(finance.todayExpenseKopecks)}</dd>
        </div>
        <div className="shift-v2-kv__row">
          <dt>Возвраты</dt>
          <dd>{safeFormatRub(finance.todayRefundKopecks)}</dd>
        </div>
        <div className="shift-v2-kv__row">
          <dt>Сторно</dt>
          <dd>{formatSignedKopecks(finance.todayReversalKopecks)}</dd>
        </div>
      </dl>
      <p className="shift-v2-quiet">
        Сторно показано со знаком: отмена дохода уменьшает итог, отмена расхода или возврата увеличивает.
      </p>

      {finance.ordersWithDebt > 0 ? (
        <p className="shift-v2-money__debt">
          <span className="shift-v2-chip shift-v2-chip--warning">Долг</span>
          <span>
            Заказов с долгом: <strong>{finance.ordersWithDebt}</strong> · ждут оплаты
          </span>
        </p>
      ) : (
        <p className="shift-v2-money__clear">Заказов с долгом нет.</p>
      )}

      {links}
    </section>
  )
}

/** Поставщики: только реальные ready / blockedExternal / error из `/overview`. */
function SuppliersSheet({ suppliers, role }: { suppliers: OverviewDto['suppliers']; role: Role }) {
  const total = suppliers.ready + suppliers.blockedExternal + suppliers.error
  const lead =
    suppliers.ready > 0
      ? 'Источники отвечают и отдают предложения.'
      : total > 0
        ? 'Готовых источников нет — доступен ручной ввод.'
        : 'Источники не подключены — доступен ручной ввод.'
  const canManage = can(role, 'settings:manage')

  return (
    <section className="shift-v2-sheet" aria-labelledby="shift-suppliers-title">
      <div className="shift-v2-sheet__head">
        <h2 id="shift-suppliers-title" className="shift-v2-sheet__title">
          Поставщики
        </h2>
        <span className="shift-v2-sheet__meta shift-v2-sheet__meta--mono">
          {total > 0 ? `готовы ${suppliers.ready} из ${total}` : 'нет источников'}
        </span>
      </div>

      <p className="shift-v2-suppliers__lead">{lead}</p>

      <dl className="shift-v2-kv shift-v2-kv--ruled shift-v2-suppliers__rows">
        <div className="shift-v2-kv__row">
          <dt>Готовы</dt>
          <dd data-tone={suppliers.ready > 0 ? 'ok' : undefined}>{suppliers.ready}</dd>
        </div>
        <div className="shift-v2-kv__row">
          <dt>Без доступа</dt>
          <dd>{suppliers.blockedExternal}</dd>
        </div>
        <div className="shift-v2-kv__row">
          <dt>Ошибки</dt>
          <dd data-tone={suppliers.error > 0 ? 'warning' : undefined}>{suppliers.error}</dd>
        </div>
      </dl>

      {canManage ? (
        <div className="shift-v2-sheet__links">
          <Link to="/settings" search={{ tab: 'integrations' }} className="shift-v2-link">
            {suppliers.ready === 0 ? 'Подключить поставщика' : 'Интеграции'}
            <ArrowRight aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <p className="shift-v2-quiet shift-v2-quiet--spaced">Настройка источников доступна владельцу.</p>
      )}
    </section>
  )
}

/** Честное состояние данных: связь, время сервера, часовой пояс и повтор health. */
function DataStatusSheet({ overview }: { overview: OverviewDto }) {
  const health = useHealth()
  const updatedAt = formatTime(health.updatedAt)
  const connection =
    health.availability === 'online'
      ? { text: 'есть', tone: 'ok' as const }
      : health.availability === 'degraded'
        ? { text: 'сервер отвечает, база данных недоступна', tone: 'warning' as const }
        : health.availability === 'offline'
          ? { text: 'нет', tone: 'danger' as const }
          : { text: 'проверяем…', tone: 'neutral' as const }

  return (
    <section className="shift-v2-sheet" aria-labelledby="shift-data-title">
      <div className="shift-v2-sheet__head">
        <h2 id="shift-data-title" className="shift-v2-sheet__title">
          Состояние данных
        </h2>
        <span className="shift-v2-sheet__meta shift-v2-sheet__meta--mono">обновлено {updatedAt ?? '—'}</span>
      </div>

      <dl className="shift-v2-kv">
        <div className="shift-v2-kv__row">
          <dt>Связь с сервером</dt>
          <dd className="shift-v2-kv__value--plain">
            <span className="shift-v2-conn" data-tone={connection.tone}>
              <span className="shift-v2-conn__dot" aria-hidden="true" />
              <span>{connection.text}</span>
            </span>
          </dd>
        </div>
        <div className="shift-v2-kv__row">
          <dt>Сервер собрал обзор</dt>
          <dd>{overviewGeneratedLabel(overview.generatedAt)}</dd>
        </div>
        <div className="shift-v2-kv__row">
          <dt>Часовой пояс данных</dt>
          <dd>{overview.timezone ?? 'не передан'}</dd>
        </div>
      </dl>

      {health.availability === 'offline' ? (
        <div className="shift-v2-sheet__links">
          <button
            type="button"
            className="shift-v2-btn shift-v2-btn--secondary shift-v2-btn--sm"
            onClick={health.refetch}
            disabled={health.isFetching}
            aria-busy={health.isFetching || undefined}
          >
            <RotateCw aria-hidden="true" />
            {health.isFetching ? 'Проверяем…' : 'Проверить снова'}
          </button>
        </div>
      ) : null}
    </section>
  )
}

/** Загруженное состояние `/overview`: табло, очереди, счётчики, деньги, поставщики, данные. */
function ShiftData({
  overview,
  role,
  queueActions,
}: {
  overview: OverviewDto
  role: Role
  queueActions: Record<OverviewQueueKey, ReactNode>
}) {
  const queues = overviewQueues(overview)
  const statusRows = overviewStatusRows(overview.orders.byStatus)
  const draftCount = queues.find((queue) => queue.key === 'orders')?.count ?? 0
  const awaitingCount = queues.find((queue) => queue.key === 'receipts')?.count ?? 0
  const readyCount = queues.find((queue) => queue.key === 'issue')?.count ?? 0
  const nonEmptyQueues = queues.filter((queue) => queue.count > 0).length
  const finance = overview.finance
  const netToday = finance ? todayNetKopecks(finance) : null
  const hasStats =
    overview.orders.total > 0 ||
    overview.clients.total > 0 ||
    overview.warehouse.lotsWithStock > 0 ||
    overview.warehouse.remainingQty > 0 ||
    overview.documents.last7Days > 0
  const generated = overviewGeneratedLabel(overview.generatedAt)

  return (
    <>
      <section className="shift-v2-board" aria-label="Сводка смены">
        <div className="shift-v2-board__cell">
          <p className="shift-v2-board__label">В работе</p>
          <p className="shift-v2-board__value">{overview.orders.active}</p>
          <p className="shift-v2-board__note">
            {overview.orders.total > 0 ? `всего заказов: ${overview.orders.total}` : 'заказов пока нет'}
          </p>
        </div>
        <div
          className={`shift-v2-board__cell${awaitingCount > 0 ? ' shift-v2-board__cell--signal' : ''}`}
          data-queue="receipts"
        >
          <p className="shift-v2-board__label">Ждут приёмки</p>
          <p className="shift-v2-board__value">{awaitingCount}</p>
          <p className="shift-v2-board__note">{awaitingCount > 0 ? 'приняты не полностью' : 'очередь пуста'}</p>
        </div>
        <div
          className={`shift-v2-board__cell${readyCount > 0 ? ' shift-v2-board__cell--signal' : ''}`}
          data-queue="issue"
        >
          <p className="shift-v2-board__label">Ждут выдачи</p>
          <p className="shift-v2-board__value">{readyCount}</p>
          <p className="shift-v2-board__note">{readyCount > 0 ? 'готовы к выдаче' : 'очередь пуста'}</p>
        </div>
        <div
          className={`shift-v2-board__cell${draftCount > 0 ? ' shift-v2-board__cell--signal' : ''}`}
          data-queue="orders"
        >
          <p className="shift-v2-board__label">Черновики</p>
          <p className="shift-v2-board__value">{draftCount}</p>
          <p className="shift-v2-board__note">{draftCount > 0 ? 'ожидают подтверждения' : 'очередь пуста'}</p>
        </div>
        <div
          className={`shift-v2-board__cell${
            netToday !== null && netToday < 0 ? ' shift-v2-board__cell--danger' : ''
          } shift-v2-board__cell--money`}
        >
          <p className="shift-v2-board__label">{finance ? 'Итог сегодня' : 'Деньги сегодня'}</p>
          {finance && netToday !== null ? (
            <>
              <p className="shift-v2-board__value shift-v2-board__value--money">{safeFormatRub(netToday)}</p>
              <p className="shift-v2-board__note">{TODAY_NET_FORMULA}</p>
            </>
          ) : (
            <>
              <p className="shift-v2-board__value shift-v2-board__value--muted shift-v2-board__value--money">—</p>
              <p className="shift-v2-board__note">
                {can(role, 'finance:read') ? 'сервер не передал финансы' : 'недоступно вашей роли'}
              </p>
            </>
          )}
        </div>
      </section>

      <div className="shift-v2-layout">
        <div className="shift-v2-main">
          <section className="shift-v2-sheet" aria-labelledby="shift-queues-title">
            <div className="shift-v2-sheet__head">
              <h2 id="shift-queues-title" className="shift-v2-sheet__title">
                Очереди
              </h2>
              <span className="shift-v2-sheet__meta">
                Что ждёт действия сейчас · непустых очередей: {nonEmptyQueues} из 3
              </span>
            </div>
            <div className="shift-v2-queues">
              {queues.map((queue) => {
                const QueueIcon = QUEUE_ICONS[queue.key]
                return (
                  <article
                    key={queue.key}
                    className="shift-v2-queue"
                    data-queue={queue.key}
                    data-active={queue.count > 0 ? 'true' : 'false'}
                  >
                    <p className="shift-v2-queue__label">
                      <QueueIcon aria-hidden="true" />
                      <span>{queue.label}</span>
                    </p>
                    <p className="shift-v2-queue__value">{queue.count}</p>
                    <p className="shift-v2-queue__hint">{queue.count === 0 ? 'Очередь пуста' : queue.hint}</p>
                    <div className="shift-v2-queue__actions">{queueActions[queue.key]}</div>
                  </article>
                )
              })}
            </div>
          </section>

          <section className="shift-v2-sheet" aria-labelledby="shift-stats-title">
            <div className="shift-v2-sheet__head">
              <h2 id="shift-stats-title" className="shift-v2-sheet__title">
                Счётчики компании
              </h2>
              <span className="shift-v2-sheet__meta shift-v2-sheet__meta--mono">обзор от {generated}</span>
            </div>

            {hasStats ? (
              <div className="shift-v2-stats">
                {overview.orders.total > 0 ? (
                  <Stat
                    label="Заказы"
                    icon={ShoppingCart}
                    value={overview.orders.total}
                    hint={`в работе: ${overview.orders.active}`}
                    link={
                      can(role, 'orders:read') ? (
                        <Link to="/orders" className="shift-v2-link">
                          Все заказы
                          <ArrowRight aria-hidden="true" />
                        </Link>
                      ) : undefined
                    }
                  />
                ) : null}
                {overview.clients.total > 0 ? (
                  <Stat
                    label="Клиенты"
                    icon={Users}
                    value={overview.clients.total}
                    hint="в базе компании"
                  />
                ) : null}
                {overview.warehouse.lotsWithStock > 0 || overview.warehouse.remainingQty > 0 ? (
                  <Stat
                    label="Склад"
                    icon={Warehouse}
                    value={overview.warehouse.lotsWithStock}
                    unit="партий"
                    hint={`на остатке ${overview.warehouse.remainingQty} шт.`}
                    link={
                      can(role, 'warehouse:write') ? (
                        <Link to="/warehouse" className="shift-v2-link">
                          Открыть склад
                          <ArrowRight aria-hidden="true" />
                        </Link>
                      ) : undefined
                    }
                  />
                ) : null}
                {overview.documents.last7Days > 0 ? (
                  <Stat
                    label="Документы"
                    icon={FileText}
                    value={overview.documents.last7Days}
                    unit="док."
                    hint="выпущено за последние 7 дней"
                    link={
                      can(role, 'documents:read') ? (
                        <Link to="/documents" className="shift-v2-link">
                          Документы
                          <ArrowRight aria-hidden="true" />
                        </Link>
                      ) : undefined
                    }
                  />
                ) : null}
              </div>
            ) : (
              <Status
                kind="empty"
                compact
                title="Счётчиков компании пока нет"
                description="Заказы, клиенты, остатки и документы появятся после первых операций."
              />
            )}

            {statusRows.length > 0 ? (
              <div className="shift-v2-statuses">
                <h3 className="shift-v2-statuses__title">Заказы по статусам</h3>
                <ul className="shift-v2-statuses__list" aria-label="Заказы по статусам">
                  {statusRows.map((row) => (
                    <StatusChip key={row.status} row={row} />
                  ))}
                </ul>
              </div>
            ) : null}
          </section>

          <QuickActions role={role} />
        </div>

        <aside className="shift-v2-aside" aria-label="Деньги, поставщики и состояние данных">
          <MoneySheet finance={finance} role={role} />
          <SuppliersSheet suppliers={overview.suppliers} role={role} />
          <DataStatusSheet overview={overview} />
        </aside>
      </div>
    </>
  )
}

/** Быстрые переходы: только реальные маршруты, доступные роли по правам. */
function QuickActions({ role }: { role: Role }) {
  const entries: Array<{ to: AppPath; label: string; icon: LucideIcon }> = []

  if (can(role, 'catalog:read')) {
    entries.push({ to: '/procenka', label: 'Новый подбор', icon: Search })
  }
  if (can(role, 'orders:write')) {
    entries.push({ to: '/cart', label: 'Корзина', icon: ShoppingBasket })
  }
  if (can(role, 'orders:read')) {
    entries.push({ to: '/orders', label: 'Заказы', icon: ShoppingCart })
  }
  if (can(role, 'warehouse:write')) {
    entries.push({ to: '/warehouse', label: 'Приёмка и склад', icon: Warehouse })
  }
  if (can(role, 'reports:read')) {
    entries.push({ to: '/reports', label: 'Отчёты', icon: BarChart3 })
  }
  if (can(role, 'finance:read')) {
    entries.push({ to: '/finance', label: 'Финансы', icon: Wallet })
  }
  if (can(role, 'documents:read')) {
    entries.push({ to: '/documents', label: 'Документы', icon: FileText })
  }
  if (can(role, 'audit:read')) {
    entries.push({ to: '/audit', label: 'Аудит', icon: ShieldCheck })
  }
  if (can(role, 'staff:read')) {
    entries.push({ to: '/staff', label: 'Сотрудники', icon: Users })
  }
  entries.push({ to: '/settings', label: 'Настройки', icon: Settings })
  entries.push({ to: '/help', label: 'Помощь', icon: HelpCircle })

  return (
    <section className="shift-v2-sheet" aria-labelledby="shift-quick-title">
      <div className="shift-v2-sheet__head">
        <h2 id="shift-quick-title" className="shift-v2-sheet__title">
          Быстрые действия
        </h2>
        <span className="shift-v2-sheet__meta">Переходы по вашим правам · роль «{ROLE_LABELS[role]}»</span>
      </div>
      <div className="shift-v2-quick">
        {entries.map(({ to, label, icon: Icon }) => (
          <Link key={to} to={to} className="shift-v2-quicklink">
            <Icon aria-hidden="true" />
            <span>{label}</span>
          </Link>
        ))}
      </div>
      <p className="shift-v2-quick__note">
        Разделы и действия также открываются командной строкой: <kbd className="shift-v2-kbd">Ctrl K</kbd>.
      </p>
    </section>
  )
}

/**
 * Станция «Смена» (маршрут `/`) в визуальном языке v2 «Сигнальный лист».
 *
 * Данные — только реальные поля `GET /overview` и сессия `/auth/me`. График смен,
 * лента событий и суммы долга в API отсутствуют, поэтому они не выдумываются:
 * нули — это нули, отсутствие данных и ошибка показываются честно, а действия
 * очередей и быстрые переходы фильтруются по правам роли.
 */
export function ShiftScreen() {
  const session = useSession()
  const overviewQuery = useOverviewQuery()
  const now = useMinuteClock()
  const clock = formatShellClock(now)
  const weekday = weekdayLabel(now)

  if (session.status !== 'authenticated') {
    return <Status kind="loading" title="Загружаем смену…" />
  }

  const { user, company } = session
  const role = user.role
  const firstName = user.name.trim().split(/\s+/)[0] || user.name
  const overview = overviewQuery.data
  const isFetching = overviewQuery.isFetching
  const heroDate = weekday ? `${weekday}, ${clock.fullDate}` : clock.fullDate
  const canWarehouse = can(role, 'warehouse:write')

  // Действия очередей соответствуют роли: у бухгалтера нет склада, но есть реестр заказов.
  const queueActions: Record<OverviewQueueKey, ReactNode> = {
    orders: (
      <>
        {can(role, 'orders:read') ? (
          <Link to="/orders" search={{ status: 'draft' }} className="shift-v2-link">
            Открыть заказы
            <ArrowRight aria-hidden="true" />
          </Link>
        ) : null}
        {can(role, 'catalog:read') ? (
          <Link to="/procenka" className="shift-v2-link">
            Добавить позиции
            <ArrowRight aria-hidden="true" />
          </Link>
        ) : null}
      </>
    ),
    receipts: canWarehouse ? (
      <Link to="/warehouse" className="shift-v2-link">
        Открыть приёмку
        <ArrowRight aria-hidden="true" />
      </Link>
    ) : can(role, 'orders:read') ? (
      <Link to="/orders" search={{ status: 'received' }} className="shift-v2-link">
        Открыть заказы
        <ArrowRight aria-hidden="true" />
      </Link>
    ) : null,
    issue: (
      <>
        {can(role, 'orders:read') ? (
          <Link to="/orders" search={{ status: 'ready' }} className="shift-v2-link">
            Открыть заказы
            <ArrowRight aria-hidden="true" />
          </Link>
        ) : null}
        {canWarehouse ? (
          <Link to="/warehouse" search={{ tab: 'lots' }} className="shift-v2-link">
            Остатки
            <ArrowRight aria-hidden="true" />
          </Link>
        ) : null}
      </>
    ),
  }

  return (
    <div className="shift-v2" data-screen="shift">
      <header className="shift-v2-hero">
        <div className="shift-v2-hero__main">
          <p className="shift-v2-hero__kicker">
            <span className="shift-v2-hero__tick" aria-hidden="true" />
            <span>{company.name}</span>
            <span className="shift-v2-hero__dot" aria-hidden="true">
              ·
            </span>
            <span>{ROLE_LABELS[role]}</span>
          </p>
          <h1 className="shift-v2-hero__title">Смена</h1>
          <p className="shift-v2-hero__lede">
            Здравствуйте, {firstName}! Здесь собрано то, что ждёт действия, и счётчики компании. Только реальные
            данные CRM и переходы, доступные вашей роли.
          </p>
          <p className="shift-v2-hero__meta">
            <span className="shift-v2-hero__clock">
              <Clock3 aria-hidden="true" />
              <time dateTime={now.toISOString()}>
                сейчас {clock.period}, {heroDate} · {clock.time}
              </time>
            </span>
            <span className="shift-v2-hero__dot" aria-hidden="true">
              ·
            </span>
            <span>часовой пояс {clock.timeZone}</span>
          </p>
        </div>
        <div className="shift-v2-hero__actions">
          <button
            type="button"
            className="shift-v2-btn shift-v2-btn--secondary"
            onClick={() => void overviewQuery.refetch()}
            disabled={isFetching}
            aria-busy={isFetching || undefined}
          >
            <RotateCw aria-hidden="true" className={isFetching ? 'shift-v2-spin' : undefined} />
            {isFetching ? 'Обновляем…' : 'Обновить'}
          </button>
          {can(role, 'catalog:read') ? (
            <Link to="/procenka" className="shift-v2-btn shift-v2-btn--primary">
              <Plus aria-hidden="true" />
              Новый подбор
            </Link>
          ) : can(role, 'finance:read') ? (
            <Link to="/finance" className="shift-v2-btn shift-v2-btn--primary">
              <Wallet aria-hidden="true" />
              Финансовый журнал
            </Link>
          ) : (
            <Link to="/orders" className="shift-v2-btn shift-v2-btn--primary">
              <ShoppingCart aria-hidden="true" />
              Открыть заказы
            </Link>
          )}
        </div>
      </header>

      {overviewQuery.isPending ? (
        <>
          <Status
            kind="loading"
            title="Загружаем сводку смены…"
            description="Очереди и счётчики компании приходят из обзора CRM."
          />
          <QuickActions role={role} />
        </>
      ) : overviewQuery.error ? (
        <>
          <Status
            kind="error"
            title="Не удалось загрузить данные обзора"
            description={describeOverviewError(overviewQuery.error)}
            actions={
              <button
                type="button"
                className="shift-v2-btn shift-v2-btn--secondary shift-v2-btn--sm"
                onClick={() => void overviewQuery.refetch()}
              >
                <RotateCw aria-hidden="true" />
                Повторить
              </button>
            }
          />
          <QuickActions role={role} />
        </>
      ) : overview ? (
        <ShiftData overview={overview} role={role} queueActions={queueActions} />
      ) : (
        <>
          <Status
            kind="empty"
            title="Данных обзора нет"
            description="Сервер не вернул счётчики компании. Обновите страницу или повторите запрос."
          />
          <QuickActions role={role} />
        </>
      )}
    </div>
  )
}
