/**
 * Типизированный клиент заказов/склада (`/api/v1/cart|clients|orders|supplier-orders|warehouse`).
 *
 * Контракт: docs/contracts/orders-warehouse-contract.md. Деньги — целые копейки.
 * Закупка/маржа приходят только с `catalog:price_purchase` (поля физически отсутствуют).
 * Ответы нормализуются терпимо: неизвестные/отсутствующие поля не роняют экран,
 * но и не выдумываются (нет данных — нет суммы).
 */

import { ApiError, apiFetch, describeApiError } from './api'
import {
  asArray,
  asBool,
  asInt,
  asLabel,
  asNonNegativeInt,
  asRecord,
  asString,
  readItems,
  readNested,
} from './parse'

export const ORDER_STATUSES = [
  'draft',
  'confirmed',
  'supplier_ordered',
  'received',
  'ready',
  'issued',
  'cancelled',
] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]

export const SUPPLIER_ORDER_STATUSES = [
  'draft',
  'sent',
  'confirmed',
  'received',
  'cancelled',
  'failed',
  'blocked_external',
] as const
export type SupplierOrderStatus = (typeof SUPPLIER_ORDER_STATUSES)[number]

export const RECEIPT_STATUSES = ['draft', 'partially_received', 'received', 'cancelled'] as const
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number]

export const MOVEMENT_KINDS = [
  'receipt_in',
  'issue_out',
  'return_in',
  'supplier_return_out',
  'reserve',
  'release',
] as const
export type MovementKind = (typeof MOVEMENT_KINDS)[number]

/** Происхождение позиции: `manual` — введена вручную, `supplier` — из предложения поставщика. */
export const ITEM_ORIGINS = ['manual', 'supplier'] as const
export type ItemOrigin = (typeof ITEM_ORIGINS)[number]

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

// ── корзина ─────────────────────────────────────────────────────────────────

export interface CartItemDto {
  id: string
  position: number
  supplierId: string | null
  brand: string
  article: string
  name: string
  qty: number
  retailPriceKopecks: number
  lineRetailKopecks: number
  /** Только с `catalog:price_purchase`; иначе поля нет. */
  purchasePriceKopecks?: number
  marginKopecks?: number
  linePurchaseKopecks?: number
  lineMarginKopecks?: number
  deliveryDays: number
  isOriginal: boolean
  quoteOfferId: string | null
  /** `manual` — позиция введена вручную (без предложения поставщика). */
  origin: ItemOrigin
}

export interface CartTotalsDto {
  itemCount: number
  totalQty: number
  retailTotalKopecks: number
  purchaseTotalKopecks?: number
  marginTotalKopecks?: number
}

export interface CartDto {
  items: CartItemDto[]
  totals: CartTotalsDto
}

export interface CartSnapshotInput {
  supplierId?: string | null
  brand: string
  article: string
  name: string
  retailPriceKopecks: number
  purchasePriceKopecks?: number
  deliveryDays?: number
  isOriginal?: boolean
}

export type AddCartItemInput =
  | { quoteOfferId: string; qty: number }
  | { qty: number; snapshot: CartSnapshotInput }

export interface UpdateCartItemInput {
  qty?: number
  retailPriceKopecks?: number
}

// ── клиенты ─────────────────────────────────────────────────────────────────

export interface ClientDto {
  id: string
  name: string
  phone: string
  email: string | null
  note: string | null
  version: number
}

export interface ClientInput {
  name: string
  phone: string
  email?: string
  note?: string
}

// ── заказы ──────────────────────────────────────────────────────────────────

export interface OrderSummaryDto {
  id: string
  number: string
  clientId: string | null
  clientName: string
  clientPhone: string
  status: OrderStatus
  totalRetailKopecks: number
  totalPurchaseKopecks?: number
  createdAt: string
  updatedAt: string
  version: number
}

export interface OrderItemDto {
  id: string
  position: number
  supplierId: string | null
  brand: string
  article: string
  name: string
  qty: number
  issuedQty: number
  returnedQty: number
  retailPriceKopecks: number
  purchasePriceKopecks?: number
  marginKopecks?: number
  deliveryDays: number
  isOriginal: boolean
  quoteOfferId: string | null
  /** `manual` — позиция введена вручную (без предложения поставщика). */
  origin: ItemOrigin
}

export interface OrderHistoryEntryDto {
  id: string
  fromStatus: OrderStatus | null
  toStatus: OrderStatus
  reason: string | null
  actorName: string | null
  createdAt: string
}

export interface SupplierOrderDto {
  id: string
  supplierId: string
  status: SupplierOrderStatus
  externalOrderId: string | null
  sendMethod: string | null
  errorCode: string | null
  errorMessage: string | null
  missing: string[]
  sentAt: string | null
  createdAt: string
  availableActions: string[]
}

export interface ReceiptItemDto {
  id: string
  orderItemId: string
  qtyExpected: number
  qtyReceived: number
}

export interface OrderReceiptDto {
  id: string
  status: ReceiptStatus
  version: number
  items: ReceiptItemDto[]
}

export interface IssueDto {
  id: string
  number: string
  status: string
  createdAt: string
}

export interface ReturnDto {
  id: string
  number: string
  kind: string
  status: string
  reason: string | null
  amountKopecks?: number
  createdAt: string
}

export interface OrderDetailDto extends OrderSummaryDto {
  client: ClientDto | null
  clientEmail: string | null
  currency: string
  comment: string | null
  cancelReason: string | null
  items: OrderItemDto[]
  supplierOrders: SupplierOrderDto[]
  receipt: OrderReceiptDto | null
  issues: IssueDto[]
  returns: ReturnDto[]
  history: OrderHistoryEntryDto[]
  /** Коды, которые сервер реально разрешает (пересекаем с правами в UI). */
  availableActions: string[]
}

export interface CreateOrderInput {
  clientId: string
  requestId: string
  comment?: string
  /**
   * Выбранные позиции корзины (частичное оформление). Если поле не передано,
   * backend оформляет всю корзину; явный пустой список отклоняется валидацией
   * `min(1)`, а не трактуется как «все позиции».
   */
  cartItemIds?: string[]
}

export interface ChangeOrderStatusInput {
  to: OrderStatus
  reason?: string
  expectedVersion: number
}

// ── склад ───────────────────────────────────────────────────────────────────

export interface ReceiptSummaryDto {
  id: string
  orderId: string
  orderNumber: string
  clientName: string
  status: ReceiptStatus
  version: number
  itemCount: number
  qtyExpected: number
  qtyReceived: number
  createdAt: string
  updatedAt: string
}

export interface ReceiptLineDto {
  id: string
  orderItemId: string
  brand: string
  article: string
  name: string
  qtyExpected: number
  qtyReceived: number
}

export interface ReceiptDetailDto extends ReceiptSummaryDto {
  items: ReceiptLineDto[]
}

export interface LotDto {
  id: string
  orderId: string
  orderNumber: string
  orderItemId: string
  brand: string
  article: string
  name: string
  warehouseCode: string
  qtyReceived: number
  qtyRemaining: number
  createdAt: string
}

export interface MovementDto {
  id: string
  kind: MovementKind
  qty: number
  warehouseCode: string
  lotId: string | null
  orderId: string | null
  orderNumber: string | null
  orderItemId: string | null
  reason: string | null
  actorName: string | null
  createdAt: string
}

export interface ReceiveInput {
  items: { receiptItemId: string; qty: number }[]
  expectedVersion: number
}

export interface IssueInput {
  items?: { orderItemId: string; qty: number }[]
  /** Только владелец: явная выдача при задолженности (contract 4a). */
  allowDebt?: boolean
  reason?: string
}

export interface ReturnInput {
  items: { orderItemId: string; qty: number }[]
  reason: string
}

export interface SupplierReturnInput extends ReturnInput {
  supplierId: string
}

// ── нормализация ────────────────────────────────────────────────────────────

function invalidResponse(message: string): ApiError {
  return new ApiError({ code: 'INVALID_RESPONSE', message, status: 200 })
}

/**
 * Происхождение позиции. Сервер присылает `origin` срезa 7; если поля нет
 * (старый ответ), вывод делается по `quoteOfferId`: без предложения — вручную.
 */
function readItemOrigin(value: unknown, quoteOfferId: string | null): ItemOrigin {
  if (isOneOf(ITEM_ORIGINS, value)) {
    return value
  }
  return quoteOfferId === null ? 'manual' : 'supplier'
}

function normalizeCartItem(value: unknown, index: number): CartItemDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const brand = record ? asString(record['brand']) : null
  const article = record ? asString(record['article']) : null
  const name = record ? asString(record['name']) : null
  const qty = record ? asNonNegativeInt(record['qty']) : null
  const retail = record ? asNonNegativeInt(record['retailPriceKopecks']) : null

  if (!record || !id || !brand || !article || !name || qty === null || qty < 1 || retail === null) {
    return null
  }

  const purchase = asNonNegativeInt(record['purchasePriceKopecks'])
  const margin = asInt(record['marginKopecks'])
  const quoteOfferId = asString(record['quoteOfferId'])
  const item: CartItemDto = {
    id,
    position: asInt(record['position']) ?? index,
    supplierId: asString(record['supplierId']),
    brand,
    article,
    name,
    qty,
    retailPriceKopecks: retail,
    lineRetailKopecks: asNonNegativeInt(record['lineRetailKopecks']) ?? qty * retail,
    deliveryDays: asNonNegativeInt(record['deliveryDays']) ?? 0,
    isOriginal: asBool(record['isOriginal']),
    quoteOfferId,
    origin: readItemOrigin(record['origin'], quoteOfferId),
  }
  if (purchase !== null) {
    item.purchasePriceKopecks = purchase
    item.linePurchaseKopecks = asNonNegativeInt(record['linePurchaseKopecks']) ?? qty * purchase
  }
  if (margin !== null) {
    item.marginKopecks = margin
    item.lineMarginKopecks = asInt(record['lineMarginKopecks']) ?? qty * margin
  }
  return item
}

function normalizeCartTotals(value: unknown, items: readonly CartItemDto[]): CartTotalsDto {
  const record = asRecord(value)
  const itemCount = (record ? asNonNegativeInt(record['itemCount']) : null) ?? items.length
  const totalQty =
    (record ? asNonNegativeInt(record['totalQty']) : null) ?? items.reduce((sum, item) => sum + item.qty, 0)
  const retailTotalKopecks =
    (record ? asNonNegativeInt(record['retailTotalKopecks']) : null) ??
    items.reduce((sum, item) => sum + item.lineRetailKopecks, 0)

  const totals: CartTotalsDto = { itemCount, totalQty, retailTotalKopecks }

  const serverPurchase = record ? asNonNegativeInt(record['purchaseTotalKopecks']) : null
  if (serverPurchase !== null) {
    totals.purchaseTotalKopecks = serverPurchase
  } else if (items.length > 0 && items.every((item) => item.linePurchaseKopecks !== undefined)) {
    totals.purchaseTotalKopecks = items.reduce((sum, item) => sum + (item.linePurchaseKopecks ?? 0), 0)
  }

  const serverMargin = record ? asInt(record['marginTotalKopecks']) : null
  if (serverMargin !== null) {
    totals.marginTotalKopecks = serverMargin
  } else if (items.length > 0 && items.every((item) => item.lineMarginKopecks !== undefined)) {
    totals.marginTotalKopecks = items.reduce((sum, item) => sum + (item.lineMarginKopecks ?? 0), 0)
  }

  return totals
}

export function normalizeCart(payload: unknown): CartDto {
  const record = asRecord(payload)
  if (!record || !Array.isArray(record['items'])) {
    throw invalidResponse('Сервер вернул неожиданный ответ корзины. Обновите страницу.')
  }
  const items = asArray(record['items'])
    .map((item, index) => normalizeCartItem(item, index))
    .filter((item): item is CartItemDto => item !== null)
    .sort((left, right) => left.position - right.position)
  return { items, totals: normalizeCartTotals(record['totals'], items) }
}

function normalizeClient(value: unknown): ClientDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const name = record ? asString(record['name']) : null
  if (!record || !id || !name) {
    return null
  }
  const phone = asString(record['phone'])
  return {
    id,
    name,
    phone: phone ?? '',
    email: asString(record['email']),
    note: asString(record['note']),
    version: asInt(record['version']) ?? 0,
  }
}

function normalizeOrderStatus(value: unknown): OrderStatus {
  return isOneOf(ORDER_STATUSES, value) ? value : 'draft'
}

function normalizeSupplierOrderStatus(value: unknown): SupplierOrderStatus {
  return isOneOf(SUPPLIER_ORDER_STATUSES, value) ? value : 'blocked_external'
}

function normalizeOrderSummary(value: unknown): OrderSummaryDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const number = record ? asLabel(record['number']) : null
  if (!record || !id || !number) {
    return null
  }
  const summary: OrderSummaryDto = {
    id,
    number,
    clientId: asString(record['clientId']),
    clientName: asString(record['clientName']) ?? '',
    clientPhone: asString(record['clientPhone']) ?? '',
    status: normalizeOrderStatus(record['status']),
    totalRetailKopecks: asNonNegativeInt(record['totalRetailKopecks']) ?? 0,
    createdAt: asString(record['createdAt']) ?? '',
    updatedAt: asString(record['updatedAt']) ?? '',
    version: asInt(record['version']) ?? 0,
  }
  const purchaseTotal = asNonNegativeInt(record['totalPurchaseKopecks'])
  if (purchaseTotal !== null) {
    summary.totalPurchaseKopecks = purchaseTotal
  }
  return summary
}

function normalizeOrderItem(value: unknown, index: number): OrderItemDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const brand = record ? asString(record['brand']) : null
  const article = record ? asString(record['article']) : null
  const name = record ? asString(record['name']) : null
  const qty = record ? asNonNegativeInt(record['qty']) : null
  const retail = record ? asNonNegativeInt(record['retailPriceKopecks']) : null
  if (!record || !id || !brand || !article || !name || qty === null || retail === null) {
    return null
  }
  const quoteOfferId = asString(record['quoteOfferId'])
  const item: OrderItemDto = {
    id,
    position: asInt(record['position']) ?? index,
    supplierId: asString(record['supplierId']),
    brand,
    article,
    name,
    qty,
    issuedQty: asNonNegativeInt(record['issuedQty']) ?? 0,
    returnedQty: asNonNegativeInt(record['returnedQty']) ?? 0,
    retailPriceKopecks: retail,
    deliveryDays: asNonNegativeInt(record['deliveryDays']) ?? 0,
    isOriginal: asBool(record['isOriginal']),
    quoteOfferId,
    origin: readItemOrigin(record['origin'], quoteOfferId),
  }
  const purchase = asNonNegativeInt(record['purchasePriceKopecks'])
  if (purchase !== null) item.purchasePriceKopecks = purchase
  const margin = asInt(record['marginKopecks'])
  if (margin !== null) item.marginKopecks = margin
  return item
}

function normalizeHistoryEntry(value: unknown): OrderHistoryEntryDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const toStatus = record ? record['toStatus'] : null
  if (!record || !id || !isOneOf(ORDER_STATUSES, toStatus)) {
    return null
  }
  const actor = asRecord(record['actor'])
  return {
    id,
    fromStatus: isOneOf(ORDER_STATUSES, record['fromStatus']) ? record['fromStatus'] : null,
    toStatus,
    reason: asString(record['reason']),
    actorName: actor ? asString(actor['name']) : asString(record['actorName']),
    createdAt: asString(record['createdAt']) ?? '',
  }
}

function normalizeSupplierOrder(value: unknown): SupplierOrderDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const supplierId = record ? asString(record['supplierId']) : null
  if (!record || !id || !supplierId) {
    return null
  }
  return {
    id,
    supplierId,
    status: normalizeSupplierOrderStatus(record['status']),
    externalOrderId: asString(record['externalOrderId']),
    sendMethod: asString(record['sendMethod']),
    errorCode: asString(record['errorCode']),
    errorMessage: asString(record['errorMessage']),
    missing: asArray(record['missing'])
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
    sentAt: asString(record['sentAt']),
    createdAt: asString(record['createdAt']) ?? '',
    availableActions: asArray(record['availableActions'])
      .filter((entry): entry is string => typeof entry === 'string'),
  }
}

function normalizeReceiptItem(value: unknown): ReceiptItemDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const orderItemId = record ? asString(record['orderItemId']) : null
  if (!record || !id || !orderItemId) {
    return null
  }
  return {
    id,
    orderItemId,
    qtyExpected: asNonNegativeInt(record['qtyExpected']) ?? 0,
    qtyReceived: asNonNegativeInt(record['qtyReceived']) ?? 0,
  }
}

function normalizeReceipt(value: unknown): OrderReceiptDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    return null
  }
  const status = isOneOf(RECEIPT_STATUSES, record['status']) ? record['status'] : 'draft'
  return {
    id,
    status,
    version: asInt(record['version']) ?? 0,
    items: asArray(record['items'])
      .map(normalizeReceiptItem)
      .filter((item): item is ReceiptItemDto => item !== null),
  }
}

function normalizeIssue(value: unknown): IssueDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    return null
  }
  return {
    id,
    number: asLabel(record['number']) ?? '—',
    status: asString(record['status']) ?? 'issued',
    createdAt: asString(record['createdAt']) ?? '',
  }
}

function normalizeReturn(value: unknown): ReturnDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    return null
  }
  const result: ReturnDto = {
    id,
    number: asLabel(record['number']) ?? '—',
    kind: asString(record['kind']) ?? 'customer',
    status: asString(record['status']) ?? 'completed',
    reason: asString(record['reason']),
    createdAt: asString(record['createdAt']) ?? '',
  }
  const amount = asNonNegativeInt(record['amountKopecks'])
  if (amount !== null) result.amountKopecks = amount
  return result
}

export function normalizeOrderDetail(payload: unknown): OrderDetailDto {
  const summary = normalizeOrderSummary(payload)
  const record = asRecord(payload)
  if (!summary || !record) {
    throw invalidResponse('Сервер вернул неожиданный ответ заказа. Обновите страницу.')
  }

  return {
    ...summary,
    client: normalizeClient(record['client']),
    clientEmail: asString(record['clientEmail']),
    currency: asString(record['currency']) ?? 'RUB',
    comment: asString(record['comment']),
    cancelReason: asString(record['cancelReason']),
    items: asArray(record['items'])
      .map(normalizeOrderItem)
      .filter((item): item is OrderItemDto => item !== null),
    supplierOrders: asArray(record['supplierOrders'])
      .map(normalizeSupplierOrder)
      .filter((item): item is SupplierOrderDto => item !== null),
    receipt: normalizeReceipt(record['receipt']),
    issues: asArray(record['issues'])
      .map(normalizeIssue)
      .filter((item): item is IssueDto => item !== null),
    returns: asArray(record['returns'])
      .map(normalizeReturn)
      .filter((item): item is ReturnDto => item !== null),
    history: asArray(record['history'])
      .map(normalizeHistoryEntry)
      .filter((item): item is OrderHistoryEntryDto => item !== null),
    availableActions: asArray(record['availableActions'])
      .filter((entry): entry is string => typeof entry === 'string'),
  }
}

function normalizeReceiptSummary(value: unknown): ReceiptSummaryDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    return null
  }
  return {
    id,
    orderId: asString(record['orderId']) ?? '',
    orderNumber: asLabel(record['orderNumber']) ?? '—',
    clientName: asString(record['clientName']) ?? '',
    status: isOneOf(RECEIPT_STATUSES, record['status']) ? record['status'] : 'draft',
    version: asInt(record['version']) ?? 0,
    itemCount: asNonNegativeInt(record['itemCount']) ?? 0,
    qtyExpected: asNonNegativeInt(record['qtyExpected']) ?? 0,
    qtyReceived: asNonNegativeInt(record['qtyReceived']) ?? 0,
    createdAt: asString(record['createdAt']) ?? '',
    updatedAt: asString(record['updatedAt']) ?? '',
  }
}

function normalizeReceiptLine(value: unknown): ReceiptLineDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  const orderItemId = record ? asString(record['orderItemId']) : null
  if (!record || !id || !orderItemId) {
    return null
  }
  return {
    id,
    orderItemId,
    brand: asString(record['brand']) ?? '',
    article: asString(record['article']) ?? '',
    name: asString(record['name']) ?? '',
    qtyExpected: asNonNegativeInt(record['qtyExpected']) ?? 0,
    qtyReceived: asNonNegativeInt(record['qtyReceived']) ?? 0,
  }
}

function normalizeLot(value: unknown): LotDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    return null
  }
  return {
    id,
    orderId: asString(record['orderId']) ?? '',
    orderNumber: asLabel(record['orderNumber']) ?? '—',
    orderItemId: asString(record['orderItemId']) ?? '',
    brand: asString(record['brand']) ?? '',
    article: asString(record['article']) ?? '',
    name: asString(record['name']) ?? '',
    warehouseCode: asString(record['warehouseCode']) ?? 'transit',
    qtyReceived: asNonNegativeInt(record['qtyReceived']) ?? 0,
    qtyRemaining: asNonNegativeInt(record['qtyRemaining']) ?? 0,
    createdAt: asString(record['createdAt']) ?? '',
  }
}

function normalizeMovement(value: unknown): MovementDto | null {
  const record = asRecord(value)
  const id = record ? asString(record['id']) : null
  if (!record || !id) {
    return null
  }
  const actor = asRecord(record['actor'])
  return {
    id,
    kind: isOneOf(MOVEMENT_KINDS, record['kind']) ? record['kind'] : 'reserve',
    qty: asInt(record['qty']) ?? 0,
    warehouseCode: asString(record['warehouseCode']) ?? 'transit',
    lotId: asString(record['lotId']),
    orderId: asString(record['orderId']),
    orderNumber: asLabel(record['orderNumber']),
    orderItemId: asString(record['orderItemId']),
    reason: asString(record['reason']),
    actorName: actor ? asString(actor['name']) : asString(record['actorName']),
    createdAt: asString(record['createdAt']) ?? '',
  }
}

/** Ответ может быть OrderDetail напрямую или `{ order, receipt }`. */
function normalizeMaybeOrder(payload: unknown): OrderDetailDto | null {
  const record = asRecord(payload)
  if (!record) {
    return null
  }
  const nested = asRecord(record['order'])
  const candidate = nested ?? record
  if (!asString(candidate['id']) || !asLabel(candidate['number'])) {
    return null
  }
  try {
    return normalizeOrderDetail(candidate)
  } catch {
    return null
  }
}

// ── запросы ─────────────────────────────────────────────────────────────────

export async function getCart(): Promise<CartDto> {
  return normalizeCart(await apiFetch<unknown>('/cart'))
}

export async function addCartItem(input: AddCartItemInput): Promise<CartDto> {
  return normalizeCart(await apiFetch<unknown>('/cart/items', { method: 'POST', json: input }))
}

export async function updateCartItem(id: string, patch: UpdateCartItemInput): Promise<CartDto> {
  return normalizeCart(await apiFetch<unknown>(`/cart/items/${encodeURIComponent(id)}`, { method: 'PATCH', json: patch }))
}

export async function removeCartItem(id: string): Promise<void> {
  await apiFetch<unknown>(`/cart/items/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function clearCart(): Promise<void> {
  await apiFetch<unknown>('/cart/clear', { method: 'POST' })
}

export async function searchClients(search: string, limit = 20): Promise<ClientDto[]> {
  const params = new URLSearchParams()
  if (search.trim().length > 0) params.set('search', search.trim())
  params.set('limit', String(Math.min(50, Math.max(1, Math.trunc(limit)))))
  const payload = await apiFetch<unknown>(`/clients?${params.toString()}`)
  return readItems(payload)
    .map(normalizeClient)
    .filter((client): client is ClientDto => client !== null)
}

export async function createClient(input: ClientInput): Promise<ClientDto> {
  const payload = await apiFetch<unknown>('/clients', { method: 'POST', json: input })
  const client = normalizeClient(readNested(payload, 'client'))
  if (!client) {
    throw invalidResponse('Сервер вернул неожиданный ответ клиента.')
  }
  return client
}

export async function getClient(id: string): Promise<ClientDto> {
  const payload = await apiFetch<unknown>(`/clients/${encodeURIComponent(id)}`)
  const client = normalizeClient(readNested(payload, 'client'))
  if (!client) {
    throw invalidResponse('Сервер вернул неожиданный ответ клиента.')
  }
  return client
}

export async function updateClient(id: string, input: ClientInput & { expectedVersion?: number }): Promise<ClientDto> {
  const payload = await apiFetch<unknown>(`/clients/${encodeURIComponent(id)}`, { method: 'PATCH', json: input })
  const client = normalizeClient(readNested(payload, 'client'))
  if (!client) {
    throw invalidResponse('Сервер вернул неожиданный ответ клиента.')
  }
  return client
}

export interface OrderListParams {
  status?: OrderStatus
  search?: string
  limit?: number
}

export async function listOrders(params: OrderListParams = {}): Promise<OrderSummaryDto[]> {
  const query = new URLSearchParams()
  if (params.status) query.set('status', params.status)
  if (params.search?.trim()) query.set('search', params.search.trim())
  query.set('limit', String(Math.min(50, Math.max(1, Math.trunc(params.limit ?? 20)))))
  const payload = await apiFetch<unknown>(`/orders?${query.toString()}`)
  return readItems(payload)
    .map(normalizeOrderSummary)
    .filter((order): order is OrderSummaryDto => order !== null)
}

export async function createOrder(input: CreateOrderInput): Promise<OrderDetailDto> {
  return normalizeOrderDetail(
    await apiFetch<unknown>('/orders', {
      method: 'POST',
      json: {
        clientId: input.clientId,
        requestId: input.requestId,
        ...(input.comment ? { comment: input.comment } : {}),
        ...(input.cartItemIds === undefined ? {} : { cartItemIds: input.cartItemIds }),
      },
    }),
  )
}

export async function getOrder(id: string): Promise<OrderDetailDto> {
  return normalizeOrderDetail(await apiFetch<unknown>(`/orders/${encodeURIComponent(id)}`))
}

export async function changeOrderStatus(id: string, input: ChangeOrderStatusInput): Promise<OrderDetailDto> {
  return normalizeOrderDetail(
    await apiFetch<unknown>(`/orders/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      json: { to: input.to, ...(input.reason ? { reason: input.reason } : {}), expectedVersion: input.expectedVersion },
    }),
  )
}

export async function cancelOrder(id: string, reason: string, expectedVersion: number): Promise<OrderDetailDto> {
  return normalizeOrderDetail(
    await apiFetch<unknown>(`/orders/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      json: { reason, expectedVersion },
    }),
  )
}

/** PATCH /orders/:id/items/:itemId — количество и/или розница до оплаты и приёмки. */
export async function updateOrderItem(
  orderId: string,
  itemId: string,
  input: { qty?: number; retailPriceKopecks?: number; expectedVersion: number; reason?: string },
): Promise<OrderDetailDto> {
  return normalizeOrderDetail(
    await apiFetch<unknown>(
      `/orders/${encodeURIComponent(orderId)}/items/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        json: {
          ...(input.qty === undefined ? {} : { qty: input.qty }),
          ...(input.retailPriceKopecks === undefined ? {} : { retailPriceKopecks: input.retailPriceKopecks }),
          expectedVersion: input.expectedVersion,
          ...(input.reason ? { reason: input.reason } : {}),
        },
      },
    ),
  )
}

/** Ручная позиция в существующем заказе. */
export interface OrderLineInput {
  brand: string
  article: string
  name: string
  qty: number
  retailPriceKopecks: number
  purchasePriceKopecks?: number
  deliveryDays?: number
  isOriginal?: boolean
}

/** POST /orders/:id/items — добавить позицию в заказ до приёмки. */
export async function addOrderItem(
  orderId: string,
  input: { item: OrderLineInput; expectedVersion: number },
): Promise<OrderDetailDto> {
  return normalizeOrderDetail(
    await apiFetch<unknown>(`/orders/${encodeURIComponent(orderId)}/items`, {
      method: 'POST',
      json: { item: input.item, expectedVersion: input.expectedVersion },
    }),
  )
}

/** DELETE /orders/:id/items/:itemId — убрать позицию (последнюю удалить нельзя). */
export async function removeOrderItem(
  orderId: string,
  itemId: string,
  expectedVersion: number,
): Promise<OrderDetailDto> {
  return normalizeOrderDetail(
    await apiFetch<unknown>(
      `/orders/${encodeURIComponent(orderId)}/items/${encodeURIComponent(itemId)}?expectedVersion=${encodeURIComponent(String(expectedVersion))}`,
      { method: 'DELETE' },
    ),
  )
}

export async function listSupplierOrders(status?: SupplierOrderStatus): Promise<SupplierOrderDto[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : ''
  const payload = await apiFetch<unknown>(`/supplier-orders${query}`)
  return readItems(payload)
    .map(normalizeSupplierOrder)
    .filter((order): order is SupplierOrderDto => order !== null)
}

export async function createSupplierOrder(
  orderId: string,
  input: {
    supplierId: string
    orderItemIds?: string[]
    items?: SupplierOrderItemPayload[]
    params?: SupplierOrderParamsPayload
  },
): Promise<SupplierOrderDto> {
  const payload = await apiFetch<unknown>(`/orders/${encodeURIComponent(orderId)}/supplier-orders`, {
    method: 'POST',
    json: input,
  })
  const candidate = readNested(payload, 'supplierOrder')
  const supplierOrder = normalizeSupplierOrder(candidate)
  if (!supplierOrder) {
    throw invalidResponse('Сервер вернул неожиданный ответ заказа поставщику.')
  }
  return supplierOrder
}

export type SupplierOrderSendResult = SupplierOrderDto

export async function sendSupplierOrder(id: string): Promise<SupplierOrderSendResult> {
  const payload = await apiFetch<unknown>(`/supplier-orders/${encodeURIComponent(id)}/send`, { method: 'POST' })
  const supplierOrder = normalizeSupplierOrder(readNested(payload, 'supplierOrder'))
  if (!supplierOrder) {
    throw invalidResponse('Сервер вернул неожиданный ответ отправки закупки.')
  }
  return supplierOrder
}

export async function markSupplierOrderSent(id: string, note: string): Promise<SupplierOrderDto> {
  const payload = await apiFetch<unknown>(`/supplier-orders/${encodeURIComponent(id)}/mark-sent`, {
    method: 'POST',
    json: { method: 'manual', note },
  })
  const supplierOrder = normalizeSupplierOrder(readNested(payload, 'supplierOrder'))
  if (!supplierOrder) {
    throw invalidResponse('Сервер вернул неожиданный ответ отметки отправки.')
  }
  return supplierOrder
}

export async function listReceipts(status?: ReceiptStatus): Promise<ReceiptSummaryDto[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : ''
  const payload = await apiFetch<unknown>(`/warehouse/receipts${query}`)
  return readItems(payload)
    .map(normalizeReceiptSummary)
    .filter((receipt): receipt is ReceiptSummaryDto => receipt !== null)
}

export async function getReceipt(id: string): Promise<ReceiptDetailDto> {
  const payload = await apiFetch<unknown>(`/warehouse/receipts/${encodeURIComponent(id)}`)
  const record = asRecord(payload)
  const summary = normalizeReceiptSummary(record)
  if (!summary) {
    throw invalidResponse('Сервер вернул неожиданный ответ приёмки.')
  }
  return {
    ...summary,
    items: record
      ? asArray(record['items'])
          .map(normalizeReceiptLine)
          .filter((line): line is ReceiptLineDto => line !== null)
      : [],
  }
}

export async function receiveReceipt(id: string, input: ReceiveInput): Promise<void> {
  await apiFetch<unknown>(`/warehouse/receipts/${encodeURIComponent(id)}/receive`, {
    method: 'POST',
    json: input,
  })
}

export async function listLots(): Promise<LotDto[]> {
  const payload = await apiFetch<unknown>('/warehouse/lots')
  return readItems(payload)
    .map(normalizeLot)
    .filter((lot): lot is LotDto => lot !== null)
}

export async function listMovements(limit = 50): Promise<MovementDto[]> {
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit)))
  const payload = await apiFetch<unknown>(`/warehouse/movements?limit=${safeLimit}`)
  return readItems(payload)
    .map(normalizeMovement)
    .filter((movement): movement is MovementDto => movement !== null)
}

export async function issueOrder(orderId: string, input: IssueInput = {}): Promise<OrderDetailDto | null> {
  const payload = await apiFetch<unknown>(`/orders/${encodeURIComponent(orderId)}/issue`, {
    method: 'POST',
    json: {
      ...(input.items ? { items: input.items } : {}),
      ...(input.allowDebt ? { allowDebt: true } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    },
  })
  return normalizeMaybeOrder(payload)
}

export async function listIssues(orderId: string): Promise<IssueDto[]> {
  const payload = await apiFetch<unknown>(`/orders/${encodeURIComponent(orderId)}/issues`)
  return readItems(payload)
    .map(normalizeIssue)
    .filter((issue): issue is IssueDto => issue !== null)
}

export async function createCustomerReturn(orderId: string, input: ReturnInput): Promise<OrderDetailDto | null> {
  const payload = await apiFetch<unknown>(`/orders/${encodeURIComponent(orderId)}/returns`, {
    method: 'POST',
    json: input,
  })
  return normalizeMaybeOrder(payload)
}

export async function createSupplierReturn(orderId: string, input: SupplierReturnInput): Promise<OrderDetailDto | null> {
  const payload = await apiFetch<unknown>(`/orders/${encodeURIComponent(orderId)}/supplier-returns`, {
    method: 'POST',
    json: input,
  })
  return normalizeMaybeOrder(payload)
}

// ── ошибки ──────────────────────────────────────────────────────────────────

export function apiErrorCode(error: unknown): string | null {
  return error instanceof ApiError ? error.code : null
}

/** 409 из-за несовпадения version: UI предлагает обновить данные, а не повторять вслепую. */
export function isVersionConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.code === 'VERSION_CONFLICT'
}

/** Тот же requestId, но другой состав: нужен новый requestId. */
export function isRequestIdConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.code === 'REQUEST_ID_CONFLICT'
}

const ORDER_ERROR_HINTS: Record<string, string> = {
  VERSION_CONFLICT: 'Данные устарели: заказ уже изменили. Обновите данные и повторите действие.',
  INVALID_TRANSITION: 'Этот переход статуса сейчас недоступен.',
  REQUEST_ID_CONFLICT: 'С этим ключом уже создан заказ другого состава. Оформите заказ заново.',
  CART_EMPTY: 'Корзина пуста — добавьте позиции перед оформлением.',
  DUPLICATE_SUPPLIER_ORDER: 'Активный заказ этому поставщику уже создан.',
  QTY_EXCEEDS_EXPECTED: 'Нельзя принять больше ожидаемого количества.',
  QTY_EXCEEDS_RESERVED: 'Нельзя выдать больше зарезервированного количества.',
  QTY_EXCEEDS_ISSUED: 'Нельзя вернуть больше выданного количества.',
  QTY_EXCEEDS_REMAINING: 'Нельзя вернуть больше остатка партии.',
  NOT_SUPPORTED: 'Поставщик не поддерживает отправку через API — отметьте отправку вручную.',
}

/** Человеческое описание ошибки заказов/склада (с подсказками по кодам 409). */
export function describeOrderError(error: unknown): string {
  if (error instanceof ApiError) {
    return ORDER_ERROR_HINTS[error.code] ?? error.message
  }
  return describeApiError(error)
}

/** Окно заказа поставщику: справочники и возможности, полученные из API поставщика. */
export interface SupplierOrderOption {
  id: string
  title: string
}

export interface SupplierOrderAddress extends SupplierOrderOption {
  deliveryIds: string[]
}

export interface SupplierOrderPreflight {
  supplierId: string
  title: string
  status: 'ready' | 'blocked_external' | 'error'
  reason?: string
  code?: string
  orderVersion?: 1 | 2
  observedExternalOrderIds?: string[]
  existingDraft?: { id: string; items: Array<{ orderItemId: string; qty: number }> }
  accountScope?: string
  missing?: string[]
  currency: string
  capabilities: {
    submitOrder: boolean
    checkOrder: boolean
    partialDelivery: boolean
    lineComments: boolean
    paymentMethods: boolean
  }
  paymentMethods: SupplierOrderOption[]
  deliveryMethods: SupplierOrderOption[]
  addresses: SupplierOrderAddress[]
  shipmentOffices?: SupplierOrderOption[]
  shipmentDates?: SupplierOrderOption[]
  organizations: SupplierOrderOption[]
  warnings: string[]
  positions: Array<{
    orderItemId: string
    brand: string
    article: string
    name: string
    qty: number
    purchasePriceKopecks: number | null
    verifiedOffer?: { unitPriceKopecks: number; availableQty: number; deliveryDays: number }
  }>
  contact: { name: string; phone: string } | null
}

export interface SupplierOrderItemPayload {
  orderItemId: string
  qty: number
  comment?: string
}

export interface SupplierOrderParamsPayload {
  paymentMethodId?: string
  deliveryMethodId?: string
  addressId?: string
  organizationId?: string
  shipmentOfficeId?: string
  shipmentDate?: string
  accountScope?: string
  partialDelivery?: boolean
  contactName: string
  contactPhone: string
  comment?: string
}

export async function getSupplierOrderPreflight(
  orderId: string,
  supplierId: string,
  addressId?: string,
): Promise<SupplierOrderPreflight> {
  const query = new URLSearchParams({ supplierId })
  if (supplierId === 'megaros' && addressId) query.set('addressId', addressId)
  const payload = await apiFetch<SupplierOrderPreflight>(
    `/orders/${encodeURIComponent(orderId)}/supplier-orders/preflight?${query}`,
  )
  return payload
}

export async function saveSupplierOrderContact(input: {
  name: string
  phone: string
}): Promise<{ name: string; phone: string }> {
  const payload = await apiFetch<unknown>('/settings/supplier-order-contact', {
    method: 'PUT',
    json: input,
  })
  const record = readNested(payload, 'contact')
  const name = typeof (record as Record<string, unknown> | null)?.['name'] === 'string'
    ? ((record as Record<string, unknown>)['name'] as string)
    : input.name
  const phone = typeof (record as Record<string, unknown> | null)?.['phone'] === 'string'
    ? ((record as Record<string, unknown>)['phone'] as string)
    : input.phone
  return { name, phone }
}

/** Отправка через API: ответ — честный статус операции, без «красивого» DTO. */
export interface MegarosDraftOverride {
  items: SupplierOrderItemPayload[]
  params: SupplierOrderParamsPayload
}

export async function sendSupplierOrderRaw(id: string, override?: MegarosDraftOverride): Promise<{ status: string; errorCode?: string; errorMessage?: string }> {
  const payload = await apiFetch<Record<string, unknown>>(`/supplier-orders/${encodeURIComponent(id)}/send`, {
    method: 'POST',
    ...(override ? { json: override } : {}),
  })
  const status = typeof payload['status'] === 'string' ? payload['status'] : 'unknown'
  const errorMessage = typeof payload['errorMessage'] === 'string' ? payload['errorMessage'] : undefined
  const errorCode = typeof payload['errorCode'] === 'string' ? payload['errorCode'] : undefined
  return { status, ...(errorMessage === undefined ? {} : { errorMessage }), ...(errorCode === undefined ? {} : { errorCode }) }
}
