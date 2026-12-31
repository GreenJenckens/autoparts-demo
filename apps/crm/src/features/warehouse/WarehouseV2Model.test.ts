import { describe, expect, it } from 'vitest'

import type { LotDto, MovementDto, ReceiptSummaryDto } from '../../lib/orders-api'
import {
  firstOpenReceipt,
  formatQty,
  formatSignedQty,
  getOpenReceipts,
  isOpenReceipt,
  lotsWord,
  movementsWord,
  movementKindLabel,
  movementTone,
  pluralRu,
  positionsWord,
  receiptProgressPercent,
  receiptStatusLabel,
  receiptTone,
  receiptsWord,
  shortId,
  summarizeLots,
  summarizeMovements,
  summarizeReceipts,
  summarizeWarehouse,
  warehouseSnapshotLabel,
} from './WarehouseV2Model'

function receipt(
  id: string,
  overrides: Partial<ReceiptSummaryDto> & Pick<ReceiptSummaryDto, 'status'>,
): ReceiptSummaryDto {
  return {
    id,
    orderId: `order-${id}`,
    orderNumber: id,
    clientName: 'Клиент',
    version: 1,
    itemCount: 1,
    qtyExpected: 1,
    qtyReceived: 0,
    createdAt: '2026-12-16T10:00:00+06:00',
    updatedAt: '2026-12-16T10:00:00+06:00',
    ...overrides,
  }
}

function lot(id: string, qtyReceived: number, qtyRemaining: number): LotDto {
  return {
    id,
    orderId: 'order-1',
    orderNumber: '1047',
    orderItemId: `item-${id}`,
    brand: 'FEBI',
    article: 'FEBI-1',
    name: 'Деталь',
    warehouseCode: 'transit',
    qtyReceived,
    qtyRemaining,
    createdAt: '2026-12-16T10:00:00+06:00',
  }
}

function movement(id: string, kind: MovementDto['kind'], qty: number, actorName: string | null = 'Автор'): MovementDto {
  return {
    id,
    kind,
    qty,
    warehouseCode: 'transit',
    lotId: `lot-${id}`,
    orderId: 'order-1',
    orderNumber: '1047',
    orderItemId: 'item-1',
    reason: 'Основание',
    actorName,
    createdAt: '2026-12-16T10:00:00+06:00',
  }
}

describe('WarehouseV2Model · русские формы счётчиков', () => {
  it('pluralRu выбирает форму по числу, включая 11–14 и десятки', () => {
    expect(pluralRu(0, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмок')
    expect(pluralRu(1, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмка')
    expect(pluralRu(2, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмки')
    expect(pluralRu(4, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмки')
    expect(pluralRu(5, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмок')
    expect(pluralRu(11, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмок')
    expect(pluralRu(12, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмок')
    expect(pluralRu(14, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмок')
    expect(pluralRu(21, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмка')
    expect(pluralRu(22, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмки')
    expect(pluralRu(25, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмок')
    expect(pluralRu(101, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмка')
    expect(pluralRu(111, 'приёмка', 'приёмки', 'приёмок')).toBe('приёмок')
  })

  it('подписи счётчиков и снимок объёмов', () => {
    expect(receiptsWord(1)).toBe('приёмка')
    expect(receiptsWord(5)).toBe('приёмок')
    expect(lotsWord(3)).toBe('партии')
    expect(lotsWord(5)).toBe('партий')
    expect(movementsWord(8)).toBe('движений')
    expect(movementsWord(1)).toBe('движение')
    expect(positionsWord(3)).toBe('позиции')
    expect(
      warehouseSnapshotLabel({ receipts: 5, lots: 5, movements: 8 }),
    ).toBe('5 приёмок · 5 партий · 8 движений')
  })
})

describe('WarehouseV2Model · знак и форматирование количеств', () => {
  it('formatSignedQty показывает знак только у ненулевых движений', () => {
    expect(formatSignedQty(3)).toBe('+3')
    expect(formatSignedQty(-3)).toBe('−3')
    expect(formatSignedQty(0)).toBe('0')
  })

  it('formatQty не уходит в минус и добавляет единицу', () => {
    expect(formatQty(7)).toBe('7 шт.')
    expect(formatQty(-2)).toBe('0 шт.')
  })

  it('shortId обрезает id до 8 символов и переживает пустые значения', () => {
    expect(shortId('e0000000-0000-4000-8000-000000000001')).toBe('e0000000')
    expect(shortId('abc')).toBe('abc')
    expect(shortId('')).toBeNull()
    expect(shortId(null)).toBeNull()
  })
})

describe('WarehouseV2Model · приёмки', () => {
  const receipts: ReceiptSummaryDto[] = [
    receipt('draft', { status: 'draft', qtyExpected: 3, qtyReceived: 0, itemCount: 2 }),
    receipt('partial', { status: 'partially_received', qtyExpected: 5, qtyReceived: 2, itemCount: 3 }),
    receipt('received', { status: 'received', qtyExpected: 7, qtyReceived: 7, itemCount: 2 }),
    receipt('cancelled', { status: 'cancelled', qtyExpected: 1, qtyReceived: 0 }),
  ]

  it('открыты только draft и partially_received; первая открытая — по порядку API', () => {
    expect(receipts.map(isOpenReceipt)).toEqual([true, true, false, false])
    expect(getOpenReceipts(receipts).map((item) => item.id)).toEqual(['draft', 'partial'])
    expect(firstOpenReceipt(receipts)?.id).toBe('draft')
    expect(firstOpenReceipt([receipts[2]!, receipts[3]!])).toBeNull()
  })

  it('summarizeReceipts считает очередь, остаток к приёмке и статусы', () => {
    expect(summarizeReceipts(receipts)).toEqual({
      total: 4,
      open: 2,
      draft: 1,
      partiallyReceived: 1,
      received: 1,
      cancelled: 1,
      openExpected: 8,
      openReceived: 2,
      openRemaining: 6,
    })
  })

  it('пустой список даёт честные нули', () => {
    expect(summarizeReceipts([])).toEqual({
      total: 0,
      open: 0,
      draft: 0,
      partiallyReceived: 0,
      received: 0,
      cancelled: 0,
      openExpected: 0,
      openReceived: 0,
      openRemaining: 0,
    })
  })

  it('подписи и тона статусов приёмки', () => {
    expect(receiptStatusLabel('draft')).toBe('Ожидает приёмки')
    expect(receiptStatusLabel('partially_received')).toBe('Частично принят')
    expect(receiptTone('draft')).toBe('accent')
    expect(receiptTone('partially_received')).toBe('warning')
    expect(receiptTone('received')).toBe('success')
    expect(receiptTone('cancelled')).toBe('danger')
  })

  it('progress считает долю принятого и не выходит за 0…100', () => {
    expect(receiptProgressPercent({ qtyExpected: 5, qtyReceived: 2 })).toBe(40)
    expect(receiptProgressPercent({ qtyExpected: 3, qtyReceived: 0 })).toBe(0)
    expect(receiptProgressPercent({ qtyExpected: 3, qtyReceived: 3 })).toBe(100)
    expect(receiptProgressPercent({ qtyExpected: 3, qtyReceived: 9 })).toBe(100)
    expect(receiptProgressPercent({ qtyExpected: 0, qtyReceived: 0 })).toBe(0)
  })
})

describe('WarehouseV2Model · партии и движения', () => {
  it('summarizeLots суммирует остаток и принятое по партиям', () => {
    const lots = [lot('l1', 1, 1), lot('l2', 2, 2), lot('l3', 4, 1), lot('l4', 3, 2)]
    expect(summarizeLots(lots)).toEqual({ count: 4, qtyRemaining: 6, qtyReceived: 10 })
    expect(summarizeLots([])).toEqual({ count: 0, qtyRemaining: 0, qtyReceived: 0 })
  })

  it('summarizeMovements разделяет приход и расход по знаку qty', () => {
    const movements = [
      movement('m1', 'receipt_in', 1),
      movement('m2', 'receipt_in', 1),
      movement('m3', 'issue_out', -3),
      movement('m4', 'return_in', 1),
      movement('m5', 'receipt_in', 2),
      movement('m6', 'receipt_in', 3),
      movement('m7', 'receipt_in', 4),
      movement('m8', 'supplier_return_out', -2),
    ]
    expect(summarizeMovements(movements)).toEqual({
      count: 8,
      incomingQty: 12,
      outgoingQty: 5,
      incomingCount: 6,
      outgoingCount: 2,
      netQty: 7,
    })
    expect(summarizeMovements([movement('zero', 'reserve', 0)])).toEqual({
      count: 1,
      incomingQty: 0,
      outgoingQty: 0,
      incomingCount: 0,
      outgoingCount: 0,
      netQty: 0,
    })
  })

  it('подписи и тона движений берутся из общей меты вида движения', () => {
    expect(movementKindLabel('receipt_in')).toBe('Приёмка')
    expect(movementKindLabel('issue_out')).toBe('Выдача')
    expect(movementKindLabel('return_in')).toBe('Возврат покупателя')
    expect(movementKindLabel('supplier_return_out')).toBe('Возврат поставщику')
    expect(movementTone('receipt_in')).toBe('success')
    expect(movementTone('issue_out')).toBe('accent')
    expect(movementTone('return_in')).toBe('info')
    expect(movementTone('supplier_return_out')).toBe('warning')
    expect(movementTone('reserve')).toBe('neutral')
    expect(movementTone('unknown-kind')).toBe('neutral')
  })

  it('summarizeWarehouse собирает все три сводки вместе', () => {
    const summary = summarizeWarehouse(
      [receipt('draft', { status: 'draft', qtyExpected: 3, qtyReceived: 0 })],
      [lot('l1', 3, 3)],
      [movement('m1', 'receipt_in', 3)],
    )
    expect(summary.receipts.openRemaining).toBe(3)
    expect(summary.lots.qtyRemaining).toBe(3)
    expect(summary.movements.netQty).toBe(3)
  })
})
