import { Clock3 } from 'lucide-react'
import type { ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { pluralOrders } from '../../lib/order-model'

export interface OrdersV2HeroProps {
  /** Сколько заказов реально пришло в загруженной выборке. */
  loadedCount: number
  /** Вернулась полная страница — сервер может отдать следующую порцию. */
  canLoadMore: boolean
  isPending: boolean
  isError: boolean
  /** Ссылки-действия из маршрута («Подобрать запчасть», «Корзина») с учётом прав. */
  actions?: ReactNode
}

/**
 * Hero реестра v2: крупный заголовок, честный счётчик загруженного, живое
 * местное время и действия, разрешённые роли. Никаких выдуманных KPI.
 */
export function OrdersV2Hero({ loadedCount, canLoadMore, isPending, isError, actions }: OrdersV2HeroProps) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)

  const countState = isPending ? 'pending' : isError ? 'error' : 'ready'
  const countLabel = isPending
    ? 'загружаем реестр…'
    : isError
      ? 'реестр недоступен'
      : `загружено ${pluralOrders(loadedCount)}${canLoadMore ? ' · есть ещё' : ''}`

  return (
    <header className="ov-hero">
      <div className="ov-hero__main">
        <div className="ov-hero__title-row">
          <h1 className="ov-hero__title">Заказы</h1>
          <span className="ov-hero__chip" data-state={countState}>
            {countLabel}
          </span>
        </div>
        <p className="ov-hero__lead">
          Реестр цикла заказа: клиент, этап, сумма и дата создания — в одной строке. Суммы розничные.
        </p>
        <p className="ov-hero__meta">
          <Clock3 aria-hidden="true" className="ov-ico" />
          <time className="ov-mono" dateTime={now.toISOString()}>
            {clock.time}, {clock.fullDate}
          </time>
          <span aria-hidden="true" className="ov-hero__dot">
            ·
          </span>
          <span>местное время, {clock.timeZone}</span>
        </p>
      </div>
      {actions ? <div className="ov-hero__actions">{actions}</div> : null}
    </header>
  )
}
