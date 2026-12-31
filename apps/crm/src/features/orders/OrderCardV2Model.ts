/**
 * Презентационная модель карточки заказа v2: только производные от реальных
 * полей order/payments (без запросов, без правок прав и бизнес-решений).
 * Используется компонентами OrderCardV2* и покрывается юнит-тестами.
 */

import type { PaymentDto } from '../../lib/finance-api'
import type { BalanceState, IssueMoneyGate } from '../../lib/finance-model'
import { safeFormatRub } from '../../lib/money'
import type { OrderAction, OrderPurchaseSummary } from '../../lib/order-model'
import type { OrderDetailDto, OrderItemDto, OrderStatus } from '../../lib/orders-api'

export interface OrderQuantities {
  positions: number
  totalQty: number
  issuedQty: number
  returnedQty: number
  /** Суммы по строкам приёмки; null — приёмки ещё нет. */
  receivedQty: number | null
  expectedQty: number | null
}

/** Количества по реальным позициям и строкам приёмки (ничего не досчитываем). */
export function orderQuantities(order: Pick<OrderDetailDto, 'items' | 'receipt'>): OrderQuantities {
  const receiptItems = order.receipt?.items ?? []
  return {
    positions: order.items.length,
    totalQty: order.items.reduce((sum, item) => sum + item.qty, 0),
    issuedQty: order.items.reduce((sum, item) => sum + item.issuedQty, 0),
    returnedQty: order.items.reduce((sum, item) => sum + item.returnedQty, 0),
    receivedQty: order.receipt ? receiptItems.reduce((sum, entry) => sum + entry.qtyReceived, 0) : null,
    expectedQty: order.receipt ? receiptItems.reduce((sum, entry) => sum + entry.qtyExpected, 0) : null,
  }
}

/** Принятое количество позиции из приёмки заказа; null — приёмки/строки нет. */
export function receivedQtyForItem(
  order: Pick<OrderDetailDto, 'receipt'>,
  item: Pick<OrderItemDto, 'id'>,
): number | null {
  if (!order.receipt) {
    return null
  }
  const entry = order.receipt.items.find((line) => line.orderItemId === item.id)
  return entry ? entry.qtyReceived : null
}

// ── полоса баланса ──────────────────────────────────────────────────────────

export interface BalanceBarSegment {
  kind: 'paid' | 'due'
  kopecks: number
  /** Доля полосы 0..100 (оплачено ограничено суммой заказа; переплата — в легенде). */
  percent: number
}

export interface BalanceBarModel {
  totalKopecks: number
  /** Подтверждённые платежи минус подтверждённые возвраты. */
  netPaidKopecks: number
  paidKopecks: number
  refundedKopecks: number
  dueKopecks: number
  overKopecks: number
  /** Ожидающие и неизвестные платежи: в оплату не входят. */
  unconfirmedKopecks: number
  unconfirmedCount: number
  segments: BalanceBarSegment[]
  ariaLabel: string
}

/**
 * Полоса «оплачено / остаток» по тем же правилам, что и баланс:
 * только succeeded-платежи и возвраты; pending/unknown — отдельная строка
 * «не входит в оплату», а не часть оплаченного.
 */
export function buildBalanceBar(balance: BalanceState, payments: readonly PaymentDto[]): BalanceBarModel {
  const total = balance.totalKopecks > 0 ? balance.totalKopecks : 0
  const netPaid = balance.paidKopecks - balance.refundedKopecks
  const paidShare = Math.min(Math.max(netPaid, 0), total)
  const due = Math.max(0, total - netPaid)
  const over = Math.max(0, netPaid - total)
  const unconfirmed = payments.filter((payment) => payment.status === 'pending' || payment.status === 'unknown')
  const unconfirmedKopecks = unconfirmed.reduce((sum, payment) => sum + payment.amountKopecks, 0)

  const percentOf = (value: number): number => (total > 0 ? (value / total) * 100 : 0)
  const segments: BalanceBarSegment[] = []
  if (paidShare > 0) {
    segments.push({ kind: 'paid', kopecks: paidShare, percent: percentOf(paidShare) })
  }
  if (due > 0) {
    segments.push({ kind: 'due', kopecks: due, percent: percentOf(due) })
  }

  const parts: string[] = [
    `Оплачено ${safeFormatRub(Math.max(netPaid, 0))} из ${safeFormatRub(total)}`,
  ]
  if (due > 0) parts.push(`остаток ${safeFormatRub(due)}`)
  if (over > 0) parts.push(`переплата ${safeFormatRub(over)}`)
  if (balance.refundedKopecks > 0) parts.push(`возвращено ${safeFormatRub(balance.refundedKopecks)}`)
  if (unconfirmedKopecks > 0) {
    parts.push(`неподтверждённые платежи ${safeFormatRub(unconfirmedKopecks)} не входят в оплату`)
  }

  return {
    totalKopecks: total,
    netPaidKopecks: netPaid,
    paidKopecks: balance.paidKopecks,
    refundedKopecks: balance.refundedKopecks,
    dueKopecks: due,
    overKopecks: over,
    unconfirmedKopecks,
    unconfirmedCount: unconfirmed.length,
    segments,
    ariaLabel: parts.join('; '),
  }
}

// ── действия и причины ──────────────────────────────────────────────────────

/** Короткие подписи кнопок карточки (как в прежней карточке, чтобы не менять UX). */
export const ORDER_ACTION_SHORT_LABELS: Record<OrderAction, string> = {
  confirm: 'Подтвердить',
  create_supplier_order: 'Заказать у поставщика',
  receive: 'Принять',
  issue: 'Выдать',
  return_customer: 'Вернуть',
  cancel: 'Отменить',
}

/** Визуальный вес действия: главное действие этапа — primary, отмена — контурная опасная. */
export function orderActionTone(action: OrderAction): 'primary' | 'secondary' | 'danger-outline' {
  if (action === 'cancel') return 'danger-outline'
  if (action === 'return_customer') return 'secondary'
  return 'primary'
}

export interface HeroReasonInput {
  status: OrderStatus
  /** Роль имеет warehouse:write (без учёта денежного гейта). */
  canWarehouseWrite: boolean
  /** Сервер вернул непустой список доступных действий. */
  serverRestricts: boolean
  /** Сервер разрешает 'issue' (или список пуст — ограничений нет). */
  serverAllowsIssue: boolean
  /** Действие 'issue' прошло статус+право+сервер (до денежного гейта). */
  issueAvailable: boolean
  /** Кнопка «Выдать» реально показана в hero. */
  issueShown: boolean
  moneyKnown: boolean
  gateKind: IssueMoneyGate['kind']
  balanceKopecks: number
  busy: boolean
}

/**
 * Честные причины, почему действие недоступно или скрыто. Никаких выдуманных
 * ограничений: текст опирается только на статус, права, ответ сервера и баланс.
 */
export function heroReasons(input: HeroReasonInput): string[] {
  const reasons: string[] = []
  if (input.status === 'ready' && !input.issueShown) {
    if (!input.canWarehouseWrite) {
      reasons.push('Выдать: доступно роли с правом warehouse:write (склад).')
    } else if (input.serverRestricts && !input.serverAllowsIssue) {
      reasons.push('Выдать: сервер сейчас не разрешает выдачу по этому заказу.')
    } else if (input.issueAvailable) {
      if (!input.moneyKnown) {
        reasons.push('Выдать: оплаты ещё не загружены — дождитесь данных блока «Оплата».')
      } else if (input.gateKind === 'blocked') {
        reasons.push(
          `Выдать: заказ не оплачен — остаток ${safeFormatRub(Math.max(0, input.balanceKopecks))}. Сначала примите оплату; выдача с долгом доступна только владельцу.`,
        )
      } else if (input.gateKind === 'debt_override') {
        reasons.push(
          `Выдать: остаток ${safeFormatRub(Math.abs(input.balanceKopecks))} — обычная выдача недоступна; владелец может явно выдать с долгом в блоке «Оплата».`,
        )
      }
    }
  }
  if (input.busy) {
    reasons.push('Идёт операция — действия временно заблокированы до ответа сервера.')
  }
  return reasons
}

export interface EditReasonInput {
  canWrite: boolean
  status: OrderStatus
  moneyKnown: boolean
  paidKopecks: number
  refundedKopecks: number
  /** Состав и цены редактируются полностью. */
  editable: boolean
  /** Принятый заказ: доступна только розница. */
  priceOnly: boolean
}

/** Пояснение к правке позиций: доступна ли она и что именно можно менять. */
export function editReason(input: EditReasonInput): string {
  if (input.editable) {
    return 'Состав и цены можно менять до оплаты и приёмки — изменения попадут в аудит.'
  }
  if (input.priceOnly) {
    return 'Товар уже принят на складе: можно изменить только розницу — до оплаты и выдачи.'
  }
  if (!input.canWrite) {
    return 'Ваша роль не может менять состав и цены заказа — доступен только просмотр.'
  }
  if (input.status === 'cancelled') {
    return 'Заказ отменён: состав и цены зафиксированы.'
  }
  if (input.status === 'issued') {
    return 'Заказ выдан: состав и цены зафиксированы.'
  }
  if (!input.moneyKnown) {
    return 'Оплаты ещё не сверены: изменение состава и цен станет доступно после загрузки блока «Оплата».'
  }
  if (input.paidKopecks > 0 || input.refundedKopecks > 0) {
    return 'По заказу есть подтверждённая оплата или возврат — состав и цены зафиксированы.'
  }
  return 'Состав и цены зафиксированы.'
}

// ── сводка для тёмного табло ────────────────────────────────────────────────

export type MoneyState = 'known' | 'pending' | 'error'

export interface BoardFigures {
  retailKopecks: number
  purchaseKopecks?: number
  marginKopecks?: number
  positions: number
  totalQty: number
  moneyState: MoneyState
  paidKopecks?: number
  refundedKopecks?: number
  balanceKopecks?: number
  dueKopecks?: number
  overKopecks?: number
  unconfirmedCount?: number
}

/**
 * Числа табло: розница всегда из заказа; закупка/маржа — только если их вернул
 * API и роль их видит; оплаты — только когда запрос оплат успешно завершён.
 */
export function buildBoardFigures(
  order: Pick<OrderDetailDto, 'totalRetailKopecks' | 'items' | 'receipt'>,
  purchase: OrderPurchaseSummary,
  money: { state: MoneyState; balance: BalanceState; payments: readonly PaymentDto[] },
): BoardFigures {
  const quantities = orderQuantities(order)
  const figures: BoardFigures = {
    retailKopecks: purchase.retailTotalKopecks,
    positions: quantities.positions,
    totalQty: quantities.totalQty,
    moneyState: money.state,
  }
  if (purchase.purchaseTotalKopecks !== undefined) {
    figures.purchaseKopecks = purchase.purchaseTotalKopecks
  }
  if (purchase.marginTotalKopecks !== undefined) {
    figures.marginKopecks = purchase.marginTotalKopecks
  }
  if (money.state === 'known') {
    figures.paidKopecks = money.balance.paidKopecks
    figures.refundedKopecks = money.balance.refundedKopecks
    figures.balanceKopecks = money.balance.balanceKopecks
    figures.dueKopecks = Math.max(0, money.balance.balanceKopecks)
    figures.overKopecks = Math.max(0, -money.balance.balanceKopecks)
    figures.unconfirmedCount = money.payments.filter(
      (payment) => payment.status === 'unknown' || payment.status === 'pending',
    ).length
  }
  return figures
}

/** Сумма со знаком минус для переплаты: «−1 500 ₽»; иначе обычный формат. */
export function formatSignedRub(kopecks: number): string {
  return kopecks < 0 ? `−${safeFormatRub(Math.abs(kopecks))}` : safeFormatRub(kopecks)
}

/** Класс чипа по тону метаданных статусов (neutral/accent/success/warning/danger/info/outline). */
export function chipToneClass(tone: string): string {
  switch (tone) {
    case 'accent':
    case 'success':
    case 'warning':
    case 'danger':
    case 'info':
      return `oc2-chip--${tone}`
    case 'outline':
      return 'oc2-chip--outline'
    default:
      return 'oc2-chip--neutral'
  }
}
