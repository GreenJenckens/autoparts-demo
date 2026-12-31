/**
 * Презентационная модель склада v2.
 *
 * Работает только с реальными полями `ReceiptSummaryDto`, `LotDto`, `MovementDto`:
 * статусы приёмки, количества, партии, подписанные движения. Никаких «закупок»,
 * «долгов» или бухгалтерских остатков здесь нет — таких полей складской API не отдаёт.
 * Все сводки — по загруженной выборке (API ограничивает списки), а не по всей базе.
 */

import { RECEIPT_STATUS_META, movementKindMeta } from '../../lib/order-model'
import type { LotDto, MovementDto, ReceiptStatus, ReceiptSummaryDto } from '../../lib/orders-api'

export type WarehouseTone = 'neutral' | 'accent' | 'info' | 'warning' | 'success' | 'danger'

/** Русская форма множественного числа для реальных счётчиков в подписях. */
export function pluralRu(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(count))
  const mod100 = abs % 100
  const mod10 = abs % 10
  if (mod100 >= 11 && mod100 <= 14) return many
  if (mod10 === 1) return one
  if (mod10 >= 2 && mod10 <= 4) return few
  return many
}

export function receiptsWord(count: number): string {
  return pluralRu(count, 'приёмка', 'приёмки', 'приёмок')
}

export function lotsWord(count: number): string {
  return pluralRu(count, 'партия', 'партии', 'партий')
}

export function movementsWord(count: number): string {
  return pluralRu(count, 'движение', 'движения', 'движений')
}

export function positionsWord(count: number): string {
  return pluralRu(count, 'позиция', 'позиции', 'позиций')
}

/** «5 приёмок · 5 партий · 8 движений» — для hero-чипа и меты листа. */
export function warehouseSnapshotLabel(counts: {
  receipts: number
  lots: number
  movements: number
}): string {
  return `${counts.receipts} ${receiptsWord(counts.receipts)} · ${counts.lots} ${lotsWord(counts.lots)} · ${counts.movements} ${movementsWord(counts.movements)}`
}

/** Подписанное количество движения: «+3», «−3», «0». */
export function formatSignedQty(qty: number): string {
  const value = Math.trunc(qty)
  if (value > 0) return `+${value}`
  if (value < 0) return `−${Math.abs(value)}`
  return '0'
}

/** Количество без знака: «7 шт.». */
export function formatQty(qty: number): string {
  return `${Math.max(0, Math.trunc(qty))} шт.`
}

/** Открытая приёмка: ещё не закрыта и ждёт товар (черновик или частично принята). */
export function isOpenReceipt(receipt: Pick<ReceiptSummaryDto, 'status'>): boolean {
  return receipt.status === 'draft' || receipt.status === 'partially_received'
}

export function getOpenReceipts(receipts: readonly ReceiptSummaryDto[]): ReceiptSummaryDto[] {
  return receipts.filter(isOpenReceipt)
}

/** Первая открытая приёмка в порядке API (старые сверху) — для действия «Принять». */
export function firstOpenReceipt(receipts: readonly ReceiptSummaryDto[]): ReceiptSummaryDto | null {
  return getOpenReceipts(receipts)[0] ?? null
}

/** Тон чипа приёмки: ожидание — сигнальный, частичная — предупреждение. */
export function receiptTone(status: ReceiptStatus): WarehouseTone {
  switch (status) {
    case 'draft':
      return 'accent'
    case 'partially_received':
      return 'warning'
    case 'received':
      return 'success'
    case 'cancelled':
      return 'danger'
    default:
      return 'neutral'
  }
}

/** Подпись статуса приёмки берём из общего реестра, чтобы не расходиться с заказом. */
export function receiptStatusLabel(status: ReceiptStatus): string {
  return RECEIPT_STATUS_META[status]?.label ?? status
}

/** Тон чипа движения — из общей меты вида движения (sign там же). */
export function movementTone(kind: string): WarehouseTone {
  const tone = movementKindMeta(kind).tone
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

export function movementKindLabel(kind: string): string {
  return movementKindMeta(kind).label
}

/** Доля принятого по приёмке, 0…100; при qtyExpected = 0 — 0. */
export function receiptProgressPercent(receipt: Pick<ReceiptSummaryDto, 'qtyExpected' | 'qtyReceived'>): number {
  if (receipt.qtyExpected <= 0) return 0
  const ratio = receipt.qtyReceived / receipt.qtyExpected
  return Math.max(0, Math.min(100, Math.round(ratio * 100)))
}

export interface ReceiptsSummary {
  total: number
  open: number
  draft: number
  partiallyReceived: number
  received: number
  cancelled: number
  /** Ожидается по открытым приёмкам, шт. */
  openExpected: number
  /** Принято по открытым приёмкам, шт. */
  openReceived: number
  /** Осталось принять по открытым приёмкам, шт. */
  openRemaining: number
}

export function summarizeReceipts(receipts: readonly ReceiptSummaryDto[]): ReceiptsSummary {
  let open = 0
  let draft = 0
  let partiallyReceived = 0
  let received = 0
  let cancelled = 0
  let openExpected = 0
  let openReceived = 0
  for (const receipt of receipts) {
    if (receipt.status === 'draft') draft += 1
    else if (receipt.status === 'partially_received') partiallyReceived += 1
    else if (receipt.status === 'received') received += 1
    else if (receipt.status === 'cancelled') cancelled += 1
    if (isOpenReceipt(receipt)) {
      open += 1
      openExpected += Math.max(0, receipt.qtyExpected)
      openReceived += Math.max(0, receipt.qtyReceived)
    }
  }
  return {
    total: receipts.length,
    open,
    draft,
    partiallyReceived,
    received,
    cancelled,
    openExpected,
    openReceived,
    openRemaining: Math.max(0, openExpected - openReceived),
  }
}

export interface LotsSummary {
  count: number
  qtyRemaining: number
  qtyReceived: number
}

export function summarizeLots(lots: readonly LotDto[]): LotsSummary {
  let qtyRemaining = 0
  let qtyReceived = 0
  for (const lot of lots) {
    qtyRemaining += Math.max(0, lot.qtyRemaining)
    qtyReceived += Math.max(0, lot.qtyReceived)
  }
  return { count: lots.length, qtyRemaining, qtyReceived }
}

export interface MovementsSummary {
  count: number
  /** Сумма положительных движений (приход), шт. */
  incomingQty: number
  /** Сумма отрицательных движений по модулю (расход), шт. */
  outgoingQty: number
  incomingCount: number
  outgoingCount: number
  /** Нетто-изменение по загруженным записям: incomingQty − outgoingQty. */
  netQty: number
}

export function summarizeMovements(movements: readonly MovementDto[]): MovementsSummary {
  let incomingQty = 0
  let outgoingQty = 0
  let incomingCount = 0
  let outgoingCount = 0
  for (const movement of movements) {
    if (movement.qty > 0) {
      incomingQty += movement.qty
      incomingCount += 1
    } else if (movement.qty < 0) {
      outgoingQty += Math.abs(movement.qty)
      outgoingCount += 1
    }
  }
  return {
    count: movements.length,
    incomingQty,
    outgoingQty,
    incomingCount,
    outgoingCount,
    netQty: incomingQty - outgoingQty,
  }
}

export interface WarehouseSummaryV2 {
  receipts: ReceiptsSummary
  lots: LotsSummary
  movements: MovementsSummary
}

export function summarizeWarehouse(
  receipts: readonly ReceiptSummaryDto[],
  lots: readonly LotDto[],
  movements: readonly MovementDto[],
): WarehouseSummaryV2 {
  return {
    receipts: summarizeReceipts(receipts),
    lots: summarizeLots(lots),
    movements: summarizeMovements(movements),
  }
}

/** Безопасное обрезание id партии для подписи «партия 1a2b3c4d». */
export function shortId(id: string | null | undefined): string | null {
  const value = (id ?? '').trim()
  return value.length > 0 ? value.slice(0, 8) : null
}
