import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';
import { orderItems, orders } from './orders.js';
import { users } from './users.js';

/**
 * Заказ поставщику (закупка). Активный дубль для (order_id, supplier_id)
 * запрещён partial unique index; failed/cancelled позволяют создать новый.
 */
export const supplierOrders = pgTable(
  'supplier_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    supplierId: text('supplier_id').notNull(),
    status: text('status').notNull().default('draft'),
    externalOrderId: text('external_order_id'),
    sendMethod: text('send_method'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    /** Снимок параметров, отправленных в API поставщика (доставка/оплата/контакт). */
    params: jsonb('params').$type<Record<string, unknown> | null>(),
    currency: text('currency').notNull().default('RUB'),
    totalKopecks: bigint('total_kopecks', { mode: 'number' }),
    contactName: text('contact_name'),
    contactPhone: text('contact_phone'),
    paymentMethodId: text('payment_method_id'),
    deliveryMethodId: text('delivery_method_id'),
    addressId: text('address_id'),
    organizationId: text('organization_id'),
    partialDelivery: boolean('partial_delivery').notNull().default(false),
    comment: text('comment'),
    /** Проверка условий: not_checked | ok | failed | unsupported. */
    checkStatus: text('check_status'),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('supplier_orders_active_uq')
      .on(table.orderId, table.supplierId)
      .where(sql`${table.status} in ('draft', 'sent', 'confirmed', 'blocked_external')`),
    index('supplier_orders_company_status_idx').on(table.companyId, table.status),
    index('supplier_orders_order_idx').on(table.orderId),
    check(
      'supplier_orders_supplier_id_check',
      sql`${table.supplierId} in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt')`,
    ),
    check(
      'supplier_orders_status_check',
      sql`${table.status} in ('draft', 'sent', 'confirmed', 'received', 'cancelled', 'failed', 'blocked_external')`,
    ),
    check(
      'supplier_orders_send_method_check',
      sql`${table.sendMethod} is null or ${table.sendMethod} in ('api', 'manual')`,
    ),
    check(
      'supplier_orders_check_status_check',
      sql`${table.checkStatus} is null or ${table.checkStatus} in ('not_checked', 'ok', 'failed', 'unsupported')`,
    ),
    check(
      'supplier_orders_total_check',
      sql`${table.totalKopecks} is null or ${table.totalKopecks} >= 0`,
    ),
  ],
);

export type SupplierOrder = typeof supplierOrders.$inferSelect;
export type NewSupplierOrder = typeof supplierOrders.$inferInsert;

/** Позиции заказа поставщику: ссылка на позицию заказа клиента. */
export const supplierOrderItems = pgTable(
  'supplier_order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    supplierOrderId: uuid('supplier_order_id')
      .notNull()
      .references(() => supplierOrders.id, { onDelete: 'cascade' }),
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'cascade' }),
    qty: integer('qty').notNull(),
    /** Снимок позиции на момент заказа: что именно и по какой цене ушло поставщику. */
    brand: text('brand'),
    article: text('article'),
    unitPriceKopecks: bigint('unit_price_kopecks', { mode: 'number' }),
    /** Код склада поставщика, с которого заказываем (РОССКО `stock`). */
    warehouseId: text('warehouse_id'),
    comment: text('comment'),
  },
  (table) => [
    index('supplier_order_items_supplier_order_idx').on(table.supplierOrderId),
    uniqueIndex('supplier_order_items_order_item_uq').on(table.supplierOrderId, table.orderItemId),
    check('supplier_order_items_qty_check', sql`${table.qty} > 0`),
    check(
      'supplier_order_items_unit_price_check',
      sql`${table.unitPriceKopecks} is null or ${table.unitPriceKopecks} >= 0`,
    ),
  ],
);

export type SupplierOrderItem = typeof supplierOrderItems.$inferSelect;
export type NewSupplierOrderItem = typeof supplierOrderItems.$inferInsert;

/**
 * Контактные данные закупки для конкретного сотрудника: подставляются в окно
 * заказа поставщику, редактируются и сохраняются по аккаунту.
 */
export const supplierOrderContacts = pgTable(
  'supplier_order_contacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('supplier_order_contacts_company_user_uq').on(table.companyId, table.userId),
    check('supplier_order_contacts_name_check', sql`length(btrim(${table.name})) > 0`),
    check('supplier_order_contacts_phone_check', sql`length(btrim(${table.phone})) > 0`),
  ],
);

export type SupplierOrderContact = typeof supplierOrderContacts.$inferSelect;
export type NewSupplierOrderContact = typeof supplierOrderContacts.$inferInsert;
