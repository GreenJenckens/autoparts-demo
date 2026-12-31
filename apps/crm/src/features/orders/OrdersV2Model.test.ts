import { describe, expect, it } from 'vitest'

import type { OrderSummaryDto } from '../../lib/orders-api'
import {
  ORDERS_V2_SORTS,
  isOrdersV2Sort,
  ordersV2StatusTone,
  sortOrdersV2,
  summarizeOrdersV2,
} from './OrdersV2Model'

function order(
  id: string,
  overrides: Partial<OrderSummaryDto> & Pick<OrderSummaryDto, 'status'>,
): OrderSummaryDto {
  return {
    id,
    number: id.replace(/\D/g, '') || '1',
    clientId: `client-${id}`,
    clientName: `Клиент ${id}`,
    clientPhone: '+7 000 000-00-02',
    totalRetailKopecks: 100000,
    createdAt: '2026-12-15T12:00:00+06:00',
    updatedAt: '2026-12-15T12:00:00+06:00',
    version: 1,
    ...overrides,
  }
}

const A = order('a', {
  status: 'confirmed',
  totalRetailKopecks: 500000,
  createdAt: '2026-12-15T12:00:00+06:00',
})
const B = order('b', {
  status: 'ready',
  totalRetailKopecks: 700000,
  createdAt: '2026-12-16T12:00:00+06:00',
})
const C = order('c', {
  status: 'draft',
  totalRetailKopecks: 900000,
  createdAt: '2026-12-14T12:00:00+06:00',
})

describe('OrdersV2Model: сортировка загруженной выборки', () => {
  it('по умолчанию (new) — сначала новые, old — наоборот', () => {
    expect(sortOrdersV2([C, A, B], 'new').map((item) => item.id)).toEqual(['b', 'a', 'c'])
    expect(sortOrdersV2([C, A, B], 'old').map((item) => item.id)).toEqual(['c', 'a', 'b'])
  })

  it('по сумме — убывание и возрастание, исходный массив не мутируется', () => {
    const source = [A, B, C]
    expect(sortOrdersV2(source, 'amount-desc').map((item) => item.id)).toEqual(['c', 'b', 'a'])
    expect(sortOrdersV2(source, 'amount-asc').map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(source.map((item) => item.id)).toEqual(['a', 'b', 'c'])
  })

  it('равные значения сохраняют порядок API, заказы без даты уходят в конец', () => {
    const first = order('first', { status: 'confirmed', totalRetailKopecks: 200000 })
    const second = order('second', { status: 'draft', totalRetailKopecks: 200000 })
    expect(sortOrdersV2([first, second], 'amount-desc').map((item) => item.id)).toEqual(['first', 'second'])

    const broken = order('broken', { status: 'confirmed', createdAt: 'not-a-date' })
    expect(sortOrdersV2([broken, A, B], 'new').map((item) => item.id)).toEqual(['b', 'a', 'broken'])
    expect(sortOrdersV2([broken, A, B], 'old').map((item) => item.id)).toEqual(['a', 'b', 'broken'])
  })

  it('распознаёт только известные режимы сортировки', () => {
    for (const value of ORDERS_V2_SORTS) {
      expect(isOrdersV2Sort(value)).toBe(true)
    }
    expect(isOrdersV2Sort('due-date')).toBe(false)
    expect(isOrdersV2Sort('')).toBe(false)
  })
})

describe('OrdersV2Model: счётчики по загруженной выборке', () => {
  it('«В работе» — подтверждён/закупка/приёмка/готов; выдано, черновики и отменённые — отдельно', () => {
    const list = [
      order('d1', { status: 'draft' }),
      order('c1', { status: 'confirmed' }),
      order('s1', { status: 'supplier_ordered' }),
      order('r1', { status: 'received' }),
      order('g1', { status: 'ready' }),
      order('g2', { status: 'ready' }),
      order('i1', { status: 'issued' }),
      order('x1', { status: 'cancelled' }),
      order('x2', { status: 'cancelled' }),
    ]
    const summary = summarizeOrdersV2(list)
    expect(summary).toMatchObject({ loaded: 9, draft: 1, inProgress: 5, issued: 1, cancelled: 2 })
  })

  it('розничная сумма считается только по загруженным и без отменённых; закупка не выдумывается', () => {
    const list = [
      order('a', { status: 'confirmed', totalRetailKopecks: 123400 }),
      order('b', { status: 'issued', totalRetailKopecks: 500000, totalPurchaseKopecks: 300000 }),
      order('c', { status: 'cancelled', totalRetailKopecks: 999900 }),
    ]
    const summary = summarizeOrdersV2(list)
    expect(summary.loaded).toBe(3)
    expect(summary.retailTotalKopecks).toBe(623400)
    expect(summarizeOrdersV2([])).toEqual({
      loaded: 0,
      draft: 0,
      inProgress: 0,
      issued: 0,
      cancelled: 0,
      retailTotalKopecks: 0,
    })
  })

  it('переполнение безопасной суммы не превращается в мусорный итог', () => {
    const huge = [order('a', { status: 'confirmed', totalRetailKopecks: Number.MAX_SAFE_INTEGER }), order('b', { status: 'ready', totalRetailKopecks: Number.MAX_SAFE_INTEGER })]
    expect(summarizeOrdersV2(huge).retailTotalKopecks).toBeNull()
  })

  it('тон чипа статуса соответствует ORDER_STATUS_META', () => {
    expect(ordersV2StatusTone('draft')).toBe('neutral')
    expect(ordersV2StatusTone('confirmed')).toBe('accent')
    expect(ordersV2StatusTone('supplier_ordered')).toBe('info')
    expect(ordersV2StatusTone('received')).toBe('warning')
    expect(ordersV2StatusTone('ready')).toBe('success')
    expect(ordersV2StatusTone('issued')).toBe('success')
    expect(ordersV2StatusTone('cancelled')).toBe('danger')
  })
})
