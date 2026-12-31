/**
 * Константы заказов, закупок и склада (срез 3).
 * Источник истины: docs/contracts/orders-warehouse-contract.md.
 */

/** Статусы заказа: draft → confirmed → supplier_ordered → received → ready → issued; cancelled. */
export const ORDER_STATUSES = [
  'draft',
  'confirmed',
  'supplier_ordered',
  'received',
  'ready',
  'issued',
  'cancelled',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Допустимые переходы, которые выполняются явными действиями API. */
export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  draft: ['confirmed', 'cancelled'],
  confirmed: ['supplier_ordered', 'cancelled'],
  supplier_ordered: ['received', 'cancelled'],
  received: ['ready'],
  ready: ['issued'],
  issued: [],
  cancelled: [],
};

/** Статусы заказа поставщику. */
export const SUPPLIER_ORDER_STATUSES = [
  'draft',
  'sent',
  'confirmed',
  'received',
  'cancelled',
  'failed',
  'blocked_external',
] as const;

export type SupplierOrderStatus = (typeof SUPPLIER_ORDER_STATUSES)[number];

/** «Активные» статусы, дубль которых для (order_id, supplier_id) запрещён. */
export const SUPPLIER_ORDER_ACTIVE_STATUSES = ['draft', 'sent', 'confirmed', 'blocked_external'] as const;

/** Статусы приёмки. */
export const RECEIPT_STATUSES = ['draft', 'partially_received', 'received', 'cancelled'] as const;

export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

/** Статусы резерва. */
export const RESERVATION_STATUSES = ['active', 'released', 'consumed'] as const;

export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** Виды движений склада (append-only). */
export const MOVEMENT_KINDS = [
  'receipt_in',
  'issue_out',
  'return_in',
  'supplier_return_out',
  'reserve',
  'release',
] as const;

export type MovementKind = (typeof MOVEMENT_KINDS)[number];

/** Виды возвратов. */
export const RETURN_KINDS = ['customer', 'supplier'] as const;

export type ReturnKind = (typeof RETURN_KINDS)[number];

/** Статусы выдачи/возврата (создаются сразу в конечном статусе). */
export const ISSUE_STATUSES = ['issued'] as const;
export const RETURN_STATUSES = ['completed'] as const;

export function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === 'string' && (ORDER_STATUSES as readonly string[]).includes(value);
}

export function isSupplierOrderStatus(value: unknown): value is SupplierOrderStatus {
  return typeof value === 'string' && (SUPPLIER_ORDER_STATUSES as readonly string[]).includes(value);
}

export function isReceiptStatus(value: unknown): value is ReceiptStatus {
  return typeof value === 'string' && (RECEIPT_STATUSES as readonly string[]).includes(value);
}

export function isMovementKind(value: unknown): value is MovementKind {
  return typeof value === 'string' && (MOVEMENT_KINDS as readonly string[]).includes(value);
}

export function isReturnKind(value: unknown): value is ReturnKind {
  return typeof value === 'string' && (RETURN_KINDS as readonly string[]).includes(value);
}
