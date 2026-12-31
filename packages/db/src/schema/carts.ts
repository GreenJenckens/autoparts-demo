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

import { companies } from './companies.js';
import { users } from './users.js';

/** Корзина: одна на пользователя в компании. */
export const carts = pgTable(
  'carts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('carts_company_user_uq').on(table.companyId, table.userId),
    index('carts_company_idx').on(table.companyId),
  ],
);

export type Cart = typeof carts.$inferSelect;
export type NewCart = typeof carts.$inferInsert;

/**
 * Позиция корзины — снимок оффера проценки или ручная позиция.
 * `quote_offer_id` — только ссылка-идентификатор (без FK): снимок корзины
 * не должен ломаться/меняться при чистке истории проценки.
 */
export const cartItems = pgTable(
  'cart_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    supplierId: text('supplier_id'),
    brand: text('brand').notNull(),
    article: text('article').notNull(),
    name: text('name').notNull(),
    qty: integer('qty').notNull(),
    purchasePriceKopecks: bigint('purchase_price_kopecks', { mode: 'number' }),
    retailPriceKopecks: bigint('retail_price_kopecks', { mode: 'number' }).notNull(),
    deliveryDays: integer('delivery_days').notNull().default(0),
    isOriginal: boolean('is_original').notNull().default(false),
    quoteOfferId: uuid('quote_offer_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('cart_items_cart_position_idx').on(table.cartId, table.position),
    check('cart_items_qty_check', sql`${table.qty} > 0 and ${table.qty} <= 1000`),
    check('cart_items_retail_check', sql`${table.retailPriceKopecks} >= 0`),
    check(
      'cart_items_purchase_check',
      sql`${table.purchasePriceKopecks} is null or ${table.purchasePriceKopecks} >= 0`,
    ),
    check('cart_items_delivery_days_check', sql`${table.deliveryDays} >= 0`),
    check(
      'cart_items_supplier_id_check',
      sql`${table.supplierId} is null or ${table.supplierId} in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt')`,
    ),
    check('cart_items_brand_not_empty_check', sql`length(btrim(${table.brand})) > 0`),
    check('cart_items_article_not_empty_check', sql`length(btrim(${table.article})) > 0`),
    check('cart_items_name_not_empty_check', sql`length(btrim(${table.name})) > 0`),
  ],
);

export type CartItem = typeof cartItems.$inferSelect;
export type NewCartItem = typeof cartItems.$inferInsert;
