/**
 * Презентационная модель реестра заказов v2.
 *
 * Работает только с реальными полями OrderSummaryDto: номер, клиент и телефон,
 * статус, розничная сумма, опциональная закупка, дата создания. Никаких
 * «оплат», «долгов» и «остатков» здесь нет — таких полей API не отдаёт.
 */

import { sumKopecks } from '../../lib/money'
import { ORDER_STATUS_META } from '../../lib/order-model'
import type { OrderStatus, OrderSummaryDto } from '../../lib/orders-api'

export const ORDERS_V2_SORTS = ['new', 'old', 'amount-desc', 'amount-asc'] as const
export type OrdersV2Sort = (typeof ORDERS_V2_SORTS)[number]

export const ORDERS_V2_DEFAULT_SORT: OrdersV2Sort = 'new'

export const ORDERS_V2_SORT_LABELS: Record<OrdersV2Sort, string> = {
  new: 'Сначала новые',
  old: 'Сначала старые',
  'amount-desc': 'Сумма: больше → меньше',
  'amount-asc': 'Сумма: меньше → больше',
}

export function isOrdersV2Sort(value: string): value is OrdersV2Sort {
  return (ORDERS_V2_SORTS as readonly string[]).includes(value)
}

export type OrdersV2StatusTone = 'neutral' | 'accent' | 'info' | 'warning' | 'success' | 'danger'

/** Тон чипа статуса берём из ORDER_STATUS_META, чтобы подписи и цвета не расходились. */
export function ordersV2StatusTone(status: OrderStatus): OrdersV2StatusTone {
  const tone = ORDER_STATUS_META[status]?.tone
  switch (tone) {
    case 'accent':
    case 'info':
    case 'warning':
    case 'success':
    case 'danger':
      return tone
    default:
      return 'neutral'
  }
}

function createdTime(order: OrderSummaryDto): number | null {
  const time = Date.parse(order.createdAt)
  return Number.isNaN(time) ? null : time
}

/**
 * Сортирует уже загруженную страницу заказов (клиентская презентация).
 * При равных значениях сохраняется порядок исходного массива; заказы без
 * корректной даты уходят в конец при сортировке по дате.
 */
export function sortOrdersV2(orders: readonly OrderSummaryDto[], sort: OrdersV2Sort): OrderSummaryDto[] {
  const list = [...orders]
  if (sort === 'new' || sort === 'old') {
    const direction = sort === 'new' ? -1 : 1
    list.sort((left, right) => {
      const leftTime = createdTime(left)
      const rightTime = createdTime(right)
      if (leftTime === null && rightTime === null) return 0
      if (leftTime === null) return 1
      if (rightTime === null) return -1
      return (leftTime - rightTime) * direction
    })
    return list
  }
  const direction = sort === 'amount-desc' ? -1 : 1
  list.sort((left, right) => (left.totalRetailKopecks - right.totalRetailKopecks) * direction)
  return list
}

export interface OrdersV2Summary {
  loaded: number
  draft: number
  inProgress: number
  issued: number
  cancelled: number
  /** Розничная сумма загруженных заказов без отменённых; null — переполнение. */
  retailTotalKopecks: number | null
}

const IN_PROGRESS_STATUSES: readonly OrderStatus[] = ['confirmed', 'supplier_ordered', 'received', 'ready']

/**
 * Честные счётчики только по загруженной выборке — не итоги по всей базе.
 * «В работе» = подтверждён, заказан у поставщика, принят или готов к выдаче.
 */
export function summarizeOrdersV2(orders: readonly OrderSummaryDto[]): OrdersV2Summary {
  const counts: Record<OrderStatus, number> = {
    draft: 0,
    confirmed: 0,
    supplier_ordered: 0,
    received: 0,
    ready: 0,
    issued: 0,
    cancelled: 0,
  }
  for (const order of orders) {
    if (counts[order.status] !== undefined) {
      counts[order.status] += 1
    }
  }
  const inProgress = IN_PROGRESS_STATUSES.reduce((total, status) => total + counts[status], 0)
  const sum = sumKopecks(
    orders.filter((order) => order.status !== 'cancelled').map((order) => order.totalRetailKopecks),
  )
  return {
    loaded: orders.length,
    draft: counts.draft,
    inProgress,
    issued: counts.issued,
    cancelled: counts.cancelled,
    retailTotalKopecks: Number.isSafeInteger(sum) ? sum : null,
  }
}
