import { describe, expect, it } from 'vitest'

import type { PaymentDto } from '../../lib/finance-api'
import type { BalanceState } from '../../lib/finance-model'
import type { OrderDetailDto, OrderItemDto } from '../../lib/orders-api'
import {
  buildBalanceBar,
  buildBoardFigures,
  chipToneClass,
  editReason,
  formatSignedRub,
  heroReasons,
  orderActionTone,
  orderQuantities,
  receivedQtyForItem,
} from './OrderCardV2Model'

function item(overrides: Partial<OrderItemDto> = {}): OrderItemDto {
  return {
    id: 'oi-1',
    position: 1,
    supplierId: 'rossko',
    brand: 'KYB',
    article: 'KYB-PA-339012',
    name: 'Амортизатор задний газомасляный',
    qty: 1,
    issuedQty: 0,
    returnedQty: 0,
    retailPriceKopecks: 699000,
    purchasePriceKopecks: 459000,
    marginKopecks: 240000,
    deliveryDays: 2,
    isOriginal: true,
    quoteOfferId: 'qo-1',
    origin: 'supplier',
    ...overrides,
  }
}

function payment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 'pay-1',
    orderId: 'ord-1',
    method: 'cash',
    amountKopecks: 300000,
    status: 'succeeded',
    comment: null,
    paidAt: '2026-12-14T17:00:00+06:00',
    createdAt: '2026-12-14T17:00:00+06:00',
    requestId: 'req-1',
    terminalCommand: null,
    fiscalReceipt: null,
    ...overrides,
  }
}

function balance(overrides: Partial<BalanceState> = {}): BalanceState {
  return {
    totalKopecks: 1077000,
    paidKopecks: 300000,
    refundedKopecks: 0,
    balanceKopecks: 777000,
    paymentStatus: 'partial',
    ...overrides,
  }
}

function order(overrides: Partial<OrderDetailDto> = {}): OrderDetailDto {
  return {
    id: 'ord-1',
    number: 'QA-1040',
    clientId: 'cl-1',
    clientName: 'Михаил Рыбкин',
    clientPhone: '+7 000 000-00-11',
    status: 'ready',
    totalRetailKopecks: 1077000,
    totalPurchaseKopecks: 697000,
    createdAt: '2026-12-14T16:10:00+06:00',
    updatedAt: '2026-12-14T18:00:00+06:00',
    version: 4,
    client: null,
    clientEmail: null,
    currency: 'RUB',
    comment: null,
    cancelReason: null,
    items: [],
    supplierOrders: [],
    receipt: null,
    issues: [],
    returns: [],
    history: [],
    availableActions: [],
    ...overrides,
  }
}

describe('OrderCardV2Model: количества и приёмка', () => {
  it('без приёмки принятые количества не выдумываются', () => {
    const source = order({
      items: [item({ id: 'a', qty: 2, issuedQty: 1, returnedQty: 0 }), item({ id: 'b', qty: 3, issuedQty: 0, returnedQty: 1 })],
    })
    expect(orderQuantities(source)).toEqual({
      positions: 2,
      totalQty: 5,
      issuedQty: 1,
      returnedQty: 1,
      receivedQty: null,
      expectedQty: null,
    })
    expect(receivedQtyForItem(source, { id: 'a' })).toBeNull()
  })

  it('принятые количества берутся из строк приёмки по orderItemId', () => {
    const source = order({
      items: [item({ id: 'a', qty: 2, issuedQty: 2 }), item({ id: 'b', qty: 1, issuedQty: 0 })],
      receipt: {
        id: 'rc-1',
        status: 'partially_received',
        version: 2,
        items: [
          { id: 'ri-1', orderItemId: 'a', qtyExpected: 2, qtyReceived: 2 },
          { id: 'ri-2', orderItemId: 'b', qtyExpected: 1, qtyReceived: 0 },
        ],
      },
    })
    expect(orderQuantities(source)).toMatchObject({ receivedQty: 2, expectedQty: 3, totalQty: 3, issuedQty: 2 })
    expect(receivedQtyForItem(source, { id: 'a' })).toBe(2)
    expect(receivedQtyForItem(source, { id: 'b' })).toBe(0)
    // Строки приёмки для позиции нет — честно null, а не 0.
    expect(receivedQtyForItem(source, { id: 'c' })).toBeNull()
  })
})

describe('OrderCardV2Model: полоса баланса', () => {
  it('неоплаченный заказ: весь остаток, оплаченного сегмента нет', () => {
    const bar = buildBalanceBar(
      balance({ paidKopecks: 0, balanceKopecks: 1077000, paymentStatus: 'unpaid' }),
      [],
    )
    expect(bar.segments).toEqual([{ kind: 'due', kopecks: 1077000, percent: 100 }])
    expect(bar.dueKopecks).toBe(1077000)
    expect(bar.overKopecks).toBe(0)
    expect(bar.unconfirmedKopecks).toBe(0)
    expect(bar.ariaLabel).toContain('Оплачено 0,00 ₽ из 10 770,00 ₽')
  })

  it('частичная оплата + unknown/pending не входят в оплату, а идут отдельной строкой', () => {
    const payments = [
      payment({ id: 'p1', status: 'succeeded', amountKopecks: 300000 }),
      payment({ id: 'p2', status: 'unknown', amountKopecks: 477000 }),
      payment({ id: 'p3', status: 'pending', amountKopecks: 100000 }),
      payment({ id: 'p4', status: 'failed', amountKopecks: 50000 }),
      payment({ id: 'p5', status: 'cancelled', amountKopecks: 70000 }),
    ]
    const bar = buildBalanceBar(balance(), payments)
    expect(bar.netPaidKopecks).toBe(300000)
    expect(bar.dueKopecks).toBe(777000)
    expect(bar.unconfirmedKopecks).toBe(577000)
    expect(bar.unconfirmedCount).toBe(2)
    expect(bar.segments.map((segment) => segment.kind)).toEqual(['paid', 'due'])
    expect(bar.segments[0]).toMatchObject({ kopecks: 300000 })
    expect((bar.segments[0]?.percent ?? 0) + (bar.segments[1]?.percent ?? 0)).toBeCloseTo(100, 6)
    expect(bar.ariaLabel).toContain('не входят в оплату')
    expect(bar.ariaLabel).toContain('5 770,00 ₽')
  })

  it('возврат уменьшает подтверждённую оплату; переплата не растягивает полосу', () => {
    const bar = buildBalanceBar(
      balance({
        totalKopecks: 100000,
        paidKopecks: 130000,
        refundedKopecks: 20000,
        balanceKopecks: -10000,
        paymentStatus: 'overpaid',
      }),
      [],
    )
    expect(bar.netPaidKopecks).toBe(110000)
    expect(bar.dueKopecks).toBe(0)
    expect(bar.overKopecks).toBe(10000)
    expect(bar.segments).toHaveLength(1)
    expect(bar.segments[0]).toMatchObject({ kind: 'paid', kopecks: 100000 })
    expect(bar.segments[0]?.percent).toBe(100)
    expect(bar.ariaLabel).toContain('переплата 100,00 ₽')
    expect(bar.ariaLabel).toContain('возвращено 200,00 ₽')
  })

  it('нулевая сумма заказа не делит на ноль', () => {
    const bar = buildBalanceBar(
      balance({ totalKopecks: 0, paidKopecks: 0, refundedKopecks: 0, balanceKopecks: 0, paymentStatus: 'unpaid' }),
      [],
    )
    expect(bar.segments).toEqual([])
    expect(bar.dueKopecks).toBe(0)
    expect(Number.isFinite(bar.segments.length)).toBe(true)
  })
})

describe('OrderCardV2Model: честные причины недоступности действий', () => {
  const base = {
    status: 'ready' as const,
    canWarehouseWrite: true,
    serverRestricts: true,
    serverAllowsIssue: true,
    issueAvailable: true,
    issueShown: false,
    moneyKnown: true,
    gateKind: 'blocked' as const,
    balanceKopecks: 777000,
    busy: false,
  }

  it('выдача скрыта при долге — показывает остаток и правило владельца', () => {
    const reasons = heroReasons(base)
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain('заказ не оплачен')
    expect(reasons[0]).toContain('7 770,00 ₽')
    expect(reasons[0]).toContain('только владельцу')
  })

  it('владелец с долгом: обычная выдача недоступна, доступна явная выдача с долгом', () => {
    const reasons = heroReasons({ ...base, gateKind: 'debt_override' })
    expect(reasons[0]).toContain('обычная выдача недоступна')
    expect(reasons[0]).toContain('выдать с долгом')
  })

  it('пока оплаты грузятся, причина не утверждает долг', () => {
    const reasons = heroReasons({ ...base, moneyKnown: false })
    expect(reasons[0]).toContain('оплаты ещё не загружены')
    expect(reasons[0]).not.toContain('не оплачен')
  })

  it('причина по правам и ответу сервера, а не по оплате', () => {
    expect(heroReasons({ ...base, canWarehouseWrite: false, issueAvailable: false })[0]).toContain('warehouse:write')
    expect(
      heroReasons({ ...base, serverAllowsIssue: false, issueAvailable: false })[0],
    ).toContain('сервер сейчас не разрешает')
  })

  it('когда выдача показана, денежной причины нет; busy добавляет общую причину', () => {
    expect(heroReasons({ ...base, issueShown: true, gateKind: 'allowed', balanceKopecks: 0 })).toEqual([])
    expect(heroReasons({ ...base, issueShown: true, busy: true })).toEqual([
      'Идёт операция — действия временно заблокированы до ответа сервера.',
    ])
  })

  it('не готовый к выдаче заказ не получает причин про выдачу', () => {
    expect(heroReasons({ ...base, status: 'issued', issueAvailable: false, issueShown: false })).toEqual([])
  })
})

describe('OrderCardV2Model: причина доступности правки позиций', () => {
  const base = {
    canWrite: true,
    status: 'draft' as const,
    moneyKnown: true,
    paidKopecks: 0,
    refundedKopecks: 0,
    editable: true,
    priceOnly: false,
  }

  it('полная правка, только розница и недоступность объясняются по-разному', () => {
    expect(editReason(base)).toContain('можно менять до оплаты и приёмки')
    expect(editReason({ ...base, editable: false, status: 'received', priceOnly: true })).toContain('только розницу')
    expect(editReason({ ...base, editable: false, priceOnly: false, canWrite: false })).toContain('только просмотр')
    expect(editReason({ ...base, editable: false, priceOnly: false, status: 'issued' })).toContain('выдан')
    expect(editReason({ ...base, editable: false, priceOnly: false, status: 'cancelled' })).toContain('отменён')
    expect(editReason({ ...base, editable: false, priceOnly: false, moneyKnown: false })).toContain('ещё не сверены')
    expect(editReason({ ...base, editable: false, priceOnly: false, paidKopecks: 100000 })).toContain(
      'подтверждённая оплата',
    )
    expect(editReason({ ...base, editable: false, priceOnly: false, refundedKopecks: 500 })).toContain(
      'подтверждённая оплата или возврат',
    )
  })
})

describe('OrderCardV2Model: табло и подписи', () => {
  const baseOrder = order({ totalRetailKopecks: 1077000, items: [item({ qty: 2 })] })
  const purchase = { retailTotalKopecks: 1077000, purchaseTotalKopecks: 697000, marginTotalKopecks: 380000 }

  it('оплаты загружены: реальные paid/refunded/balance и счётчик неподтверждённых', () => {
    const payments = [
      payment({ id: 'p1', status: 'succeeded', amountKopecks: 300000 }),
      payment({ id: 'p2', status: 'unknown', amountKopecks: 477000 }),
    ]
    const figures = buildBoardFigures(baseOrder, purchase, {
      state: 'known',
      balance: balance({ paidKopecks: 300000, refundedKopecks: 50000, balanceKopecks: 827000 }),
      payments,
    })
    expect(figures).toMatchObject({
      retailKopecks: 1077000,
      purchaseKopecks: 697000,
      marginKopecks: 380000,
      positions: 1,
      totalQty: 2,
      moneyState: 'known',
      paidKopecks: 300000,
      refundedKopecks: 50000,
      balanceKopecks: 827000,
      dueKopecks: 827000,
      overKopecks: 0,
      unconfirmedCount: 1,
    })
  })

  it('оплаты грузятся или упали: денежные поля не заполняются нулями', () => {
    for (const state of ['pending', 'error'] as const) {
      const figures = buildBoardFigures(baseOrder, purchase, { state, balance: balance(), payments: [] })
      expect(figures.moneyState).toBe(state)
      expect(figures.paidKopecks).toBeUndefined()
      expect(figures.refundedKopecks).toBeUndefined()
      expect(figures.balanceKopecks).toBeUndefined()
      expect(figures.dueKopecks).toBeUndefined()
      expect(figures.unconfirmedCount).toBeUndefined()
      // Закупка/маржа не зависят от загрузки оплат.
      expect(figures.purchaseKopecks).toBe(697000)
    }
  })

  it('без прав на закупку и без полей API табло их не рисует', () => {
    const figures = buildBoardFigures(baseOrder, { retailTotalKopecks: 1077000 }, {
      state: 'known',
      balance: balance({ paidKopecks: 1077000, balanceKopecks: 0, paymentStatus: 'paid' }),
      payments: [],
    })
    expect(figures.purchaseKopecks).toBeUndefined()
    expect(figures.marginKopecks).toBeUndefined()
    expect(figures.dueKopecks).toBe(0)
    expect(figures.overKopecks).toBe(0)
  })

  it('подписи и тона действий', () => {
    expect(formatSignedRub(0)).toBe('0,00 ₽')
    expect(formatSignedRub(-150000)).toContain('−')
    expect(formatSignedRub(-150000)).toBe('−1 500,00 ₽')
    expect(orderActionTone('cancel')).toBe('danger-outline')
    expect(orderActionTone('return_customer')).toBe('secondary')
    expect(orderActionTone('issue')).toBe('primary')
    expect(chipToneClass('success')).toBe('oc2-chip--success')
    expect(chipToneClass('info')).toBe('oc2-chip--info')
    expect(chipToneClass('unknown-tone')).toBe('oc2-chip--neutral')
    expect(chipToneClass('outline')).toBe('oc2-chip--outline')
  })
})
