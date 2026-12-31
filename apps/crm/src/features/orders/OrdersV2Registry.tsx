import { Link } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'

import { formatShortDateTime } from '../../lib/format'
import { safeFormatRub } from '../../lib/money'
import { ORDER_STATUS_META, formatOrderNumber } from '../../lib/order-model'
import type { OrderStatus, OrderSummaryDto } from '../../lib/orders-api'
import { ordersV2StatusTone } from './OrdersV2Model'

/** Статус-чип v2: подпись из ORDER_STATUS_META, тон — из её же tone. */
export function OrdersV2StatusChip({ status }: { status: OrderStatus }) {
  return (
    <span className={`ov-chip ov-chip--${ordersV2StatusTone(status)}`}>{ORDER_STATUS_META[status].label}</span>
  )
}

function clientLabel(order: OrderSummaryDto): string {
  return order.clientName.trim() || 'Клиент не указан'
}

function createdLabel(order: OrderSummaryDto): string {
  return formatShortDateTime(order.createdAt) ?? '—'
}

/** Закупка показывается, только если API реально её вернул (роль с price_purchase). */
function purchaseLabel(order: OrderSummaryDto): string | null {
  return order.totalPurchaseKopecks === undefined
    ? null
    : `закупка ${safeFormatRub(order.totalPurchaseKopecks)}`
}

function orderNumberLabel(order: OrderSummaryDto): string {
  return formatOrderNumber(order.number)
}

/** Плотная таблица реестра для широкого экрана (≥ 1200 px). */
export function OrdersV2Table({ orders }: { orders: readonly OrderSummaryDto[] }) {
  return (
    <div className="ov-table-wrap">
      <table className="ov-table">
        <caption className="ov-sr-only">
          Реестр заказов: номер, клиент и телефон, этап, розничная сумма, дата создания и переход к заказу
        </caption>
        <colgroup>
          <col className="ov-col-number" />
          <col className="ov-col-client" />
          <col className="ov-col-status" />
          <col className="ov-col-amount" />
          <col className="ov-col-created" />
          <col className="ov-col-action" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Заказ</th>
            <th scope="col">Клиент</th>
            <th scope="col">Этап</th>
            <th scope="col" className="ov-num">
              Сумма
            </th>
            <th scope="col">Создан</th>
            <th scope="col" className="ov-table__action-head">
              <span className="ov-sr-only">Открыть</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => {
            const purchase = purchaseLabel(order)
            const number = orderNumberLabel(order)
            return (
              <tr key={order.id} className="ov-row" data-status={order.status}>
                <td className="ov-row__number-cell">
                  <Link
                    to="/orders/$orderId"
                    params={{ orderId: order.id }}
                    className="ov-row__number"
                    title={`Открыть заказ ${number}`}
                  >
                    {number}
                  </Link>
                </td>
                <td>
                  <span className="ov-row__client" title={order.clientName || undefined}>
                    {clientLabel(order)}
                  </span>
                  {order.clientPhone ? <span className="ov-row__sub ov-row__phone">{order.clientPhone}</span> : null}
                </td>
                <td>
                  <OrdersV2StatusChip status={order.status} />
                </td>
                <td className="ov-num">
                  <span className="ov-row__amount">{safeFormatRub(order.totalRetailKopecks)}</span>
                  {purchase ? <span className="ov-row__sub">{purchase}</span> : null}
                </td>
                <td>
                  <span className="ov-row__date">{createdLabel(order)}</span>
                </td>
                <td className="ov-table__action-cell">
                  <Link
                    to="/orders/$orderId"
                    params={{ orderId: order.id }}
                    className="ov-row__open"
                    aria-label={`Открыть заказ ${number}`}
                  >
                    <ArrowRight aria-hidden="true" className="ov-ico" />
                  </Link>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** Карточки того же реестра для узких экранов (< 1200 px): без горизонтального скролла. */
export function OrdersV2Cards({ orders }: { orders: readonly OrderSummaryDto[] }) {
  return (
    <ul className="ov-cards" aria-label="Реестр заказов">
      {orders.map((order) => {
        const purchase = purchaseLabel(order)
        const number = orderNumberLabel(order)
        return (
          <li key={order.id}>
            <article className="ov-card" data-status={order.status}>
              <div className="ov-card__head">
                <div className="ov-card__ident">
                  <Link
                    to="/orders/$orderId"
                    params={{ orderId: order.id }}
                    className="ov-card__number"
                    title={`Открыть заказ ${number}`}
                  >
                    {number}
                  </Link>
                  <p className="ov-card__client" title={order.clientName || undefined}>
                    {clientLabel(order)}
                  </p>
                  {order.clientPhone ? <p className="ov-card__phone ov-mono">{order.clientPhone}</p> : null}
                </div>
                <div className="ov-card__sum">
                  <span className="ov-card__sum-label">розница</span>
                  <span className="ov-card__sum-value">{safeFormatRub(order.totalRetailKopecks)}</span>
                  {purchase ? <span className="ov-card__sum-sub">{purchase}</span> : null}
                </div>
              </div>
              <div className="ov-card__meta">
                <OrdersV2StatusChip status={order.status} />
                <span className="ov-card__date">
                  <span className="ov-card__date-key">Создан</span>{' '}
                  <span className="ov-mono">{createdLabel(order)}</span>
                </span>
              </div>
              <div className="ov-card__actions">
                <Link
                  to="/orders/$orderId"
                  params={{ orderId: order.id }}
                  className="ov-btn ov-btn--secondary ov-btn--sm ov-card__open"
                  aria-label={`Открыть заказ ${number}`}
                >
                  Открыть заказ
                  <ArrowRight aria-hidden="true" />
                </Link>
              </div>
            </article>
          </li>
        )
      })}
    </ul>
  )
}

export function OrdersV2Registry({ orders, cards }: { orders: readonly OrderSummaryDto[]; cards: boolean }) {
  return cards ? <OrdersV2Cards orders={orders} /> : <OrdersV2Table orders={orders} />
}

/** Скелет загрузки: те же строки, без выдуманных данных. */
export function OrdersV2Skeleton({ cards = false }: { cards?: boolean }) {
  return (
    <div className={cards ? 'ov-skeleton ov-skeleton--cards' : 'ov-skeleton'} role="status" aria-live="polite">
      <span className="ov-sr-only">Загружаем заказы…</span>
      <div className="ov-skeleton__rows" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((row) => (
          <div key={row} className="ov-skeleton__row">
            <span className="ov-skeleton__bar ov-skeleton__bar--number" />
            <span className="ov-skeleton__bar ov-skeleton__bar--client" />
            <span className="ov-skeleton__bar ov-skeleton__bar--chip" />
            <span className="ov-skeleton__bar ov-skeleton__bar--amount" />
          </div>
        ))}
      </div>
    </div>
  )
}
