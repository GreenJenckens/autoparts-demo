import { describe, expect, it } from 'vitest'

import type { CartItemDto, OrderDetailDto, OrderItemDto, SupplierOrderDto } from './orders-api'
import {
  ORDER_ACTION_LABELS,
  availableOrderActions,
  availableSupplierOrderActions,
  buildIssueLines,
  buildReceiveLines,
  buildReturnLines,
  canSeePurchasePrices,
  cartItemPurchaseFor,
  cartPurchaseTotalsFor,
  cartTotals,
  formatOrderNumber,
  movementKindMeta,
  orderPurchaseSummary,
  orderStatusLabel,
  pluralOrders,
  pluralPositions,
  stepperSteps,
  validateIssueLines,
  validateReceiveLines,
  validateReturnLines,
  type OrderAction,
  type ReceiveLine,
  type ReturnLine,
} from './order-model'

function cartItem(overrides: Partial<CartItemDto> = {}): CartItemDto {
  const qty = overrides.qty ?? 2
  const retail = overrides.retailPriceKopecks ?? 100000
  return {
    id: 'ci-1',
    position: 1,
    supplierId: 'rossko',
    brand: 'BOSCH',
    article: '04465-33450',
    name: 'Колодки',
    qty,
    retailPriceKopecks: retail,
    lineRetailKopecks: qty * retail,
    deliveryDays: 2,
    isOriginal: false,
    quoteOfferId: null,
    origin: 'manual',
    ...overrides,
  }
}

function orderItem(overrides: Partial<OrderItemDto> = {}): OrderItemDto {
  return {
    id: 'oi-1',
    position: 1,
    supplierId: 'rossko',
    brand: 'BOSCH',
    article: '04465-33450',
    name: 'Колодки',
    qty: 2,
    issuedQty: 0,
    returnedQty: 0,
    retailPriceKopecks: 100000,
    deliveryDays: 2,
    isOriginal: false,
    quoteOfferId: null,
    origin: 'manual',
    ...overrides,
  }
}

function order(overrides: Partial<OrderDetailDto> = {}): OrderDetailDto {
  return {
    id: 'o-1',
    number: '1',
    clientId: null,
    clientName: 'Иван',
    clientPhone: '+7 000 000-00-02',
    status: 'draft',
    totalRetailKopecks: 200000,
    createdAt: '2026-11-06T00:00:00.000Z',
    updatedAt: '2026-11-06T00:00:00.000Z',
    version: 1,
    client: null,
    clientEmail: null,
    currency: 'RUB',
    comment: null,
    cancelReason: null,
    items: [orderItem()],
    supplierOrders: [],
    receipt: null,
    issues: [],
    returns: [],
    history: [],
    availableActions: [],
    ...overrides,
  }
}

function supplierOrder(overrides: Partial<SupplierOrderDto> = {}): SupplierOrderDto {
  return {
    id: 'so-1',
    supplierId: 'rossko',
    status: 'draft',
    externalOrderId: null,
    sendMethod: null,
    errorCode: null,
    errorMessage: null,
    missing: [],
    sentAt: null,
    createdAt: '2026-11-06T00:00:00.000Z',
    availableActions: [],
    ...overrides,
  }
}

describe('статусы и stepper', () => {
  it('даёт русские подписи статусов', () => {
    expect(orderStatusLabel('draft')).toBe('Черновик')
    expect(orderStatusLabel('supplier_ordered')).toBe('Заказан у поставщика')
    expect(orderStatusLabel('issued')).toBe('Выдан')
    expect(orderStatusLabel('cancelled')).toBe('Отменён')
  })

  it('stepper отмечает пройденные/текущий/будущие шаги', () => {
    const { steps, cancelled } = stepperSteps('received')
    expect(cancelled).toBe(false)
    expect(steps.map((step) => step.state)).toEqual(['done', 'done', 'done', 'current', 'upcoming', 'upcoming'])
    expect(steps[3]?.label).toBe('Принят')
  })

  it('cancelled не выдаёт ложный прогресс', () => {
    const { steps, cancelled } = stepperSteps('cancelled')
    expect(cancelled).toBe(true)
    expect(steps.every((step) => step.state === 'done')).toBe(true)
  })

  it('движения склада имеют понятные подписи и знак', () => {
    expect(movementKindMeta('receipt_in')).toMatchObject({ sign: 1, label: 'Приёмка' })
    expect(movementKindMeta('issue_out')).toMatchObject({ sign: -1, label: 'Выдача' })
    expect(movementKindMeta('supplier_return_out').sign).toBe(-1)
  })
})

describe('доступные действия заказа: статус + права роли', () => {
  const actionsFor = (role: 'owner' | 'manager' | 'accountant', context: Parameters<typeof availableOrderActions>[0]): OrderAction[] =>
    availableOrderActions(context, role)

  it('черновик: подтвердить/отменить у ролей с orders:write', () => {
    expect(actionsFor('owner', { status: 'draft' })).toEqual(['confirm', 'cancel'])
    expect(actionsFor('manager', { status: 'draft' })).toEqual(['confirm', 'cancel'])
    expect(actionsFor('accountant', { status: 'draft' })).toEqual([])
  })

  it('подтверждён: закупка у purchases:write и отмена', () => {
    expect(actionsFor('owner', { status: 'confirmed' })).toEqual(['create_supplier_order', 'cancel'])
    expect(actionsFor('manager', { status: 'confirmed' })).toEqual(['create_supplier_order', 'cancel'])
    expect(actionsFor('accountant', { status: 'confirmed' })).toEqual([])
  })

  it('заказан у поставщика/принят: приёмка только при незакрытой приёмке', () => {
    expect(actionsFor('manager', { status: 'supplier_ordered', receipt: { status: 'draft' } })).toContain('receive')
    expect(actionsFor('manager', { status: 'received', receipt: { status: 'partially_received' } })).toContain('receive')
    expect(actionsFor('manager', { status: 'received', receipt: { status: 'received' } })).not.toContain('receive')
    expect(actionsFor('manager', { status: 'supplier_ordered', receipt: null })).not.toContain('receive')
    expect(actionsFor('accountant', { status: 'supplier_ordered', receipt: { status: 'draft' } })).toEqual([])
  })

  it('готов/выдан: выдача и возврат покупателя', () => {
    expect(actionsFor('owner', { status: 'ready' })).toEqual(['issue'])
    expect(actionsFor('manager', { status: 'ready' })).toEqual(['issue'])
    expect(actionsFor('owner', { status: 'issued' })).toEqual(['return_customer'])
    expect(actionsFor('manager', { status: 'issued' })).toEqual(['return_customer'])
  })

  it('отменённый заказ не предлагает действий', () => {
    expect(actionsFor('owner', { status: 'cancelled' })).toEqual([])
  })

  it('пересекается с availableActions сервера (сервер — источник истины)', () => {
    expect(availableOrderActions({ status: 'draft' }, 'owner', ['confirm'])).toEqual(['confirm'])
    expect(availableOrderActions({ status: 'draft' }, 'owner', ['receive'])).toEqual([])
    // Пустой список сервера не блокирует локальные правила (поле может отсутствовать в старом ответе).
    expect(availableOrderActions({ status: 'draft' }, 'owner', [])).toEqual(['confirm', 'cancel'])
  })

  it('подписи действий заданы для всех кодов', () => {
    for (const action of Object.keys(ORDER_ACTION_LABELS)) {
      expect(ORDER_ACTION_LABELS[action as OrderAction].length).toBeGreaterThan(3)
    }
  })

  it('действия закупки: отправка/ручная отметка только у purchases:write', () => {
    const draft = supplierOrder()
    expect(availableSupplierOrderActions(draft, 'manager')).toEqual(['send', 'mark_sent'])
    expect(availableSupplierOrderActions(draft, 'accountant')).toEqual([])
    expect(availableSupplierOrderActions(supplierOrder({ status: 'sent' }), 'manager')).toEqual([])
    expect(availableSupplierOrderActions(supplierOrder({ status: 'blocked_external' }), 'manager')).toEqual([
      'send',
      'mark_sent',
    ])
    // Megaros's empty list is an explicit reconciliation hold (not a legacy fallback).
    expect(availableSupplierOrderActions(supplierOrder({supplierId:'megaros',status:'blocked_external',availableActions:[]}), 'manager')).toEqual([])
    // Серверные availableActions сужают набор.
    expect(availableSupplierOrderActions(supplierOrder({ availableActions: ['mark_sent'] }), 'manager')).toEqual([
      'mark_sent',
    ])
  })
})

describe('маскировка закупки (роль)', () => {
  it('владелец/менеджер видят, бухгалтер — нет', () => {
    expect(canSeePurchasePrices('owner')).toBe(true)
    expect(canSeePurchasePrices('manager')).toBe(true)
    expect(canSeePurchasePrices('accountant')).toBe(false)
  })

  it('строка корзины: без права/без данных — null, с правом и данными — цифры', () => {
    const item = cartItem({ purchasePriceKopecks: 80000, marginKopecks: 20000, linePurchaseKopecks: 160000, lineMarginKopecks: 40000 })
    expect(cartItemPurchaseFor(item, 'accountant')).toBeNull()
    expect(cartItemPurchaseFor(item, 'manager')).toEqual({
      purchasePriceKopecks: 80000,
      marginKopecks: 20000,
      linePurchaseKopecks: 160000,
      lineMarginKopecks: 40000,
    })
    expect(cartItemPurchaseFor(cartItem(), 'manager')).toBeNull()
  })

  it('итоги корзины: розница всегда, закупка/маржа — по праву и по данным', () => {
    const items = [
      cartItem({ id: 'a', qty: 2, retailPriceKopecks: 100000, purchasePriceKopecks: 80000, marginKopecks: 20000, linePurchaseKopecks: 160000, lineMarginKopecks: 40000 }),
      cartItem({ id: 'b', qty: 1, retailPriceKopecks: 50000, lineRetailKopecks: 50000, purchasePriceKopecks: 40000, marginKopecks: 10000, linePurchaseKopecks: 40000, lineMarginKopecks: 10000 }),
    ]
    const totals = cartTotals(items)
    expect(totals).toEqual({
      itemCount: 2,
      totalQty: 3,
      retailTotalKopecks: 250000,
      purchaseTotalKopecks: 200000,
      marginTotalKopecks: 50000,
    })
    expect(cartPurchaseTotalsFor({ items, totals }, 'accountant')).toBeNull()
    expect(cartPurchaseTotalsFor({ items, totals }, 'manager')).toEqual({
      purchaseTotalKopecks: 200000,
      marginTotalKopecks: 50000,
    })
  })

  it('без purchase-полей итоги не придумываются', () => {
    const totals = cartTotals([cartItem()])
    expect(totals.purchaseTotalKopecks).toBeUndefined()
    expect(totals.marginTotalKopecks).toBeUndefined()
    const summary = orderPurchaseSummary({ items: [orderItem()], totalRetailKopecks: 200000 }, 'owner')
    expect(summary).toEqual({ retailTotalKopecks: 200000 })
  })

  it('итоги заказа: розница по праву видна всегда, закупка только с данными и правом', () => {
    const richOrder = {
      items: [orderItem({ purchasePriceKopecks: 80000, marginKopecks: 20000 })],
      totalRetailKopecks: 200000,
      totalPurchaseKopecks: 160000,
    }
    expect(orderPurchaseSummary(richOrder, 'accountant')).toEqual({ retailTotalKopecks: 200000 })
    const ownerSummary = orderPurchaseSummary(richOrder, 'owner')
    expect(ownerSummary.purchaseTotalKopecks).toBe(160000)
    expect(ownerSummary.marginTotalKopecks).toBe(40000)
  })
})

describe('форма приёмки: частичная приёмка', () => {
  const receiptItems = [
    { id: 'ri-1', orderItemId: 'oi-1', qtyExpected: 5, qtyReceived: 2 },
    { id: 'ri-2', orderItemId: 'oi-2', qtyExpected: 3, qtyReceived: 0 },
  ]

  it('строки строятся с именами из позиций заказа и остатком', () => {
    const lines = buildReceiveLines(receiptItems, [orderItem(), orderItem({ id: 'oi-2', article: 'X-2' })])
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ name: 'Колодки', remaining: 3, qty: '3' })
    expect(lines[1]?.remaining).toBe(3)
  })

  it('валидная частичная приёмка проходит', () => {
    const lines = buildReceiveLines(receiptItems, [orderItem(), orderItem({ id: 'oi-2' })])
    lines[0]!.qty = '1'
    lines[1]!.qty = '0'
    const result = validateReceiveLines(lines)
    expect(result.ok).toBe(true)
    expect(result.items).toEqual([{ receiptItemId: 'ri-1', qty: 1 }])
  })

  it('больше остатка, нецелое, ноль по всем — ошибки', () => {
    const lines: ReceiveLine[] = buildReceiveLines(receiptItems, [orderItem(), orderItem({ id: 'oi-2' })])
    lines[0]!.qty = '4'
    let result = validateReceiveLines(lines)
    expect(result.ok).toBe(false)
    expect(result.issues[0]?.message).toContain('Не больше 3')

    lines[0]!.qty = '1,5'
    result = validateReceiveLines(lines)
    expect(result.ok).toBe(false)
    expect(result.issues[0]?.message).toContain('целое')

    lines[0]!.qty = '0'
    lines[1]!.qty = '0'
    result = validateReceiveLines(lines)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('хотя бы')
  })
})

describe('формы выдачи и возврата', () => {
  it('выдача: по умолчанию выдаётся невыданное, больше нельзя', () => {
    const lines = buildIssueLines([
      orderItem({ qty: 2, issuedQty: 1 }),
      orderItem({ id: 'oi-2', qty: 3, issuedQty: 3 }),
    ])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ max: 1, qtyInput: '1' })
    lines[0]!.qtyInput = '2'
    const result = validateIssueLines(lines)
    expect(result.ok).toBe(false)
    expect(result.issues[0]?.message).toContain('Не больше 1')
    lines[0]!.qtyInput = '1'
    expect(validateIssueLines(lines)).toMatchObject({ ok: true, items: [{ orderItemId: 'oi-1', qty: 1 }] })
  })

  it('возврат: максимум = выдано − возвращено, причина обязательна', () => {
    const lines = buildReturnLines([orderItem({ qty: 2, issuedQty: 2, returnedQty: 1 })])
    expect(lines[0]).toMatchObject({ max: 1, qtyInput: '0' })
    lines[0]!.qtyInput = '1'
    expect(validateReturnLines(lines, '')).toMatchObject({ ok: false })
    expect(validateReturnLines(lines, 'Брак').ok).toBe(true)
    lines[0]!.qtyInput = '2'
    expect(validateReturnLines(lines, 'Брак').ok).toBe(false)
  })
})

describe('подписи', () => {
  it('номер заказа и склонения', () => {
    expect(formatOrderNumber('102')).toBe('№ 102')
    expect(pluralPositions(1)).toBe('1 позиция')
    expect(pluralPositions(3)).toBe('3 позиции')
    expect(pluralPositions(5)).toBe('5 позиций')
    expect(pluralOrders(1)).toBe('1 заказ')
    expect(pluralOrders(2)).toBe('2 заказа')
    expect(pluralOrders(11)).toBe('11 заказов')
  })

  it('stepper для draft: первый шаг текущий', () => {
    const { steps } = stepperSteps('draft')
    expect(steps[0]?.state).toBe('current')
    expect(steps.slice(1).every((step) => step.state === 'upcoming')).toBe(true)
  })

  it('работает с заказом-фикстурой (order helper не падает)', () => {
    expect(order().items).toHaveLength(1)
  })
})
