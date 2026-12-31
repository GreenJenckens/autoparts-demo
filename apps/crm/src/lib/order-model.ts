/**
 * Модель UI заказов/склада: статусы, доступные действия, итоги корзины,
 * маскировка закупки, валидация форм приёмки/выдачи/возврата.
 *
 * Чистые функции без React — вся бизнес-логика отображения проверяется юнит-тестами.
 * Серверные проверки (переходы, остатки, версии) остаются на API: UI лишь не показывает
 * заведомо недоступное и не придумывает данные.
 */

import { can, type Permission, type Role } from './rbac'
import { multiplyKopecks, sumKopecks } from './money'
import type {
  CartDto,
  CartItemDto,
  CartTotalsDto,
  OrderDetailDto,
  OrderItemDto,
  OrderStatus,
  ReceiptItemDto,
  ReceiptStatus,
  SupplierOrderDto,
  SupplierOrderStatus,
} from './orders-api'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'outline'

// ── статусы заказа ──────────────────────────────────────────────────────────

export interface OrderStatusMeta {
  value: OrderStatus
  label: string
  tone: BadgeTone
  /** Короткая подпись для stepper на мобильном. */
  short: string
}

export const ORDER_STATUS_META: Record<OrderStatus, OrderStatusMeta> = {
  draft: { value: 'draft', label: 'Черновик', tone: 'neutral', short: 'Черновик' },
  confirmed: { value: 'confirmed', label: 'Подтверждён', tone: 'accent', short: 'Подтв.' },
  supplier_ordered: {
    value: 'supplier_ordered',
    label: 'Заказан у поставщика',
    tone: 'info',
    short: 'У поставщика',
  },
  received: { value: 'received', label: 'Принят', tone: 'warning', short: 'Принят' },
  ready: { value: 'ready', label: 'Готов к выдаче', tone: 'success', short: 'Готов' },
  issued: { value: 'issued', label: 'Выдан', tone: 'success', short: 'Выдан' },
  cancelled: { value: 'cancelled', label: 'Отменён', tone: 'danger', short: 'Отменён' },
}

/** Линейный путь заказа (cancelled — отдельная ветка). */
export const ORDER_STEPPER: readonly OrderStatus[] = [
  'draft',
  'confirmed',
  'supplier_ordered',
  'received',
  'ready',
  'issued',
]

export function orderStatusLabel(status: OrderStatus): string {
  return ORDER_STATUS_META[status].label
}

export function orderStatusTone(status: OrderStatus): BadgeTone {
  return ORDER_STATUS_META[status].tone
}

export interface StepperStep {
  status: OrderStatus
  label: string
  short: string
  state: 'done' | 'current' | 'upcoming'
}

/** Состояние шагов: cancelled не входит в линейный путь и обрабатывается отдельно. */
export function stepperSteps(status: OrderStatus): { steps: StepperStep[]; cancelled: boolean } {
  const cancelled = status === 'cancelled'
  const currentIndex = cancelled ? -1 : ORDER_STEPPER.indexOf(status)
  const steps = ORDER_STEPPER.map((step, index): StepperStep => {
    const meta = ORDER_STATUS_META[step]
    const state = cancelled ? 'done' : index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'upcoming'
    return { status: step, label: meta.label, short: meta.short, state }
  })
  return { steps, cancelled }
}

export const SUPPLIER_ORDER_STATUS_META: Record<SupplierOrderStatus, { label: string; tone: BadgeTone }> = {
  draft: { label: 'Черновик закупки', tone: 'neutral' },
  sent: { label: 'Отправлен', tone: 'success' },
  confirmed: { label: 'Подтверждён поставщиком', tone: 'success' },
  received: { label: 'Получен', tone: 'success' },
  cancelled: { label: 'Отменён', tone: 'danger' },
  failed: { label: 'Ошибка отправки', tone: 'danger' },
  blocked_external: { label: 'Нет доступа к API', tone: 'warning' },
}

export const RECEIPT_STATUS_META: Record<ReceiptStatus, { label: string; tone: BadgeTone }> = {
  draft: { label: 'Ожидает приёмки', tone: 'neutral' },
  partially_received: { label: 'Частично принят', tone: 'warning' },
  received: { label: 'Принят полностью', tone: 'success' },
  cancelled: { label: 'Отменён', tone: 'danger' },
}

export function movementKindMeta(kind: string): { label: string; sign: 1 | -1; tone: BadgeTone } {
  switch (kind) {
    case 'receipt_in':
      return { label: 'Приёмка', sign: 1, tone: 'success' }
    case 'issue_out':
      return { label: 'Выдача', sign: -1, tone: 'accent' }
    case 'return_in':
      return { label: 'Возврат покупателя', sign: 1, tone: 'info' }
    case 'supplier_return_out':
      return { label: 'Возврат поставщику', sign: -1, tone: 'warning' }
    case 'reserve':
      return { label: 'Резерв', sign: 1, tone: 'neutral' }
    case 'release':
      return { label: 'Снятие резерва', sign: -1, tone: 'neutral' }
    default:
      return { label: kind, sign: 1, tone: 'neutral' }
  }
}

// ── доступные действия ──────────────────────────────────────────────────────

export type OrderAction = 'confirm' | 'create_supplier_order' | 'receive' | 'issue' | 'return_customer' | 'cancel'

export const ORDER_ACTION_LABELS: Record<OrderAction, string> = {
  confirm: 'Подтвердить заказ',
  create_supplier_order: 'Заказать у поставщика',
  receive: 'Принять на склад',
  issue: 'Выдать покупателю',
  return_customer: 'Возврат покупателя',
  cancel: 'Отменить заказ',
}

const ORDER_ACTION_PERMISSION: Record<OrderAction, Permission> = {
  confirm: 'orders:write',
  create_supplier_order: 'purchases:write',
  receive: 'warehouse:write',
  issue: 'warehouse:write',
  return_customer: 'orders:write',
  cancel: 'orders:write',
}

interface ActionContext {
  status: OrderStatus
  receipt?: { status: ReceiptStatus } | null
  items?: readonly unknown[]
}

function statusAllows(action: OrderAction, context: ActionContext): boolean {
  const receiptOpen = context.receipt != null && context.receipt.status !== 'received' && context.receipt.status !== 'cancelled'
  switch (action) {
    case 'confirm':
      return context.status === 'draft'
    case 'create_supplier_order':
      return context.status === 'confirmed'
    case 'receive':
      return (
        (context.status === 'supplier_ordered' || context.status === 'received' || context.status === 'confirmed') &&
        receiptOpen
      )
    case 'issue':
      return context.status === 'ready'
    case 'return_customer':
      return context.status === 'issued'
    case 'cancel':
      return context.status === 'draft' || context.status === 'confirmed' || context.status === 'supplier_ordered'
    default:
      return false
  }
}

/**
 * Действия, которые UI показывает пользователю: статус + право роли.
 * Если сервер прислал `availableActions`, пересекаем с ним (сервер — источник истины).
 */
export function availableOrderActions(
  context: ActionContext,
  role: Role,
  serverActions: readonly string[] = [],
): OrderAction[] {
  const actions: OrderAction[] = (Object.keys(ORDER_ACTION_LABELS) as OrderAction[]).filter((action) => {
    if (!statusAllows(action, context)) return false
    if (!can(role, ORDER_ACTION_PERMISSION[action])) return false
    if (serverActions.length > 0 && !serverActions.includes(action)) return false
    return true
  })
  return actions
}

export type SupplierOrderAction = 'send' | 'mark_sent'

export function availableSupplierOrderActions(supplierOrder: SupplierOrderDto, role: Role): SupplierOrderAction[] {
  if (!can(role, 'purchases:write')) {
    return []
  }
  const actionable =
    supplierOrder.status === 'draft' || supplierOrder.status === 'blocked_external' || supplierOrder.status === 'failed'
  if (!actionable) {
    return []
  }
  const actions: SupplierOrderAction[] = ['send', 'mark_sent']
  if (supplierOrder.supplierId === 'megaros') {
    // Even an explicitly empty server allowlist is authoritative for a durable attempt.
    return actions.filter((action) => supplierOrder.availableActions.includes(action))
  }
  if (supplierOrder.availableActions.length > 0) {
    return actions.filter((action) => supplierOrder.availableActions.includes(action))
  }
  return actions
}

// ── корзина и заказ: суммы и маскировка ─────────────────────────────────────

/** Может ли роль видеть закупку/маржу (сервер решает окончательно). */
export function canSeePurchasePrices(role: Role): boolean {
  return can(role, 'catalog:price_purchase')
}

export function cartLineRetail(item: CartItemDto): number {
  return item.lineRetailKopecks
}

/** Итоги корзины: серверные суммы, иначе — честный расчёт по целым копейкам. */
export function cartTotals(items: readonly CartItemDto[]): CartTotalsDto {
  const totalQty = items.reduce((sum, item) => sum + item.qty, 0)
  const retail = sumKopecks(items.map((item) => cartLineRetail(item)))
  const totals: CartTotalsDto = {
    itemCount: items.length,
    totalQty,
    retailTotalKopecks: Number.isNaN(retail) ? 0 : retail,
  }
  if (items.length > 0 && items.every((item) => item.linePurchaseKopecks !== undefined)) {
    const purchase = sumKopecks(items.map((item) => item.linePurchaseKopecks ?? 0))
    if (!Number.isNaN(purchase)) totals.purchaseTotalKopecks = purchase
  }
  if (items.length > 0 && items.every((item) => item.lineMarginKopecks !== undefined)) {
    const margin = sumKopecks(items.map((item) => item.lineMarginKopecks ?? 0))
    if (!Number.isNaN(margin)) totals.marginTotalKopecks = margin
  }
  return totals
}

export interface PurchaseFigures {
  purchasePriceKopecks?: number
  marginKopecks?: number
  linePurchaseKopecks?: number
  lineMarginKopecks?: number
}

/** Закупка/маржа строки корзины — только роли с правом и только если сервер прислал. */
export function cartItemPurchaseFor(item: CartItemDto, role: Role): PurchaseFigures | null {
  if (!canSeePurchasePrices(role) || item.purchasePriceKopecks === undefined) {
    return null
  }
  const figures: PurchaseFigures = { purchasePriceKopecks: item.purchasePriceKopecks }
  if (item.marginKopecks !== undefined) figures.marginKopecks = item.marginKopecks
  if (item.linePurchaseKopecks !== undefined) figures.linePurchaseKopecks = item.linePurchaseKopecks
  if (item.lineMarginKopecks !== undefined) figures.lineMarginKopecks = item.lineMarginKopecks
  return figures
}

/** Итоги закупки/маржи корзины для роли (или null, если их нельзя показывать). */
export function cartPurchaseTotalsFor(
  cart: Pick<CartDto, 'totals' | 'items'>,
  role: Role,
): { purchaseTotalKopecks?: number; marginTotalKopecks?: number } | null {
  if (!canSeePurchasePrices(role) || cart.items.length === 0) {
    return null
  }
  const figures: { purchaseTotalKopecks?: number; marginTotalKopecks?: number } = {}
  if (cart.totals.purchaseTotalKopecks !== undefined) figures.purchaseTotalKopecks = cart.totals.purchaseTotalKopecks
  if (cart.totals.marginTotalKopecks !== undefined) figures.marginTotalKopecks = cart.totals.marginTotalKopecks
  return Object.keys(figures).length > 0 ? figures : null
}

export function orderItemRetailTotal(item: OrderItemDto): number {
  const total = multiplyKopecks(item.retailPriceKopecks, item.qty)
  return Number.isNaN(total) ? 0 : total
}

export function orderItemsRetailTotal(items: readonly OrderItemDto[]): number {
  const total = sumKopecks(items.map(orderItemRetailTotal))
  return Number.isNaN(total) ? 0 : total
}

export interface OrderPurchaseSummary {
  retailTotalKopecks: number
  purchaseTotalKopecks?: number
  marginTotalKopecks?: number
}

/** Суммы заказа: розница всегда, закупка/маржа — только с правом и только реальные поля. */
export function orderPurchaseSummary(
  order: Pick<OrderDetailDto, 'items' | 'totalRetailKopecks' | 'totalPurchaseKopecks'>,
  role: Role,
): OrderPurchaseSummary {
  const summary: OrderPurchaseSummary = {
    retailTotalKopecks:
      order.totalRetailKopecks > 0 ? order.totalRetailKopecks : orderItemsRetailTotal(order.items),
  }
  if (!canSeePurchasePrices(role)) {
    return summary
  }
  if (order.totalPurchaseKopecks !== undefined) {
    summary.purchaseTotalKopecks = order.totalPurchaseKopecks
  }
  if (order.items.length > 0 && order.items.every((item) => item.purchasePriceKopecks !== undefined)) {
    const purchase = sumKopecks(order.items.map((item) => multiplyKopecks(item.purchasePriceKopecks ?? 0, item.qty)))
    if (!Number.isNaN(purchase) && summary.purchaseTotalKopecks === undefined) {
      summary.purchaseTotalKopecks = purchase
    }
  }
  if (order.items.length > 0 && order.items.every((item) => item.marginKopecks !== undefined)) {
    const margin = sumKopecks(order.items.map((item) => multiplyKopecks(item.marginKopecks ?? 0, item.qty)))
    if (!Number.isNaN(margin)) {
      summary.marginTotalKopecks = margin
    }
  }
  return summary
}

// ── формы склада: приёмка / выдача / возврат ────────────────────────────────

export interface ReceiveLine {
  receiptItemId: string
  orderItemId: string
  brand: string
  article: string
  name: string
  qtyExpected: number
  qtyReceived: number
  remaining: number
  /** Ввод пользователя (строка, чтобы не терять невалидные значения). */
  qty: string
}

export function buildReceiveLines(
  receiptItems: readonly (ReceiptItemDto & { brand?: string; article?: string; name?: string })[],
  orderItems: readonly OrderItemDto[],
): ReceiveLine[] {
  const byId = new Map(orderItems.map((item) => [item.id, item]))
  return receiptItems.map((entry) => {
    const orderItem = byId.get(entry.orderItemId)
    const remaining = Math.max(0, entry.qtyExpected - entry.qtyReceived)
    return {
      receiptItemId: entry.id,
      orderItemId: entry.orderItemId,
      brand: entry.brand ?? orderItem?.brand ?? '',
      article: entry.article ?? orderItem?.article ?? '',
      name: entry.name ?? orderItem?.name ?? '',
      qtyExpected: entry.qtyExpected,
      qtyReceived: entry.qtyReceived,
      remaining,
      qty: String(remaining),
    }
  })
}

export interface ValidationIssue {
  field: string
  message: string
}

export interface ReceiveValidation {
  ok: boolean
  issues: ValidationIssue[]
  message?: string
  items: { receiptItemId: string; qty: number }[]
}

function parseQuantity(value: string): number | null {
  const trimmed = value.trim()
  if (!/^\d{1,6}$/.test(trimmed)) {
    return null
  }
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) ? parsed : null
}

/** Проверка формы приёмки: 0 ≤ qty ≤ осталось принять; хотя бы одна строка > 0. */
export function validateReceiveLines(lines: readonly ReceiveLine[]): ReceiveValidation {
  const issues: ValidationIssue[] = []
  const items: { receiptItemId: string; qty: number }[] = []
  let total = 0

  for (const line of lines) {
    const qty = parseQuantity(line.qty)
    if (qty === null) {
      issues.push({ field: line.receiptItemId, message: 'Количество — целое число ≥ 0' })
      continue
    }
    if (qty > line.remaining) {
      issues.push({ field: line.receiptItemId, message: `Не больше ${line.remaining} (осталось принять)` })
      continue
    }
    if (qty > 0) {
      items.push({ receiptItemId: line.receiptItemId, qty })
      total += qty
    }
  }

  if (issues.length === 0 && total === 0) {
    issues.push({ field: 'total', message: 'Укажите количество хотя бы по одной позиции' })
  }

  return {
    ok: issues.length === 0,
    issues,
    items,
    ...(issues.length > 0 ? { message: issues[0]?.message } : {}),
  }
}

export interface IssueLine {
  orderItemId: string
  brand: string
  article: string
  name: string
  qty: number
  qtyIssued: number
  max: number
  qtyInput: string
}

/** Строки выдачи: по умолчанию выдаём всё невыданное (резерв). */
export function buildIssueLines(items: readonly OrderItemDto[]): IssueLine[] {
  return items
    .map((item) => {
      const max = Math.max(0, item.qty - item.issuedQty)
      return {
        orderItemId: item.id,
        brand: item.brand,
        article: item.article,
        name: item.name,
        qty: item.qty,
        qtyIssued: item.issuedQty,
        max,
        qtyInput: String(max),
      }
    })
    .filter((line) => line.max > 0)
}

export interface QuantityLinesValidation {
  ok: boolean
  issues: ValidationIssue[]
  message?: string
  items: { orderItemId: string; qty: number }[]
}

function validateQuantityLines(
  lines: readonly (IssueLine | ReturnLine)[],
  options: { reason?: string; requireReason?: boolean },
): QuantityLinesValidation {
  const issues: ValidationIssue[] = []
  const items: { orderItemId: string; qty: number }[] = []
  let total = 0

  for (const line of lines) {
    const qty = parseQuantity(line.qtyInput)
    if (qty === null) {
      issues.push({ field: line.orderItemId, message: 'Количество — целое число ≥ 0' })
      continue
    }
    if (qty > line.max) {
      issues.push({ field: line.orderItemId, message: `Не больше ${line.max}` })
      continue
    }
    if (qty > 0) {
      items.push({ orderItemId: line.orderItemId, qty })
      total += qty
    }
  }

  if (issues.length === 0 && total === 0) {
    issues.push({ field: 'total', message: 'Укажите количество хотя бы по одной позиции' })
  }

  if (options.requireReason && (options.reason ?? '').trim().length < 2) {
    issues.push({ field: 'reason', message: 'Укажите причину' })
  }

  return {
    ok: issues.length === 0,
    issues,
    items,
    ...(issues.length > 0 ? { message: issues[0]?.message } : {}),
  }
}

export function validateIssueLines(lines: readonly IssueLine[]): QuantityLinesValidation {
  return validateQuantityLines(lines, {})
}

export interface ReturnLine {
  orderItemId: string
  brand: string
  article: string
  name: string
  issuedQty: number
  returnedQty: number
  max: number
  qtyInput: string
}

/** Строки возврата покупателя: максимум = выдано − уже возвращено. */
export function buildReturnLines(items: readonly OrderItemDto[]): ReturnLine[] {
  return items
    .map((item) => {
      const max = Math.max(0, item.issuedQty - item.returnedQty)
      return {
        orderItemId: item.id,
        brand: item.brand,
        article: item.article,
        name: item.name,
        issuedQty: item.issuedQty,
        returnedQty: item.returnedQty,
        max,
        qtyInput: '0',
      }
    })
    .filter((line) => line.max > 0)
}

export function validateReturnLines(lines: readonly ReturnLine[], reason: string): QuantityLinesValidation {
  return validateQuantityLines(lines, { reason, requireReason: true })
}

// ── подписи ─────────────────────────────────────────────────────────────────

export function formatOrderNumber(number: string): string {
  return `№ ${number}`
}

export function pluralPositions(count: number): string {
  const mod10 = count % 10
  const mod100 = count % 100
  if (mod10 === 1 && mod100 !== 11) return `${count} позиция`
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} позиции`
  return `${count} позиций`
}

export function pluralOrders(count: number): string {
  const mod10 = count % 10
  const mod100 = count % 100
  if (mod10 === 1 && mod100 !== 11) return `${count} заказ`
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} заказа`
  return `${count} заказов`
}
