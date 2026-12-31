import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { clients } from './clients.js';
import { companies } from './companies.js';
import { users } from './users.js';

/**
 * Заказ — неизменяемый снимок: клиент, позиции, суммы, статус на момент
 * оформления. `number` — identity; `request_id` — идемпотентность POST /orders.
 */
export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    number: bigint('number', { mode: 'number' }).generatedAlwaysAsIdentity(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    clientName: text('client_name').notNull(),
    clientPhone: text('client_phone').notNull(),
    clientEmail: text('client_email'),
    status: text('status').notNull().default('draft'),
    currency: text('currency').notNull().default('RUB'),
    totalRetailKopecks: bigint('total_retail_kopecks', { mode: 'number' }).notNull(),
    totalPurchaseKopecks: bigint('total_purchase_kopecks', { mode: 'number' }),
    comment: text('comment'),
    cancelReason: text('cancel_reason'),
    version: integer('version').notNull().default(1),
    requestId: text('request_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('orders_number_uq').on(table.number),
    uniqueIndex('orders_company_request_uq').on(table.companyId, table.requestId),
    index('orders_company_created_idx').on(table.companyId, table.createdAt),
    index('orders_company_status_idx').on(table.companyId, table.status),
    check(
      'orders_status_check',
      sql`${table.status} in ('draft', 'confirmed', 'supplier_ordered', 'received', 'ready', 'issued', 'cancelled')`,
    ),
    check('orders_currency_check', sql`${table.currency} = 'RUB'`),
    check('orders_total_retail_check', sql`${table.totalRetailKopecks} >= 0`),
    check(
      'orders_total_purchase_check',
      sql`${table.totalPurchaseKopecks} is null or ${table.totalPurchaseKopecks} >= 0`,
    ),
    check('orders_version_check', sql`${table.version} >= 1`),
    check('orders_client_name_not_empty_check', sql`length(btrim(${table.clientName})) > 0`),
  ],
);

export type Order = typeof orders.$inferSelect;
export type NewOrder = typeof orders.$inferInsert;

/** Позиция заказа: снимок цен/маржи на момент оформления. */
export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    supplierId: text('supplier_id'),
    brand: text('brand').notNull(),
    article: text('article').notNull(),
    name: text('name').notNull(),
    qty: integer('qty').notNull(),
    issuedQty: integer('issued_qty').notNull().default(0),
    returnedQty: integer('returned_qty').notNull().default(0),
    purchasePriceKopecks: bigint('purchase_price_kopecks', { mode: 'number' }),
    retailPriceKopecks: bigint('retail_price_kopecks', { mode: 'number' }).notNull(),
    marginKopecks: bigint('margin_kopecks', { mode: 'number' }),
    deliveryDays: integer('delivery_days').notNull().default(0),
    isOriginal: boolean('is_original').notNull().default(false),
    quoteOfferId: uuid('quote_offer_id'),
  },
  (table) => [
    index('order_items_order_idx').on(table.orderId),
    check('order_items_qty_check', sql`${table.qty} > 0`),
    check('order_items_issued_qty_check', sql`${table.issuedQty} >= 0 and ${table.issuedQty} <= ${table.qty}`),
    check(
      'order_items_returned_qty_check',
      sql`${table.returnedQty} >= 0 and ${table.returnedQty} <= ${table.issuedQty}`,
    ),
    check(
      'order_items_purchase_check',
      sql`${table.purchasePriceKopecks} is null or ${table.purchasePriceKopecks} >= 0`,
    ),
    check('order_items_retail_check', sql`${table.retailPriceKopecks} >= 0`),
    check('order_items_delivery_days_check', sql`${table.deliveryDays} >= 0`),
    check(
      'order_items_supplier_id_check',
      sql`${table.supplierId} is null or ${table.supplierId} in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt')`,
    ),
  ],
);

export type OrderItem = typeof orderItems.$inferSelect;
export type NewOrderItem = typeof orderItems.$inferInsert;

/** История статусов заказа: кто, когда, из какого в какой, основание. */
export const orderStatusHistory = pgTable(
  'order_status_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    reason: text('reason'),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('order_status_history_order_idx').on(table.orderId, table.createdAt),
    check(
      'order_status_history_to_status_check',
      sql`${table.toStatus} in ('draft', 'confirmed', 'supplier_ordered', 'received', 'ready', 'issued', 'cancelled')`,
    ),
  ],
);

export type OrderStatusHistoryEntry = typeof orderStatusHistory.$inferSelect;
export type NewOrderStatusHistoryEntry = typeof orderStatusHistory.$inferInsert;
