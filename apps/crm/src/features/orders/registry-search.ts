/** URL-состояние реестра заказов и склада (фильтры можно сохранить ссылкой). */

import { ORDER_STATUSES, type OrderStatus } from '../../lib/orders-api'

export interface OrderRegistrySearch {
  status?: OrderStatus
  search?: string
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function asOrderStatus(value: unknown): OrderStatus | undefined {
  return typeof value === 'string' && (ORDER_STATUSES as readonly string[]).includes(value)
    ? (value as OrderStatus)
    : undefined
}

/** Разбор search-параметров /orders; мусор отбрасывается. */
export function parseOrderRegistrySearch(raw: Record<string, unknown>): OrderRegistrySearch {
  const status = asOrderStatus(raw['status'])
  const search = asTrimmedString(raw['search'])
  return {
    ...(status ? { status } : {}),
    ...(search ? { search } : {}),
  }
}

export const WAREHOUSE_TABS = ['receipts', 'lots', 'movements'] as const
export type WarehouseTab = (typeof WAREHOUSE_TABS)[number]

export interface WarehouseSearch {
  tab?: WarehouseTab
}

/** Вкладка склада: по умолчанию «Приёмка». */
export function parseWarehouseSearch(raw: Record<string, unknown>): WarehouseSearch {
  const tab = raw['tab']
  return typeof tab === 'string' && (WAREHOUSE_TABS as readonly string[]).includes(tab)
    ? { tab: tab as WarehouseTab }
    : {}
}
