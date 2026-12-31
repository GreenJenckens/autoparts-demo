import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { orderItems, orders } from './orders.js';
import { users } from './users.js';

/** Приёмка заказа: одна на заказ; позиции — из order_items. */
export const receipts = pgTable(
  'receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('draft'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('receipts_order_uq').on(table.orderId),
    index('receipts_company_status_idx').on(table.companyId, table.status),
    check(
      'receipts_status_check',
      sql`${table.status} in ('draft', 'partially_received', 'received', 'cancelled')`,
    ),
    check('receipts_version_check', sql`${table.version} >= 1`),
  ],
);

export type Receipt = typeof receipts.$inferSelect;
export type NewReceipt = typeof receipts.$inferInsert;

export const receiptItems = pgTable(
  'receipt_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    receiptId: uuid('receipt_id')
      .notNull()
      .references(() => receipts.id, { onDelete: 'cascade' }),
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'cascade' }),
    qtyExpected: integer('qty_expected').notNull(),
    qtyReceived: integer('qty_received').notNull().default(0),
    purchasePriceKopecks: bigint('purchase_price_kopecks', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('receipt_items_receipt_order_item_uq').on(table.receiptId, table.orderItemId),
    check('receipt_items_qty_expected_check', sql`${table.qtyExpected} > 0`),
    check(
      'receipt_items_qty_received_check',
      sql`${table.qtyReceived} >= 0 and ${table.qtyReceived} <= ${table.qtyExpected}`,
    ),
    check('receipt_items_purchase_check', sql`${table.purchasePriceKopecks} >= 0`),
  ],
);

export type ReceiptItem = typeof receiptItems.$inferSelect;
export type NewReceiptItem = typeof receiptItems.$inferInsert;

/** Партия транзитного склада: остаток не может быть отрицательным. */
export const lots = pgTable(
  'lots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    receiptItemId: uuid('receipt_item_id')
      .notNull()
      .references(() => receiptItems.id, { onDelete: 'cascade' }),
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'cascade' }),
    warehouseCode: text('warehouse_code').notNull().default('transit'),
    qtyReceived: integer('qty_received').notNull(),
    qtyRemaining: integer('qty_remaining').notNull(),
    purchasePriceKopecks: bigint('purchase_price_kopecks', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('lots_company_remaining_idx')
      .on(table.companyId, table.qtyRemaining)
      .where(sql`${table.qtyRemaining} > 0`),
    index('lots_order_item_idx').on(table.orderItemId),
    check('lots_qty_received_check', sql`${table.qtyReceived} >= 0`),
    check(
      'lots_qty_remaining_check',
      sql`${table.qtyRemaining} >= 0 and ${table.qtyRemaining} <= ${table.qtyReceived}`,
    ),
    check('lots_purchase_check', sql`${table.purchasePriceKopecks} >= 0`),
  ],
);

export type Lot = typeof lots.$inferSelect;
export type NewLot = typeof lots.$inferInsert;

/** Резерв под позицию заказа: резерв = принятому количеству. */
export const reservations = pgTable(
  'reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'cascade' }),
    lotId: uuid('lot_id')
      .notNull()
      .references(() => lots.id, { onDelete: 'cascade' }),
    qty: integer('qty').notNull(),
    status: text('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('reservations_order_item_idx').on(table.orderItemId),
    index('reservations_company_status_idx').on(table.companyId, table.status),
    check('reservations_qty_check', sql`${table.qty} > 0`),
    check('reservations_status_check', sql`${table.status} in ('active', 'released', 'consumed')`),
  ],
);

export type Reservation = typeof reservations.$inferSelect;
export type NewReservation = typeof reservations.$inferInsert;

/** Append-only движения склада: знак qty определяется видом. */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    lotId: uuid('lot_id').references(() => lots.id, { onDelete: 'set null' }),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    orderItemId: uuid('order_item_id').references(() => orderItems.id, { onDelete: 'set null' }),
    qty: integer('qty').notNull(),
    warehouseCode: text('warehouse_code').notNull().default('transit'),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('stock_movements_company_created_idx').on(table.companyId, table.createdAt),
    check(
      'stock_movements_kind_check',
      sql`${table.kind} in ('receipt_in', 'issue_out', 'return_in', 'supplier_return_out', 'reserve', 'release')`,
    ),
    check('stock_movements_qty_not_zero_check', sql`${table.qty} <> 0`),
  ],
);

export type StockMovement = typeof stockMovements.$inferSelect;
export type NewStockMovement = typeof stockMovements.$inferInsert;
