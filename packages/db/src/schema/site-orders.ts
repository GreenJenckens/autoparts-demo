import { sql } from 'drizzle-orm';
import {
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
import { siteCustomers } from './site-customers.js';

/**
 * Заявка/заказ покупателя сайта. Это отдельный контур от CRM-заказов:
 * на сайте фиксируется подтверждённый состав и розничная сумма, а менеджер
 * переносит заказ в CRM. Оплата подключается отдельным этапом.
 */
export const siteOrders = pgTable(
  'site_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => siteCustomers.id, { onDelete: 'cascade' }),
    number: text('number').notNull(),
    status: text('status').notNull().default('new'),
    totalKopecks: integer('total_kopecks').notNull(),
    /** Списано бонусов при оформлении (<=30% суммы), копейки. */
    bonusSpentKopecks: integer('bonus_spent_kopecks').notNull().default(0),
    /** Начислено бонусов после оплаты, копейки. */
    bonusAccruedKopecks: integer('bonus_accrued_kopecks').notNull().default(0),
    customerName: text('customer_name').notNull(),
    phone: text('phone').notNull(),
    email: text('email').notNull(),
    deliveryMethod: text('delivery_method').notNull(),
    address: text('address'),
    comment: text('comment'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('site_orders_company_number_uq').on(table.companyId, table.number),
    index('site_orders_customer_created_idx').on(table.customerId, table.createdAt),
    check(
      'site_orders_status_check',
      sql`${table.status} in ('new', 'confirmed', 'processing', 'ready', 'completed', 'cancelled')`,
    ),
    check('site_orders_total_check', sql`${table.totalKopecks} >= 0`),
    check('site_orders_bonus_spent_check', sql`${table.bonusSpentKopecks} >= 0`),
    check('site_orders_bonus_accrued_check', sql`${table.bonusAccruedKopecks} >= 0`),
    check(
      'site_orders_delivery_check',
      sql`${table.deliveryMethod} in ('pickup', 'delivery')`,
    ),
    check('site_orders_name_check', sql`length(btrim(${table.customerName})) between 1 and 200`),
    check('site_orders_phone_check', sql`length(btrim(${table.phone})) between 5 and 40`),
    check('site_orders_email_check', sql`length(btrim(${table.email})) between 3 and 320`),
    check('site_orders_number_check', sql`length(btrim(${table.number})) between 3 and 40`),
  ],
);

export type SiteOrder = typeof siteOrders.$inferSelect;
export type NewSiteOrder = typeof siteOrders.$inferInsert;

export const siteOrderItems = pgTable(
  'site_order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => siteOrders.id, { onDelete: 'cascade' }),
    brand: text('brand').notNull(),
    article: text('article').notNull(),
    name: text('name').notNull(),
    priceKopecks: integer('price_kopecks').notNull(),
    quantity: integer('quantity').notNull(),
    deliveryDays: integer('delivery_days').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('site_order_items_order_idx').on(table.orderId),
    check('site_order_items_price_check', sql`${table.priceKopecks} >= 0`),
    check('site_order_items_quantity_check', sql`${table.quantity} between 1 and 99`),
    check('site_order_items_delivery_check', sql`${table.deliveryDays} >= 0`),
    check('site_order_items_brand_check', sql`length(btrim(${table.brand})) between 1 and 120`),
    check('site_order_items_article_check', sql`length(btrim(${table.article})) between 1 and 240`),
  ],
);

export type SiteOrderItem = typeof siteOrderItems.$inferSelect;
export type NewSiteOrderItem = typeof siteOrderItems.$inferInsert;
